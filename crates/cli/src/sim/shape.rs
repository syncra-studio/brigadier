//! A device's screen and the body around it, as its view draws them (D69, D70): its size, its
//! corners, its cut-out, and the real model's body with its buttons, from data. iOS: the device type
//! Xcode ships (capabilities.plist's display and home button, profile.plist's family, framebuffer
//! mask and chrome), the body from the user's own Xcode's DeviceKit chrome. Android: what the running
//! device reports (`dumpsys window`'s cut-out path and rounded corners), else its AVD's config; the
//! body from the AVD's skin, else Android Studio's device art for its model, fetched once. Nothing of
//! either is shipped: it's read or fetched on the user's machine and kept in the data folder.

use super::{android, lock, simctl, verbs};
use base64::Engine;
use serde_json::{Map, Value, json};
use sha1::{Digest, Sha1};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

/// iOS shapes found, by device. An emulator's is read each time: its density and cut-out can change.
static SHAPES: Mutex<Option<HashMap<String, Value>>> = Mutex::new(None);

/// `{"op": "sim_shape", "device"}`: `{ok, shape: {kind, w, h, unit, radii, home, island, pixels,
/// scale, mask?, cutout?, body?}}`. `w`, `h` and `radii` (top left, top right, bottom right, bottom
/// left) are in the screen's own units: points on iOS, pixels on Android, `unit` of them to a point.
/// `pixels` is the screen's native size and `scale` its native pixels to a point (dp on Android).
/// `body`, when the model's is found, in the same units: `insets` round the screen (top, right,
/// bottom, left), `radius` outside, its images, and its `buttons` placed from its top left.
pub fn shape(data: &Path, device: &str) -> Value {
    if let Some(known) = lock(&SHAPES).get_or_insert_default().get(device) {
        return json!({"ok": true, "shape": known});
    }
    let found = verbs::devices().map(|all| all.into_iter().find(|d| d.udid == device));
    let d = match found {
        Ok(Some(d)) => d,
        Ok(None) => return json!({"ok": false, "error": format!("No device {device}.")}),
        Err(e) => return json!({"ok": false, "error": e}),
    };
    let made = match (d.android(), &d.serial) {
        // Still booting, it doesn't answer yet: its AVD's own sizes, not no shape at all.
        (true, Some(serial)) => {
            (running_android(serial).or_else(|_| avd(device))).map(|s| skinned(data, device, s))
        }
        (true, None) => avd(device).map(|s| skinned(data, device, s)),
        (false, _) => ios(data, device),
    };
    match made {
        Ok(shape) => {
            if !d.android() {
                lock(&SHAPES)
                    .get_or_insert_default()
                    .insert(device.into(), shape.clone());
            }
            json!({"ok": true, "shape": shape})
        }
        Err(e) => json!({"ok": false, "error": e}),
    }
}

/// A plist as JSON, through macOS's own plutil.
fn plist(path: &Path) -> Result<Value, String> {
    let o = Command::new("/usr/bin/plutil")
        .args(["-convert", "json", "-o", "-"])
        .arg(path)
        .output()
        .map_err(|e| format!("Couldn't run plutil: {e}"))?;
    serde_json::from_slice(&o.stdout).map_err(|_| format!("{} didn't read.", path.display()))
}

fn data_url(kind: &str, bytes: &[u8]) -> String {
    format!(
        "data:image/{kind};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

fn ios(data: &Path, udid: &str) -> Result<Value, String> {
    let list: Value = serde_json::from_str(&simctl::run(&["list", "devices", "--json"], 30)?)
        .map_err(|e| format!("simctl's device list didn't read: {e}"))?;
    let kind = (list["devices"].as_object().into_iter().flatten())
        .flat_map(|(_, all)| all.as_array().into_iter().flatten())
        .find(|d| d["udid"] == udid)
        .and_then(|d| d["deviceTypeIdentifier"].as_str().map(String::from))
        .ok_or(format!("No device type for {udid}."))?;
    let types: Value = serde_json::from_str(&simctl::run(&["list", "devicetypes", "--json"], 30)?)
        .map_err(|e| format!("simctl's device types didn't read: {e}"))?;
    let bundle = (types["devicetypes"].as_array().into_iter().flatten())
        .find(|t| t["identifier"] == kind.as_str())
        .and_then(|t| t["bundlePath"].as_str())
        .ok_or(format!("No bundle for {kind}."))?;
    let res = Path::new(bundle).join("Contents/Resources");
    let caps = plist(&res.join("capabilities.plist"))?;
    let profile = plist(&res.join("profile.plist"))?;
    let caps = &caps["capabilities"];
    let screen = &caps["displays"][0];
    let scale = screen["scale"].as_f64().unwrap_or(1.0).max(1.0);
    let radius = |k: &str| {
        screen[k]
            .as_f64()
            .or(caps["DeviceCornerRadius"].as_f64())
            .unwrap_or(0.0)
    };
    // iPad is family 2; HomeButtonType 2 is none (0 a pressed one, 1 a solid-state one).
    let tablet = profile["supportedProductFamilyIDs"][0] == 2;
    let radii = [
        "cornerRadiusUL",
        "cornerRadiusUR",
        "cornerRadiusLR",
        "cornerRadiusLL",
    ]
    .map(radius);
    let (pw, ph) = (
        screen["width"].as_f64().unwrap_or(1170.0),
        screen["height"].as_f64().unwrap_or(2532.0),
    );
    let mut shape = json!({
        "kind": if tablet { "tablet" } else { "phone" },
        "w": pw / scale,
        "h": ph / scale,
        "unit": 1,
        "radii": radii,
        "home": caps["HomeButtonType"].as_i64().is_some_and(|t| t != 2),
        "island": caps["DeviceSupportsDynamicIsland"] == true,
        "pixels": {"w": pw, "h": ph},
        "scale": scale,
    });
    if let Some(mask) = profile["framebufferMask"].as_str() {
        shape["mask"] = json!(mask_png(data, &res.join(format!("{mask}.pdf")), mask)?);
    }
    if let Some(body) = (profile["chromeIdentifier"].as_str())
        .and_then(|id| chrome(data, id, (pw / scale, ph / scale)))
    {
        shape["body"] = body;
    }
    Ok(shape)
}

/// The framebuffer mask as a PNG data URL, drawn from its PDF once by sips and kept.
fn mask_png(data: &Path, pdf: &Path, name: &str) -> Result<String, String> {
    let png = data.join("sim-masks").join(format!("{name}.png"));
    if !png.exists() {
        fs::create_dir_all(png.parent().unwrap_or(data)).map_err(|e| e.to_string())?;
        let ok = Command::new("/usr/bin/sips")
            .args(["-s", "format", "png"])
            .arg(pdf)
            .arg("--out")
            .arg(&png)
            .output()
            .is_ok_and(|o| o.status.success());
        if !ok {
            return Err(format!("Couldn't draw {}.", pdf.display()));
        }
    }
    let bytes = fs::read(&png).map_err(|e| e.to_string())?;
    Ok(data_url("png", &bytes))
}

/// Xcode's own device bodies, one bundle per model, named by a device type's chromeIdentifier.
const CHROMES: &str = "/Library/Developer/DeviceKit/Chrome";
/// Body pieces are drawn at 3× their points: sharp at Pixel accurate on a 3× phone shown on a 2× display.
const RES: f64 = 3.0;

/// A device type's body from its DeviceKit chrome.json (the schema serve-sim, baguette and SimDeck
/// read): the eight nine-slice pieces round a screen `w` by `h` points, inset by `sizing`, and the
/// buttons placed by their anchor, alignment and offsets as those tools place them.
fn chrome(data: &Path, id: &str, (w, h): (f64, f64)) -> Option<Value> {
    let name = id.rsplit('.').next()?;
    let res = Path::new(CHROMES).join(format!("{name}.devicechrome/Contents/Resources"));
    let spec: Value = serde_json::from_slice(&fs::read(res.join("chrome.json")).ok()?).ok()?;
    let n = |v: &Value| v.as_f64().unwrap_or(0.0);
    let (images, sizing) = (&spec["images"], &spec["images"]["sizing"]);
    let insets = ["topHeight", "rightWidth", "bottomHeight", "leftWidth"].map(|k| n(&sizing[k]));
    let (bw, bh) = (w + insets[1] + insets[3], h + insets[0] + insets[2]);
    let cache = data.join("sim-masks").join(name);
    let png = |image: &str| pdf_png(&res.join(format!("{image}.pdf")), &cache.join(image));
    // Clockwise from the top left: corners at their size, edges stretched between them.
    let nine = [
        "topLeft",
        "top",
        "topRight",
        "right",
        "bottomRight",
        "bottom",
        "bottomLeft",
        "left",
    ]
    .iter()
    .map(|k| {
        let (url, w, h) = png(images[*k].as_str()?)?;
        Some(json!({"url": url, "w": w, "h": h}))
    })
    .collect::<Option<Vec<_>>>()?;
    let buttons: Vec<Value> = (spec["inputs"].as_array().into_iter().flatten())
        .filter(|b| b["type"] == "button")
        .filter_map(|b| {
            let (image, iw, ih) = png(b["image"].as_str()?)?;
            let down = b["imageDown"].as_str().and_then(png).map(|d| d.0);
            let at = |k: &str| (n(&b["offsets"][k]["x"]), n(&b["offsets"][k]["y"]));
            let (normal, over) = (at("normal"), at("rollover"));
            // At rest the cap sits as far inside `normal` as `rollover` is outside it.
            let rest = (2.0 * normal.0 - over.0, 2.0 * normal.1 - over.1);
            let along = match b["align"].as_str() {
                Some("trailing") => bw + rest.0 - iw,
                Some("center") => (bw - iw) / 2.0 + rest.0,
                _ => rest.0,
            };
            let (x, y) = match b["anchor"].as_str()? {
                "left" => (over.0 - iw / 2.0, over.1),
                "right" => (bw + rest.0, rest.1),
                "top" => (along, rest.1 - ih),
                "bottom" => (along, bh + rest.1),
                _ => return None,
            };
            Some(json!({
                "name": b["name"], "title": b["accessibilityTitle"], "x": x, "y": y, "w": iw, "h": ih,
                "image": image, "down": down, "onTop": b["onTop"] == true,
                "page": b["usagePage"], "usage": b["usage"],
            }))
        })
        .collect();
    let radius = n(&spec["paths"]["simpleOutsideBorder"]["cornerRadiusX"]);
    Some(json!({"insets": insets, "radius": radius, "nine": nine, "buttons": buttons}))
}

/// A chrome PDF as a PNG data URL at RES and its size in points, drawn once by sips and kept.
fn pdf_png(pdf: &Path, kept: &Path) -> Option<(String, f64, f64)> {
    let png = kept.with_extension("png");
    if !png.exists() {
        let got = Command::new("/usr/bin/sips")
            .args(["-g", "pixelWidth", "-g", "pixelHeight"])
            .arg(pdf)
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&got.stdout);
        let get = |k: &str| {
            (text.lines()).find_map(|l| l.trim().strip_prefix(k)?.trim().parse::<f64>().ok())
        };
        let (w, h) = (get("pixelWidth:")?, get("pixelHeight:")?);
        fs::create_dir_all(png.parent()?).ok()?;
        // Whole or not at all: a cut-off draw is never read as the piece.
        let part = png.with_extension("part");
        let size = |n: f64| (n * RES).round().to_string();
        let ok = Command::new("/usr/bin/sips")
            .args(["-s", "format", "png", "-z", &size(h), &size(w)])
            .arg(pdf)
            .arg("--out")
            .arg(&part)
            .output()
            .is_ok_and(|o| o.status.success());
        if !ok || fs::rename(&part, &png).is_err() {
            let _ = fs::remove_file(&part);
            return None;
        }
    }
    let bytes = fs::read(&png).ok()?;
    // The PNG's IHDR: its width and height, big-endian, at bytes 16 and 20.
    let side = |at: usize| Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?));
    let (w, h) = (f64::from(side(16)?) / RES, f64::from(side(20)?) / RES);
    Some((data_url("png", &bytes), w, h))
}

/// A running emulator: its size, density, rounded corners and cut-out path as it reports them, read
/// afresh each time, as `wm density` can change while it runs.
fn running_android(serial: &str) -> Result<Value, String> {
    let size = android::shell(serial, &["wm", "size"], 15)?;
    let density = android::shell(serial, &["wm", "density"], 15)?;
    let windows = android::shell(serial, &["dumpsys", "window", "displays"], 15)?;
    // "Physical size: 1080x2400", an "Override size: …" after it wins.
    let (w, h) = (size
        .lines()
        .filter_map(|l| l.split(": ").nth(1)?.split_once('x'))
        .next_back())
    .and_then(|(w, h)| Some((w.trim().parse::<f64>().ok()?, h.trim().parse::<f64>().ok()?)))
    .ok_or("`wm size` didn't read.")?;
    let dpi = (density
        .lines()
        .filter_map(|l| l.split(": ").nth(1)?.trim().parse::<f64>().ok())
        .next_back())
    .unwrap_or(160.0);
    // RoundedCorner{position=TopLeft, radius=0, …}, in that order round the screen.
    let radii: Vec<f64> = ["TopLeft", "TopRight", "BottomRight", "BottomLeft"]
        .iter()
        .map(|p| {
            (windows.split(&format!("position={p}, radius=")).nth(1))
                .and_then(|r| r.split(',').next()?.parse().ok())
                .unwrap_or(0.0)
        })
        .collect();
    // cutoutSpec={M 128,83 A 44,44 0 0 1 84,127 … Z @left}: Android's own path language, empty for none.
    let cutout = (windows.split("cutoutSpec={").nth(1))
        .and_then(|s| s.split('}').next())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    Ok(json!({
        "kind": "phone", "w": w, "h": h, "unit": dpi / 160.0, "radii": radii, "home": false,
        "island": false, "cutout": cutout, "pixels": {"w": w, "h": h}, "scale": dpi / 160.0,
    }))
}

fn config(name: &str) -> Option<String> {
    (android::avd_home().map(|h| h.join(format!("{name}.avd")).join("config.ini")))
        .and_then(|p| fs::read_to_string(p).ok())
}

/// An emulator that isn't running: its AVD's screen, square, with no cut-out known yet.
fn avd(name: &str) -> Result<Value, String> {
    let config = config(name).ok_or(format!("No config for {name}."))?;
    let get = |k: &str, or: f64| {
        (android::ini(&config, k))
            .and_then(|v| v.parse().ok())
            .unwrap_or(or)
    };
    let (w, h, dpi) = (
        get("hw.lcd.width", 1080.0),
        get("hw.lcd.height", 2400.0),
        get("hw.lcd.density", 420.0),
    );
    Ok(json!({
        "kind": "phone", "w": w, "h": h, "unit": dpi / 160.0, "radii": [0, 0, 0, 0], "home": false,
        "island": false, "pixels": {"w": w, "h": h}, "scale": dpi / 160.0,
    }))
}

/// Android Studio's device art (Apache-2.0), at a pinned commit; a model's folder is fetched on
/// first use into the simulator's data folder, never shipped.
const ART: &str = "https://android.googlesource.com/platform/tools/adt/idea/+/ffa01542c9913977fa2cb8e518b49b8de0c05c9e/artwork/resources/device-art-resources";
/// Models whose art didn't fetch in this run: they keep the drawn body rather than wait again.
static UNFETCHED: Mutex<Option<HashSet<String>>> = Mutex::new(None);

/// `shape` with its AVD's body, when its skin or its model's art is found and fits its screen;
/// else as it was, for the drawn body.
fn skinned(data: &Path, avd: &str, mut shape: Value) -> Value {
    if let Some(body) = skin(data, avd, &shape) {
        // A screen with no rounded corners of its own takes the skin's, so the opening fits it.
        let radius = body["screenRadius"].clone();
        if (shape["radii"].as_array().into_iter().flatten()).all(|r| r.as_f64() == Some(0.0)) {
            shape["radii"] = json!([radius, radius, radius, radius]);
        }
        shape["body"] = body;
    }
    shape
}

/// Android Studio's way (SkinDefinition.kt): the skin `config.ini`'s `skin.path` names when its
/// frame shows, else the device art for `hw.device.name`; its `layout` gives the frame's size, the
/// display's place, size and corner radius, the back image and the mask over the display.
fn skin(data: &Path, avd: &str, shape: &Value) -> Option<Value> {
    let config = config(avd)?;
    if android::ini(&config, "showDeviceFrame").as_deref() == Some("no") {
        return None;
    }
    let dir = (android::ini(&config, "skin.path"))
        .and_then(|p| {
            let sdk = android::sdk();
            [
                Some(PathBuf::from(&p)),
                sdk.as_ref().map(|s| s.join("skins").join(&p)),
                sdk.map(|s| s.join(&p)),
            ]
            .into_iter()
            .flatten()
            .find(|d| d.join("layout").is_file())
        })
        .or_else(|| art(data, &android::ini(&config, "hw.device.name")?))?;
    let spec = layout(&fs::read_to_string(dir.join("layout")).ok()?);
    let n = |v: &Value| v.as_str().and_then(|s| s.parse::<f64>().ok());
    let display = &spec["parts"]["device"]["display"];
    let frame = &spec["layouts"]["portrait"];
    let parts = frame.as_object()?.values();
    let at = parts.clone().find(|p| p["name"] == "device")?;
    let back_at = parts.clone().find(|p| p["name"] == "portrait");
    let (dw, dh) = (n(&display["width"])?, n(&display["height"])?);
    // Another screen than this device's never takes it: the opening must be the real screen's.
    let (w, h) = (shape["w"].as_f64()?, shape["h"].as_f64()?);
    if (dw, dh) != (w.min(h), w.max(h)) {
        return None;
    }
    let left = n(&at["x"])? + n(&display["x"]).unwrap_or(0.0);
    let top = n(&at["y"])? + n(&display["y"]).unwrap_or(0.0);
    let (fw, fh) = (n(&frame["width"])?, n(&frame["height"])?);
    let portrait = &spec["parts"]["portrait"];
    let image = |name: &Value| {
        let name = name.as_str()?;
        let bytes = fs::read(dir.join(name)).ok()?;
        let kind = match Path::new(name).extension()?.to_str()? {
            "jpg" | "jpeg" => "jpeg",
            other => other,
        };
        Some(data_url(kind, &bytes))
    };
    let back = image(&portrait["background"]["image"])?;
    let place = |k: &str| back_at.and_then(|p| n(&p[k])).unwrap_or(0.0);
    Some(json!({
        "insets": [top, fw - left - dw, fh - top - dh, left],
        "screenRadius": n(&display["corner_radius"]).unwrap_or(0.0),
        "back": {"url": back, "x": place("x"), "y": place("y")},
        "mask": image(&portrait["foreground"]["mask"]),
        "buttons": [],
    }))
}

/// A skin's `layout`: `name {` … `}` blocks and `key value` lines, as nested JSON of strings.
fn layout(text: &str) -> Value {
    fn block(lines: &mut std::str::Lines) -> Value {
        let mut out = Map::new();
        while let Some(line) = lines.next() {
            let line = line.trim();
            if line.starts_with('}') {
                break;
            }
            if let Some(name) = line.strip_suffix('{') {
                out.insert(name.trim().into(), block(lines));
            } else if let Some((k, v)) = line.split_once(char::is_whitespace) {
                out.insert(k.into(), v.trim().into());
            }
        }
        Value::Object(out)
    }
    block(&mut text.lines())
}

/// A model's device art folder, fetched whole once (its `layout` written last), each file checked
/// against the pinned tree's length and git blob id. None when it has none or the fetch failed.
fn art(data: &Path, model: &str) -> Option<PathBuf> {
    if model.is_empty()
        || !model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return None;
    }
    let dir = data.join("simulator").join("device-art").join(model);
    if dir.join("layout").is_file() {
        return Some(dir);
    }
    if lock(&UNFETCHED).get_or_insert_default().contains(model) {
        return None;
    }
    let fetched = fetch_art(&dir, model);
    if fetched.is_none() {
        let _ = fs::remove_dir_all(&dir);
        lock(&UNFETCHED)
            .get_or_insert_default()
            .insert(model.into());
    }
    fetched.map(|()| dir)
}

fn fetch_art(dir: &Path, model: &str) -> Option<()> {
    let listing = get(&format!("{ART}/{model}/?format=JSON&long=1"))?;
    // Gitiles guards its JSON with a `)]}'` line.
    let listing = listing.splitn(2, |b| *b == b'\n').nth(1)?;
    let listing: Value = serde_json::from_slice(listing).ok()?;
    let mut files: Vec<&Value> = (listing["entries"].as_array()?.iter())
        .filter(|e| e["type"] == "blob")
        .collect();
    files.sort_by_key(|e| e["name"] == "layout");
    fs::create_dir_all(dir).ok()?;
    for e in files {
        let (name, size, id) = (e["name"].as_str()?, e["size"].as_u64()?, e["id"].as_str()?);
        if name.contains(['/', '\\']) || name.starts_with('.') || size > 8 << 20 {
            return None;
        }
        let text = get(&format!("{ART}/{model}/{name}?format=TEXT"))?;
        let text: Vec<u8> = text
            .into_iter()
            .filter(|b| !b.is_ascii_whitespace())
            .collect();
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(text)
            .ok()?;
        let mut blob = Sha1::new();
        blob.update(format!("blob {}\0", bytes.len()));
        blob.update(&bytes);
        let sum: String = blob.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if bytes.len() as u64 != size || sum != id {
            return None;
        }
        fs::write(dir.join(name), bytes).ok()?;
    }
    Some(())
}

fn get(url: &str) -> Option<Vec<u8>> {
    let curl = brigadier_core::adapters::setup::find("curl", &[])?;
    let o = brigadier_frames::spawn::windowless(curl)
        .args(["-fsSL", "--connect-timeout", "10", "--max-time", "60", url])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    o.status.success().then_some(o.stdout)
}
