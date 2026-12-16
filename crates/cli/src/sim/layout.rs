//! An Android screen's elements, in the helper's own shape (screen.rs reads both alike), frames in
//! pixels as `adb shell input` takes them: from Brigadier's reader on the device (reader.rs), else
//! Google's `android layout --flat`, which it answers in the shape of, else (no CLI, or it failed)
//! `uiautomator dump`. Only one of them can hold the device's UiAutomation at a time, so each is
//! asked only once the one before is gone.

use super::{android, lock, reader, setup};
use serde_json::{Value, json};
use std::path::Path;
use std::time::Instant;

#[derive(Default)]
struct Node {
    class: String,
    text: String,
    desc: String,
    hint: String,
    id: String,
    /// x1, y1, x2, y2.
    bounds: [f64; 4],
    clickable: bool,
    scrollable: bool,
    checkable: bool,
    checked: bool,
    focused: bool,
    selected: bool,
    enabled: bool,
    password: bool,
}

/// `{"screen": [w, h], "elements": [{the app}, …], "keyboard": bool}` for the front window.
pub(super) fn read(data: &Path, serial: &str, by: Option<Instant>) -> Result<Value, String> {
    let one = reader::one_at_a_time(serial);
    let _one = match by {
        Some(_) => one.try_lock().map_err(|_| "The screen reader is busy.")?,
        None => lock(&one),
    };
    let got = match by {
        Some(by) => Some(reader::probe(serial, by).ok_or("No quick screen read.")?),
        None => reader::read(data, serial),
    };
    let ((mut size, nodes, keyboard), app, screen) = match got {
        Some(r) => (
            windows(r["windows"].as_array().cloned().unwrap_or_default())?,
            Some(r["focus"].as_str().unwrap_or_default().to_string())
                .filter(|p| p.contains('.'))
                .unwrap_or_default(),
            r["screen"]
                .as_array()
                .map(|s| s.iter().filter_map(Value::as_f64).collect()),
        ),
        None => google(data, serial)?,
    };
    // The display's own size, where windows only span a dialog's: taps and swipes are scaled by it.
    if let Some([w, h]) = screen.as_deref() {
        size = [*w, *h];
    }
    let mut elements = vec![json!({"label": app})];
    elements.extend(nodes.iter().map(element));
    Ok(
        json!({"screen": size, "elements": elements, "keyboard": keyboard, "scrollable": (nodes.iter().any(|n| n.scrollable))}),
    )
}

type Read = ([f64; 2], Vec<Node>, bool);

/// The screen through Google's tools, and the front app and display size by `dumpsys window`.
fn google(data: &Path, serial: &str) -> Result<(Read, String, Option<Vec<f64>>), String> {
    let laid = android::sdk()
        .and_then(|sdk| setup::android_cli(data, &sdk))
        .map(|mut c| {
            c.args(["layout", "--flat", &format!("--device={serial}")]);
            let o = brigadier_core::adapters::setup::run(&mut c, 30)?;
            let out = String::from_utf8_lossy(&o.stdout).into_owned();
            match out.find('[') {
                Some(i) if o.status.success() => serde_json::from_str(&out[i..])
                    .map_err(|e| format!("android layout didn't read: {e}"))
                    .and_then(windows),
                _ => Err(format!(
                    "android layout: {}",
                    String::from_utf8_lossy(&o.stderr).trim()
                )),
            }
        });
    let (size, nodes, keyboard) = match laid {
        Some(Ok(read)) => read,
        _ => dump(serial)?,
    };
    // Whose window is in front: `mCurrentFocus=Window{… u0 com.example/.Main}`.
    let focus = android::adb(
        &[
            "-s",
            serial,
            "shell",
            "dumpsys window | grep -m1 mCurrentFocus; dumpsys window displays | grep -m1 -o 'cur=[0-9]*x[0-9]*'",
        ],
        15,
    )
    .unwrap_or_default();
    let app = (focus.split_whitespace())
        .find_map(|w| {
            w.split_once('/')
                .map(|(p, _)| p.trim_start_matches('{').to_string())
        })
        .filter(|p| p.contains('.'))
        .unwrap_or_default();
    // `cur=1080x2400`: the display as it's turned now.
    let screen = (focus.split_once("cur="))
        .and_then(|(_, s)| s.trim().split_once('x'))
        .and_then(|(w, h)| Some(vec![w.parse().ok()?, h.parse().ok()?]));
    Ok(((size, nodes, keyboard), app, screen))
}

/// The active window of `android layout --flat`'s list, its size, and whether a keyboard is up.
fn windows(all: Vec<Value>) -> Result<Read, String> {
    let keyboard = all.iter().any(|w| w["type"] == "INPUT_METHOD");
    let apps: Vec<&Value> = all.iter().filter(|w| w["type"] == "APPLICATION").collect();
    // With no app's, the active one: the notification shade or lock screen is the system's.
    let active = all
        .iter()
        .find(|w| w["active"] == true && w["type"] != "INPUT_METHOD");
    let w = (apps.iter().find(|w| w["active"] == true).copied())
        .or(apps.last().copied())
        .or(active)
        .ok_or("No app window is on the screen.")?;
    // The screen's size, not a dialog's.
    let b = (all
        .iter()
        .map(|w| bounds(w["bounds"].as_str().unwrap_or(""))))
    .fold([0.0f64; 4], |m, b| {
        [0.0, 0.0, m[2].max(b[2]), m[3].max(b[3])]
    });
    let s = |n: &Value, k: &str| n[k].as_str().unwrap_or("").to_string();
    let has =
        |n: &Value, k: &str, v: &str| n[k].as_array().is_some_and(|a| a.iter().any(|x| x == v));
    let nodes = (w["content"].as_array().into_iter().flatten())
        .map(|n| Node {
            class: s(n, "class"),
            text: s(n, "text"),
            desc: s(n, "content-desc"),
            hint: s(n, "hint"),
            id: s(n, "resource-id"),
            bounds: bounds(&s(n, "bounds")),
            clickable: has(n, "interactions", "CLICKABLE"),
            scrollable: has(n, "interactions", "SCROLLABLE"),
            checkable: has(n, "interactions", "CHECKABLE") || has(n, "state", "CHECKED"),
            checked: has(n, "state", "CHECKED"),
            focused: has(n, "state", "FOCUSED"),
            selected: has(n, "state", "SELECTED"),
            enabled: !has(n, "state", "DISABLED"),
            password: has(n, "interactions", "PASSWORD"),
        })
        .collect();
    Ok(([b[2], b[3]], nodes, keyboard))
}

/// `uiautomator dump`'s front window, its size, and whether the keyboard is up.
fn dump(serial: &str) -> Result<Read, String> {
    let dump = "uiautomator dump /dev/tty; dumpsys input_method | grep -c mInputShown=true";
    let mut out = android::adb(&["-s", serial, "exec-out", dump], 30)?;
    // Mid-animation it can't find an idle moment; once more after one.
    if !out.contains("<hierarchy") {
        std::thread::sleep(std::time::Duration::from_millis(500));
        out = android::adb(&["-s", serial, "exec-out", dump], 30)?;
    }
    let Some(start) = out.find("<hierarchy") else {
        let why = out
            .lines()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("nothing");
        return Err(format!(
            "The screen couldn't be read: uiautomator said {}",
            why.trim()
        ));
    };
    let keyboard = (out.rsplit("</hierarchy>").next())
        .and_then(|t| t.trim().lines().last())
        .is_some_and(|n| n.trim() != "0");
    let nodes: Vec<Node> = out[start..]
        .split("<node ")
        .skip(1)
        .map(|n| {
            let a = attrs(n);
            let get = |k: &str| {
                a.iter()
                    .find(|(x, _)| x == k)
                    .map(|(_, v)| v.clone())
                    .unwrap_or_default()
            };
            let on = |k: &str| get(k) == "true";
            Node {
                class: get("class"),
                text: get("text"),
                desc: get("content-desc"),
                hint: get("hint"),
                id: get("resource-id"),
                bounds: bounds(&get("bounds")),
                clickable: on("clickable"),
                scrollable: on("scrollable"),
                checkable: on("checkable"),
                checked: on("checked"),
                focused: on("focused"),
                selected: on("selected"),
                enabled: on("enabled"),
                password: on("password"),
            }
        })
        .collect();
    let b = nodes.first().map_or([0.0; 4], |n| n.bounds);
    Ok(([b[2], b[3]], nodes, keyboard))
}

/// A node in the helper's element shape, its role in iOS's words.
fn element(n: &Node) -> Value {
    let kind = n.class.rsplit('.').next().unwrap_or("");
    let field = kind.contains("EditText") || kind.contains("TextField");
    let role = match () {
        _ if field && n.password => "SecureTextField",
        _ if field => "TextField",
        _ if kind.contains("Switch") => "Switch",
        _ if kind.contains("CheckBox") || n.checkable => "CheckBox",
        _ if kind.contains("RadioButton") => "RadioButton",
        _ if kind.contains("SeekBar") || kind.contains("Slider") => "Slider",
        _ if kind.contains("Button") || n.clickable => "Button",
        _ if kind.contains("Image") => "Image",
        _ => "StaticText",
    };
    let words = |a: &str, b: &str| if a.is_empty() { b } else { a }.to_string();
    let (label, value) = match role {
        // An empty field reads its hint as its text.
        "TextField" | "SecureTextField" => (
            words(&n.desc, &n.hint),
            if n.text == n.hint {
                String::new()
            } else {
                n.text.clone()
            },
        ),
        "CheckBox" | "Switch" | "RadioButton" => (
            words(&n.desc, &n.text),
            if n.checked { "on" } else { "off" }.into(),
        ),
        _ => (words(&n.desc, &n.text), String::new()),
    };
    let [x1, y1, x2, y2] = n.bounds;
    json!({
        "role": role,
        "alert": (["android:id/", "com.android.permissioncontroller:id/", "com.google.android.permissioncontroller:id/",
            "com.android.packageinstaller:id/", "com.google.android.packageinstaller:id/"].iter().any(|p| n.id.starts_with(p))),
        "label": label,
        "value": value,
        "id": n.id.rsplit(":id/").next().unwrap_or(""),
        "frame": [x1, y1, x2 - x1, y2 - y1],
        "focused": n.focused,
        "selected": n.selected,
        "enabled": n.enabled,
    })
}

/// `[0,63][1080,210]` as x1, y1, x2, y2.
fn bounds(b: &str) -> [f64; 4] {
    let n: Vec<f64> = b
        .split(['[', ']', ','])
        .filter_map(|p| p.parse().ok())
        .collect();
    match n[..] {
        [a, b, c, d] => [a, b, c, d],
        _ => [0.0; 4],
    }
}

/// A node's `key="value"` pairs, up to its tag's end.
fn attrs(node: &str) -> Vec<(String, String)> {
    let mut out = vec![];
    let mut rest = node;
    while let Some(eq) = rest.find("=\"") {
        let key = rest[..eq].trim();
        if key.contains('>') {
            break;
        }
        let after = &rest[eq + 2..];
        let Some(end) = after.find('"') else { break };
        out.push((key.to_string(), unescape(&after[..end])));
        rest = &after[end + 1..];
    }
    out
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#10;", "\n")
        .replace("&amp;", "&")
}

/// The elements under a point, 0–1 of the screen as it's turned now, for the view's inspector: every
/// visible node there in the topmost window that holds it, the keyboard's and the system's too, smallest
/// (then deepest) first as `stack`, the first also as `element`. The agent's snapshot (`read`) stays one
/// app window's.
pub(super) fn hit(data: &Path, serial: &str, x: f64, y: f64) -> Result<Value, String> {
    let one = reader::one_at_a_time(serial);
    let _one = lock(&one);
    let r = reader::read_as(data, serial, "read all")
        .ok_or("Brigadier's screen reader isn't running on this emulator, so the element under the pointer can't be read.")?;
    let screen: Vec<f64> = (r["screen"].as_array().into_iter().flatten())
        .filter_map(Value::as_f64)
        .collect();
    let [w, h] = screen[..] else {
        return Err("The reader didn't say the screen's size.".into());
    };
    let (px, py) = (x * w, y * h);
    let inside = |b: &[f64; 4]| b[0] <= px && px < b[2] && b[1] <= py && py < b[3];
    let mut windows: Vec<&Value> = r["windows"].as_array().into_iter().flatten().collect();
    windows.sort_by_key(|w| std::cmp::Reverse(w["layer"].as_i64().unwrap_or(0)));
    let s = |n: &Value, k: &str| n[k].as_str().unwrap_or("").to_string();
    let area = |b: &[f64; 4]| (b[2] - b[0]) * (b[3] - b[1]);
    let depth = |n: &Value| n["depth"].as_i64().unwrap_or(0);
    for win in windows {
        if !inside(&bounds(win["bounds"].as_str().unwrap_or(""))) {
            continue;
        }
        let mut under: Vec<(&Value, [f64; 4])> = (win["content"].as_array().into_iter().flatten())
            .map(|n| (n, bounds(&s(n, "bounds"))))
            .filter(|(_, b)| inside(b) && area(b) > 0.0)
            .collect();
        under.sort_by(|(a, ab), (b, bb)| {
            area(ab).total_cmp(&area(bb)).then(depth(b).cmp(&depth(a)))
        });
        let element = |(n, b): &(&Value, [f64; 4])| {
            let class = s(n, "class");
            let label = Some(s(n, "text"))
                .filter(|t| !t.is_empty())
                .unwrap_or_else(|| s(n, "content-desc"));
            json!({"role": class.rsplit('.').next().unwrap_or(""), "label": label, "id": s(n, "resource-id"),
                "frame": [b[0], b[1], b[2] - b[0], b[3] - b[1]]})
        };
        // A wrapper of the same bounds as the next one in or out, and no words or id, says nothing they don't.
        let stack: Vec<Value> = (under.iter().enumerate())
            .filter(|&(i, (n, b))| {
                let twin = [i.wrapping_sub(1), i + 1]
                    .iter()
                    .any(|&j| under.get(j).is_some_and(|(_, o)| o == b));
                !twin || !(s(n, "text") + &s(n, "content-desc") + &s(n, "resource-id")).is_empty()
            })
            .map(|(_, u)| element(u))
            .collect();
        let Some(first) = stack.first().cloned() else {
            continue;
        };
        return Ok(
            json!({"hit": true, "size": [w, h], "window": win["type"], "element": first, "stack": stack}),
        );
    }
    Ok(json!({"hit": false, "size": [w, h]}))
}
