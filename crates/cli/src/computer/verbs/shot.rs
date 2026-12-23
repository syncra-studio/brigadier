//! A picture of one window, its hash against the last so a stale one never passes as fresh, and
//! a drag by its pixels [D2032].

#[cfg(not(windows))]
use super::typing::finder;
#[cfg(windows)]
use super::window::roles;
use super::{SESSIONS, Sess, call, lane, lock, refuse};
use base64::{Engine, engine::general_purpose::STANDARD};
use brigadier_core as core;
use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

/// A drag between two controls' centres, in the window's picture pixels: one picture (it needs
/// Screen Recording) gives the window's place and scale, and is deleted at once (proposed).
pub(super) fn drag(
    data: &Path,
    me: &str,
    s: &Sess,
    from: u64,
    to: u64,
    here: &dyn Fn() -> bool,
) -> Result<Value, Value> {
    let frame = |n: u64| {
        s.frames.get(&n).copied().ok_or_else(|| {
            refuse(&format!(
                "[{n}] has no place on screen in your last read: read again."
            ))
        })
    };
    let (a, b) = (frame(from)?, frame(to)?);
    let shot = json!({"pid": s.pid, "window_id": s.window, "session": me, "include_accessibility_tree": false});
    #[cfg(windows)]
    if roles::minimized(s.window) {
        return Err(refuse(roles::MINIMIZED));
    }
    let found = throwaway(shot, |shot| call(data, "get_window_state", shot, here))?;
    let bounds = &found["window_bounds"];
    #[cfg(windows)]
    let scale = |size: &str, image: &str| {
        let size = bounds[size].as_f64().filter(|&v| v > 0.0)?;
        Some(found[image].as_f64()? / size)
    };
    #[cfg(windows)]
    let (Some(x), Some(y), Some(sx), Some(sy)) = (
        bounds["x"].as_f64(),
        bounds["y"].as_f64(),
        scale("width", "screenshot_width"),
        scale("height", "screenshot_height"),
    ) else {
        return Err(not_captured(&found));
    };
    #[cfg(windows)]
    let at = |f: [f64; 4]| ((f[0] + f[2] / 2.0 - x) * sx, (f[1] + f[3] / 2.0 - y) * sy);
    #[cfg(not(windows))]
    let (Some(x), Some(y), Some(scale)) = (
        bounds["x"].as_f64(),
        bounds["y"].as_f64(),
        found["screenshot_scale"].as_f64(),
    ) else {
        return Err(not_captured(&found));
    };
    #[cfg(not(windows))]
    let at = |f: [f64; 4]| {
        (
            (f[0] + f[2] / 2.0 - x) * scale,
            (f[1] + f[3] / 2.0 - y) * scale,
        )
    };
    let ((fx, fy), (tx, ty)) = (at(a), at(b));
    // A file dragged in Finder, by its row, cell or name, means a drop; a pane's divider or a
    // slider means none [D129].
    #[cfg(not(windows))]
    let item = |c: &&super::diff::Control| c.cell || ["AXRow", "AXCell"].contains(&c.role.as_str());
    #[cfg(not(windows))]
    let drop = (s.controls.iter()).any(|c| c.n == from && item(&c)) && finder(s.pid);
    #[cfg(windows)]
    let drop = false;
    Ok(
        json!({"pid": s.pid, "window_id": s.window, "from_x": fx, "from_y": fy, "to_x": tx, "to_y": ty, "session": me, "drop": drop}),
    )
}

/// One capture of a window that's never kept, for what taking it gives (a drag's scale) or does
/// (macOS's capture alert): in a folder of its own, removed as the call returns and again a minute
/// later, as the driver may still write it after a call that timed out (proposed).
pub(in crate::computer) fn throwaway<R>(mut shot: Value, take: impl FnOnce(Value) -> R) -> R {
    static N: AtomicU64 = AtomicU64::new(0);
    let n = N.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("brigadier-shot-{}-{n}", std::process::id()));
    let _ = fs::create_dir_all(&dir);
    shot["include_screenshot"] = true.into();
    shot["screenshot_out_file"] = json!(dir.join("shot.png"));
    let found = take(shot);
    let _ = fs::remove_dir_all(&dir);
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(60));
        let _ = fs::remove_dir_all(dir);
    });
    found
}

/// The window session `me` works in, small and base64, for its card in the chat; none before it has
/// one. A look only: it names no session, so the driver keeps nothing of it for the agent's own calls.
pub(in crate::computer) fn live(data: &Path, me: &str) -> Option<String> {
    let s = lock(&SESSIONS).get(me).cloned().filter(|s| s.window != 0)?;
    let shot = json!({"pid": s.pid, "window_id": s.window, "include_accessibility_tree": false, "display_only": true, "max_dimension": 704});
    throwaway(shot, |shot| {
        let file = shot["screenshot_out_file"].as_str()?.to_string();
        let wait = Duration::from_secs(5);
        super::super::waited(data, "get_window_state", shot, wait, &|| false, false)
            .ok()?
            .ok()?;
        Some(STANDARD.encode(fs::read(file).ok()?))
    })
}

/// The window as a picture in the session's folder, gone with it [D35]; only its path comes back.
pub(super) fn screenshot(
    data: &Path,
    me: &str,
    s: &mut Sess,
    region: Option<&str>,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    if s.window == 0 {
        return Err(refuse(
            "Read a window first: brigadier computer read <app>.",
        ));
    }
    #[cfg(windows)]
    if roles::minimized(s.window) {
        return Err(refuse(roles::MINIMIZED));
    }
    let dir = core::session_dir(data, me).join("computer");
    fs::create_dir_all(&dir).map_err(|e| refuse(&e.to_string()))?;
    // After the highest number taken: the folder holds the calls log too, and a name is never reused.
    let n = fs::read_dir(&dir).map_or(0, |d| {
        (d.flatten())
            .filter_map(|e| e.path().file_stem()?.to_str()?.parse::<u64>().ok())
            .max()
            .unwrap_or(0)
    }) + 1;
    #[cfg(windows)]
    let file = dir.join(format!("{n}.png"));
    #[cfg(not(windows))]
    let file = dir.join(format!("{n}.jpg"));
    #[cfg(windows)]
    let shot = json!({"pid": s.pid, "window_id": s.window, "session": me, "include_accessibility_tree": false, "include_screenshot": true, "screenshot_out_file": file, "max_dimension": 1280});
    #[cfg(not(windows))]
    let shot = json!({"pid": s.pid, "window_id": s.window, "session": me, "include_accessibility_tree": false, "include_screenshot": true, "screenshot_out_file": file, "screenshot_format": "jpeg", "max_dimension": 1280});
    let away = hidden(data, s, here);
    let page = (away.as_ref()).and_then(|_| page(data, me, s, &file, here));
    let live = page.is_some();
    let found = match page {
        Some(got) => got,
        None => {
            let found = call(data, "get_window_state", shot, here)?;
            if found["screenshot_file_path"].is_null() {
                return Err(not_captured(&found));
            }
            found
        }
    };
    let full = (
        found["screenshot_width"].as_u64(),
        found["screenshot_height"].as_u64(),
    );
    let size = match full {
        (Some(w), Some(h)) => format!(" ({w}×{h})"),
        _ => String::new(),
    };
    let only = " It's the page alone, drawn now, as the window is out of sight: act by a control's name or number, not `--at`.";
    let Some(r) = region else {
        #[cfg(windows)]
        {
            s.windows_capture = (|| {
                let name = &found["window_bounds"];
                let bounds = [
                    name["x"].as_f64()?,
                    name["y"].as_f64()?,
                    name["width"].as_f64()?,
                    name["height"].as_f64()?,
                ];
                let size = [full.0? as f64, full.1? as f64];
                Some((s.window, bounds, size))
            })();
        }
        let fresh = fresh(s, &file, away, live);
        // A popover or panel over it is a window of its own, and in a picture of its own.
        #[cfg(not(windows))]
        let fresh = fresh + &super::over::shots(data, s, &file, here);
        let at = match live {
            true => only,
            false => " `click --at X,Y` clicks a point of it.",
        };
        return Ok(format!("Saved: {}{size}.{at}{fresh}", file.display()));
    };
    #[cfg(windows)]
    {
        s.windows_capture = None;
    }
    // A part of the picture, cut in place (proposed).
    #[cfg(windows)]
    let n: Vec<u64> = r
        .split(',')
        .map(|v| v.trim().parse())
        .collect::<Result<_, _>>()
        .unwrap_or_default();
    #[cfg(not(windows))]
    let n: Vec<u64> = (r.split(','))
        .filter_map(|v| v.trim().parse().ok())
        .collect();
    let [x, y, w, h] = n[..] else {
        #[cfg(windows)]
        let _ = fs::remove_file(&file);
        return Err(refuse(
            "--region takes X,Y,W,H in the picture's pixels: --region 0,0,640,400",
        ));
    };
    // sips pads past an edge with black and still succeeds [D930].
    let out = |at: u64, len: u64, of: Option<u64>| {
        len == 0 || of.is_some_and(|of| at.saturating_add(len) > of)
    };
    if out(x, w, full.0) || out(y, h, full.1) {
        #[cfg(windows)]
        let _ = fs::remove_file(&file);
        return Err(refuse(&format!(
            "Couldn't cut that region: it must lie inside the picture{size}."
        )));
    }
    #[cfg(not(windows))]
    let sips = |args: &str| {
        let cut = std::process::Command::new("sips")
            .args(args.split(' '))
            .arg(&file)
            .output();
        cut.is_ok_and(|o| o.status.success())
    };
    #[cfg(not(windows))]
    let crop = |y: u64, x: u64| format!("--cropToHeightWidth {h} {w} --cropOffset {y} {x}");
    // sips reads a `0 0` offset as none and cuts the centre, and `0.0` as -1 [D930, D936]: the
    // top-left corner is cut as the bottom-right one of the picture turned round.
    #[cfg(not(windows))]
    let cut = match (x, y, full) {
        (0, 0, (Some(fw), Some(fh))) if (fw, fh) == (w, h) => true,
        (0, 0, (Some(fw), Some(fh))) => {
            sips(&format!("-r 180 {}", crop(fh - h, fw - w))) && sips("-r 180")
        }
        (0, 0, _) => false,
        _ => sips(&crop(y, x)),
    };
    #[cfg(windows)]
    let cut = crop_png(&file, [x, y, w, h]);
    if !cut {
        #[cfg(windows)]
        let _ = fs::remove_file(&file);
        return Err(refuse("Couldn't cut that region."));
    }
    // The hash is of the part saved, so two regions of one picture never read as the same.
    let fresh = fresh(s, &file, away, live);
    let at = match live {
        true => only.into(),
        false => {
            format!(" `click --at X,Y` takes the whole picture's pixels: add {x},{y}.")
        }
    };
    Ok(format!(
        "Saved: {} ({w}×{h}), the part at {x},{y} of the window's picture{size}.{at}{fresh}",
        file.display()
    ))
}

/// The page's own frame in `file`, when the last read is the page's: Chromium draws one when asked,
/// also under a covered window, whose picture is stale. None: take the window's after all.
fn page(
    data: &Path,
    me: &str,
    s: &mut Sess,
    file: &Path,
    here: &dyn Fn() -> bool,
) -> Option<Value> {
    let p = s.page.as_ref().filter(|p| p.window == s.window)?;
    // A page held by a JavaScript dialog draws nothing until it's answered.
    if !lane::paged(s) || p.seen.as_ref().is_some_and(|seen| seen.alert) {
        return None;
    }
    let kind = if cfg!(windows) { "png" } else { "jpeg" };
    let args = lane::on(
        s,
        json!({"include_snapshot": false, "include_screenshot": true, "screenshot_format": kind, "max_image_dimension": 1280}),
    );
    let got = lane::browser(data, me, s, "get_browser_state", args, here).ok()?;
    let bytes = brigadier_frames::unbase64(got["_image"].as_str()?)?;
    fs::write(file, bytes).ok()?;
    Some(got)
}

#[cfg(windows)]
fn crop_png(file: &Path, region: [u64; 4]) -> bool {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

    let Some(root) = std::env::var_os("SystemRoot") else {
        return false;
    };
    let program = Path::new(&root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let cut = file.with_extension("crop.png");
    let region = region.map(|n| n.to_string()).join(",");
    let script = r"
        $ErrorActionPreference = 'Stop'
        Add-Type -AssemblyName System.Drawing
        $x, $y, $w, $h = $env:BRIGADIER_SHOT_REGION.Split(',')
        $rect = [Drawing.Rectangle]::new([int]$x, [int]$y, [int]$w, [int]$h)
        $image = [Drawing.Bitmap]::new($env:BRIGADIER_SHOT_FROM)
        try {
            $crop = $image.Clone($rect, $image.PixelFormat)
            try { $crop.Save($env:BRIGADIER_SHOT_TO, [Drawing.Imaging.ImageFormat]::Png) }
            finally { $crop.Dispose() }
        } finally { $image.Dispose() }
    ";
    let ok = std::process::Command::new(program)
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .env("BRIGADIER_SHOT_REGION", region)
        .env("BRIGADIER_SHOT_FROM", file)
        .env("BRIGADIER_SHOT_TO", &cut)
        .output()
        .is_ok_and(|o| o.status.success())
        && fs::rename(&cut, file).is_ok();
    if !ok {
        let _ = fs::remove_file(cut);
    }
    ok
}

/// Whether a picture can be trusted: its hash against the last one's, and whether the window was
/// on show. A covered or off-Space window keeps its last frame, or none: Chromium stops painting
/// a covered window, so its web area comes back stale or blank while the tree is current [D2032].
/// `away`: why it wasn't; `live`: the picture is the page's own frame, current all the same.
fn fresh(s: &mut Sess, file: &Path, away: Option<String>, live: bool) -> String {
    use sha2::{Digest, Sha256};
    let hash: String = fs::read(file).map_or_else(
        |_| "unknown".into(),
        |b| {
            Sha256::digest(&b)[..6]
                .iter()
                .map(|x| format!("{x:02x}"))
                .collect()
        },
    );
    let same = s
        .shot
        .as_ref()
        .is_some_and(|(w, h)| *w == s.window && *h == hash);
    let changed = std::mem::take(&mut s.changed) && !live;
    s.shot = Some((s.window, hash.clone()));
    let mut out = format!(" Hash {hash}.");
    if same {
        #[cfg(windows)]
        out.push_str(match changed {
            true => " Same picture as your last screenshot, although the window changed. The picture may be stale. Read the window for its current state.",
            false => " Same picture as your last screenshot.",
        });
        #[cfg(not(windows))]
        out.push_str(match changed {
            true => " Same picture as your last screenshot, though the window changed since: it's stale. Trust your read, not this picture.",
            false => " Same picture as your last screenshot.",
        });
    }
    if let Some(why) = away.filter(|_| !live) {
        #[cfg(windows)]
        out.push_str(&format!(" {why} The picture may be stale or blank."));
        #[cfg(not(windows))]
        out.push_str(&format!(" {why}: an app such as Chrome stops painting a window then, so this picture may be stale or blank. Your read is current."));
    }
    out
}

/// The window is off this Space, or wholly under one window of another app.
// shortcut: one window must cover it alone; two side by side that cover it together aren't seen.
#[cfg(not(windows))]
fn hidden(data: &Path, s: &Sess, here: &dyn Fn() -> bool) -> Option<String> {
    let all = call(data, "list_windows", json!({"on_screen_only": false}), here).ok()?;
    let all = all["windows"].as_array()?;
    let mine = all
        .iter()
        .find(|w| w["window_id"].as_u64() == Some(s.window))?;
    if mine["on_current_space"] == false || mine["is_on_screen"] == false {
        return Some(format!(
            "{}'s window isn't on the screen the user sees",
            s.app
        ));
    }
    let rect = |w: &Value| {
        let b = &w["bounds"];
        let n = |k: &str| b[k].as_f64().unwrap_or(0.0);
        (n("x"), n("y"), n("x") + n("width"), n("y") + n("height"))
    };
    let (z, (x0, y0, x1, y1)) = (mine["z_index"].as_i64()?, rect(mine));
    let over = all.iter().find(|w| {
        let (a0, b0, a1, b1) = rect(w);
        w["pid"] != mine["pid"]
            // The driver's own see-through overlay, where it draws the agent cursor.
            && w["app_name"] != "cua-driver"
            && w["layer"].as_i64() == Some(0)
            && w["is_on_screen"] != false
            && w["z_index"].as_i64().is_some_and(|wz| wz > z)
            && a0 <= x0
            && b0 <= y0
            && a1 >= x1
            && b1 >= y1
    })?;
    let by = over["app_name"].as_str().unwrap_or("another app");
    Some(format!("{}'s window is covered by {by}'s", s.app))
}

#[cfg(windows)]
fn hidden(_: &Path, s: &Sess, _: &dyn Fn() -> bool) -> Option<String> {
    covered(s.window).then(|| "Another window covers this one.".into())
}

#[cfg(windows)]
fn covered(window: u64) -> bool {
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GW_HWNDPREV, GWL_EXSTYLE, GetWindow, GetWindowLongW, GetWindowRect, IsIconic,
        IsWindowVisible, WS_EX_TRANSPARENT,
    };

    unsafe {
        let mut above = window as HWND;
        let mut mine = RECT::default();
        if GetWindowRect(above, &mut mine) == 0 {
            return false;
        }
        // A single window must cover it. Ignore the driver's transparent cursor overlay.
        for _ in 0..256 {
            above = GetWindow(above, GW_HWNDPREV);
            if above.is_null() {
                break;
            }
            let mut other = RECT::default();
            if IsWindowVisible(above) != 0
                && IsIconic(above) == 0
                && GetWindowLongW(above, GWL_EXSTYLE) as u32 & WS_EX_TRANSPARENT == 0
                && GetWindowRect(above, &mut other) != 0
                && other.left <= mine.left
                && other.top <= mine.top
                && other.right >= mine.right
                && other.bottom >= mine.bottom
            {
                return true;
            }
        }
    }
    false
}

/// A capture the driver couldn't make or place, in its own words.
fn not_captured(found: &Value) -> Value {
    #[cfg(windows)]
    {
        if found["window_id"].as_u64().is_some_and(roles::minimized) {
            return refuse(roles::MINIMIZED);
        }
        refuse(
            "Couldn't capture the window. If it is covered or minimized, ask the user to uncover or restore it, then try again.",
        )
    }
    #[cfg(not(windows))]
    let why = found["screenshot_error"]["code"]
        .as_str()
        .unwrap_or("no picture came back");
    #[cfg(not(windows))]
    refuse(&format!(
        "Couldn't capture the window: {why}. Read it again."
    ))
}
