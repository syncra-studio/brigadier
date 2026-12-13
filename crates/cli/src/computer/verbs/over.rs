//! What the app shows over the window read: a popover, a menu or a panel is a window of its own,
//! which `windows` leaves out (it isn't on layer 0, or it's small), and accessibility hangs a
//! popover or a menu under the control that opened it, out of Cua's read of the window. Telegram's
//! "Send media" menu was in neither a read nor a screenshot (w98's audit of a chat, D145).

use super::open::{own, windows};
use super::{Sess, call};
use serde_json::{Value, json};
use std::path::Path;

/// The app's other windows on screen over the window read that `windows` left out of `shown`, as
/// list_windows has them.
pub(super) fn candidates(
    data: &Path,
    s: &Sess,
    shown: &[Value],
    here: &dyn Fn() -> bool,
) -> Vec<Value> {
    if cfg!(windows) || s.window == 0 {
        return vec![];
    }
    let Ok(found) = call(data, "list_windows", json!({"pid": s.pid}), here) else {
        return vec![];
    };
    let all = found["windows"].as_array().cloned().unwrap_or_default();
    let id = |w: &Value| w["window_id"].as_u64().unwrap_or(0);
    let rect =
        |w: &Value| ["x", "y", "width", "height"].map(|k| w["bounds"][k].as_f64().unwrap_or(0.0));
    let Some(m) = all.iter().find(|w| id(w) == s.window).map(rect) else {
        return vec![];
    };
    (all.into_iter())
        .filter(|w| {
            let b = rect(w);
            id(w) != s.window
                && !shown.iter().any(|v| id(v) == id(w))
                && w["is_on_screen"] == true
                && w["on_current_space"] == true
                // Below 0: the desktop's own windows.
                && w["layer"].as_i64().unwrap_or(0) >= 0
                && b[2] >= 4.0
                && b[3] >= 4.0
                && b[0] < m[0] + m[2]
                && b[0] + b[2] > m[0]
                && b[1] < m[1] + m[3]
                && b[1] + b[3] > m[1]
        })
        .collect()
}

/// A line for each of them, after a read's rows: what accessibility has in it and how to reach
/// it; empty when there's none.
pub(super) fn note(data: &Path, s: &Sess, here: &dyn Fn() -> bool) -> String {
    if cfg!(windows) || s.window == 0 {
        return String::new();
    }
    let shown = windows(data, s.pid, here).unwrap_or_default();
    let wins = candidates(data, s, &shown, here);
    if wins.is_empty() {
        return String::new();
    }
    let got = own(data, "over", json!({"pid": s.pid, "windows": wins}), here)
        .map(|g| g["over"].as_array().cloned().unwrap_or_default())
        .unwrap_or_default();
    let app = &s.app;
    let lines: Vec<String> = (got.iter())
        .map(|o| {
            let id = o["window"].as_u64().unwrap_or(0);
            let items: Vec<&str> = (o["items"].as_array().into_iter().flatten())
                .filter_map(Value::as_str)
                .collect();
            let what = match o["role"].as_str() {
                Some("AXPopover") => "a popover",
                Some("AXMenu") => "a menu",
                Some("AXWindow") => "a window",
                Some(_) => "a part",
                None => {
                    return format!(
                        "Over it, {app}'s window {id}, which accessibility can't reach: `brigadier computer screenshot` shows it."
                    );
                }
            };
            let from = o["opener"]
                .as_str()
                .map_or(String::new(), |c| format!(" from {c}"));
            let title = o["title"].as_str().filter(|t| !t.is_empty());
            let title = title.map_or(String::new(), |t| format!(" \"{t}\""));
            let reach = match o["opener"].is_string() {
                true => "`brigadier computer menu \"<name>\"` presses one of them".to_string(),
                false => format!("`brigadier computer read {app} --window {id}` reads it"),
            };
            let items = match items.is_empty() {
                true => "no named controls".to_string(),
                false => items.join(" · "),
            };
            format!("Over it, {what}{title}{from} (window {id}): {items}. {reach}.")
        })
        .collect();
    format!("\n{}", lines.join("\n"))
}

/// A picture of each of them beside the window's `first`, numbered on from it: a window's
/// picture holds that window alone.
#[cfg(not(windows))]
pub(super) fn shots(data: &Path, s: &Sess, first: &Path, here: &dyn Fn() -> bool) -> String {
    let shown = windows(data, s.pid, here).unwrap_or_default();
    let n: u64 = (first.file_stem().and_then(|n| n.to_str()))
        .and_then(|n| n.parse().ok())
        .unwrap_or(0);
    let lines: Vec<String> = (candidates(data, s, &shown, here).iter().zip(n + 1..))
        .filter_map(|(w, n)| {
            let id = w["window_id"].as_u64()?;
            let file = first.with_file_name(format!("{n}.jpg"));
            let shot = json!({"pid": s.pid, "window_id": id, "include_accessibility_tree": false, "include_screenshot": true, "screenshot_out_file": file, "screenshot_format": "jpeg", "max_dimension": 1280});
            let found = call(data, "get_window_state", shot, here).ok()?;
            found["screenshot_file_path"].as_str()?;
            Some(format!("Over it, window {id}: {}", file.display()))
        })
        .collect();
    lines.iter().map(|l| format!("\n{l}")).collect()
}
