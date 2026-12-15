//! Windows front-lane escalation: routes actions that have no Windows background path (Chromium
//! content, custom canvases, double/right clicks, modifier chords, `--submit`, or controls whose
//! Win32/MSAA/UIA background paths refused) through `front::run_in_front` with Cua's
//! `delivery_mode: "foreground"`, behind the chat's Ask consent and user-stillness watch.

use super::super::act::{self, act};
use super::super::front;
use super::super::window::{self, roles};
use super::super::{Sess, Words, call, refuse};
use super::control;
use serde_json::{Value, json};
use std::path::Path;

/// Runs one foreground driver tool call (`click`, `double_click`, `right_click`, `scroll`) inside
/// the front lane. `n` re-verifies the target control after any consent wait when present.
#[allow(clippy::too_many_arguments)]
pub(super) fn tool_in_front(
    data: &Path,
    me: &str,
    s: &mut Sess,
    line: &str,
    tool: &str,
    mut args: Value,
    n: Option<u64>,
    no: Value,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    args["pid"] = s.pid.into();
    args["window_id"] = s.window.into();
    args["session"] = me.into();
    args["delivery_mode"] = "foreground".into();
    front::run_in_front(data, me, s, no, here, &mut |s| {
        let mut call_args = args.clone();
        if let Some(n) = n {
            let (row, _) = control(data, me, s, n, here)?;
            call_args["element_token"] = row["element_token"].clone();
        }
        act(data, me, s, line, tool, call_args, here)
    })
}

/// Types into control `[n]` in the front lane, re-verifying the control and its non-password state
/// right before sending. When `submit` is true, verifies the insertion and targets the same field
/// before pressing Return in the same foreground window.
#[allow(clippy::too_many_arguments)]
pub(super) fn type_in_front(
    data: &Path,
    me: &str,
    s: &mut Sess,
    line: &str,
    n: u64,
    text: &str,
    submit: bool,
    no: Value,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    front::run_in_front(data, me, s, no, here, &mut |s| {
        let (row, _) = control(data, me, s, n, here)?;
        if roles::secure(&row) {
            return Err(refuse(&format!("[{n}] is a password field. Ask the user.")));
        }
        let old = window::value(&row).unwrap_or("").to_owned();
        let args = json!({
            "pid": s.pid,
            "window_id": s.window,
            "session": me,
            "element_token": row["element_token"],
            "text": text,
            "delivery_mode": "foreground",
        });
        let typed = act(data, me, s, line, "type_text", args, here)?;
        if !submit {
            return Ok(typed);
        }
        let failed = typed.lines().next().is_some_and(|first| {
            first.contains("refused.")
                || first.contains("partly done.")
                || first.contains("outcome is unknown")
        });
        if failed {
            return Ok(format!(
                "{typed}\nReturn wasn't pressed because typing couldn't be confirmed."
            ));
        }
        let Ok((after, _)) = control(data, me, s, n, here) else {
            return Ok(format!(
                "{typed}\nReturn wasn't pressed because [{n}] moved or changed."
            ));
        };
        if roles::secure(&after) {
            return Ok(format!(
                "{typed}\nReturn wasn't pressed because [{n}] is a password field."
            ));
        }
        let inserted = window::value(&after).is_some_and(|new| {
            new.match_indices(text)
                .any(|(i, _)| old.strip_prefix(&new[..i]) == Some(&new[i + text.len()..]))
        });
        if !inserted {
            return Ok(format!(
                "{typed}\nReturn wasn't pressed because [{n}] didn't read back the inserted text."
            ));
        }
        let ret = json!({
            "pid": s.pid,
            "window_id": s.window,
            "session": me,
            "element_token": after["element_token"],
            "key": "return",
            "delivery_mode": "foreground",
        });
        act(
            data,
            me,
            s,
            &format!("{line} and pressed return"),
            "press_key",
            ret,
            here,
        )
    })
}

/// Sends a key or modifier chord in the front lane, re-verifying password protection right before
/// pasting so a newly opened password field can never receive foreground paste.
pub(super) fn key_in_front(
    data: &Path,
    me: &str,
    s: &mut Sess,
    keys: &str,
    no: Value,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    let parts: Vec<String> = keys.split('+').map(|k| k.trim().to_lowercase()).collect();
    let ctrl = parts.iter().any(|m| m == "ctrl" || m == "control");
    let shift = parts.iter().any(|m| m == "shift");
    let paste = (ctrl && parts.last().is_some_and(|k| k == "v"))
        || (shift
            && parts
                .last()
                .is_some_and(|k| matches!(k.as_str(), "insert" | "ins")));
    if paste && !s.secure.is_empty() {
        return Err(refuse(
            "This window has a password field, so no pasting. Ask the user.",
        ));
    }
    let (tool, mut args) = act::key(s, me, keys)?;
    args["delivery_mode"] = "foreground".into();
    let line = format!("Pressed {keys}");
    front::run_in_front(data, me, s, no, here, &mut |s| {
        if paste {
            let mut st = window::state_args(s, me);
            st.as_object_mut().unwrap().remove("session");
            let found = call(data, "get_window_state", st, here).map_err(|_| {
                refuse("Couldn't verify password fields before pasting. Ask the user.")
            })?;
            let has_secret = found["elements"]
                .as_array()
                .into_iter()
                .flatten()
                .any(roles::secure);
            if has_secret {
                return Err(refuse(
                    "This window has a password field, so no pasting. Ask the user.",
                ));
            }
        }
        act(data, me, s, &line, tool, args.clone(), here)
    })
}

/// Double or right click in the front lane (Windows has no reliable background route for these).
#[allow(clippy::too_many_arguments)]
pub(super) fn click_gesture(
    data: &Path,
    me: &str,
    s: &mut Sess,
    w: &Words,
    n: &dyn Fn(usize) -> Result<u64, Value>,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    let tool = if w.flags.contains("--double") {
        "double_click"
    } else {
        "right_click"
    };
    let no = refuse("This click requires the foreground on Windows.");
    if roles::popup(s.window).is_some() {
        return Err(refuse(
            "The window is blocked by a dialog. Answer the dialog first, then read again.",
        ));
    }
    if let Some(at) = w.values.get("--at") {
        let [x, y] = raw_pixels(s, at)?;
        return tool_in_front(
            data,
            me,
            s,
            &format!("Clicked at {x},{y}"),
            tool,
            json!({"x": x, "y": y}),
            None,
            no,
            here,
        );
    }
    let idx = n(0)?;
    let (row, _) = control(data, me, s, idx, here)?;
    tool_in_front(
        data,
        me,
        s,
        &format!("Clicked [{idx}]"),
        tool,
        json!({"element_token": row["element_token"]}),
        Some(idx),
        no,
        here,
    )
}

/// Parses screenshot-local `X,Y` coordinates against the last whole-window capture.
pub(super) fn raw_pixels(s: &Sess, at: &str) -> Result<[f64; 2], Value> {
    let (_, _, size) = s
        .windows_capture
        .filter(|(window, _, _)| *window == s.window)
        .ok_or_else(|| refuse("Take a whole-window screenshot first."))?;
    let point = at
        .split(',')
        .map(|v| v.trim().parse::<f64>())
        .collect::<Result<Vec<_>, _>>();
    let [x, y] = point.as_deref().unwrap_or_default() else {
        return Err(refuse("--at needs X,Y in the screenshot's pixels."));
    };
    if !(0.0..size[0]).contains(x) || !(0.0..size[1]).contains(y) {
        return Err(refuse("The point is outside the screenshot."));
    }
    Ok([*x, *y])
}

/// Normalized screenshot coordinates and window bounds for Win32 background pixel clicks.
pub(super) fn pixels(s: &Sess, at: &str) -> Result<([f64; 2], [f64; 4]), Value> {
    let [x, y] = raw_pixels(s, at)?;
    let (_, bounds, size) = s
        .windows_capture
        .filter(|(window, _, _)| *window == s.window)
        .ok_or_else(|| refuse("Take a whole-window screenshot first."))?;
    Ok(([x / size[0], y / size[1]], bounds))
}

/// Maps a key or native menu shortcut to the helper's Win32 background request.
pub(super) fn bg_key(name: &str, no_paste: bool) -> Result<Value, Value> {
    let keys = name.to_ascii_lowercase();
    let keys: Vec<_> = keys.split('+').map(str::trim).collect();
    match keys.as_slice() {
        ["ctrl" | "control", "v"] if no_paste => {
            return Err(refuse(
                "This window has a password field, so no pasting. Ask the user.",
            ));
        }
        ["ctrl" | "control", rest @ .., key]
            if (matches!(rest, [] | ["shift"]))
                && key.len() == 1
                && key.as_bytes()[0].is_ascii_alphanumeric() =>
        {
            let shortcut = format!("Ctrl+{}{key}", if rest.is_empty() { "" } else { "Shift+" });
            return Ok(json!({"kind":"shortcut", "shortcut":shortcut, "no_paste":no_paste}));
        }
        _ => {}
    }
    let vk = match keys.as_slice() {
        ["return" | "enter"] => 0x0d,
        ["escape" | "esc"] => 0x1b,
        ["tab"] => 0x09,
        ["backspace"] => 0x08,
        ["delete" | "del" | "forwarddelete"] => 0x2e,
        ["up"] => 0x26,
        ["down"] => 0x28,
        ["left"] => 0x25,
        ["right"] => 0x27,
        ["home"] => 0x24,
        ["end"] => 0x23,
        ["pageup"] => 0x21,
        ["pagedown"] => 0x22,
        [f] if f.starts_with('f') => f[1..]
            .parse::<u32>()
            .ok()
            .filter(|n| (1..=24).contains(n))
            .map_or(0, |n| 0x6f + n),
        _ => 0,
    };
    if vk == 0 {
        return Err(refuse(
            "Use a named Windows key or a native menu shortcut such as ctrl+s. Use type for text.",
        ));
    }
    Ok(json!({"kind":"key", "vk":vk}))
}
