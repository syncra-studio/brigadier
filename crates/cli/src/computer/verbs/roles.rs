//! Windows window metadata and the readable projection of Cua's structured UIA rows.

use serde_json::Value;
use std::collections::HashMap;
use std::fmt::Write;
use windows_sys::Win32::Foundation::HWND;
use windows_sys::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, GW_ENABLEDPOPUP, GetClassNameW, GetWindow, GetWindowThreadProcessId,
    IsIconic, IsWindowVisible,
};

pub(crate) const MINIMIZED: &str =
    "The window is minimized or hidden. Ask the user to restore it, then read it again.";

/// Minimized, or cloaked: a minimized Store app's window leaves its frame, hidden, and the app is
/// suspended, so it reads empty.
pub(crate) fn minimized(window: u64) -> bool {
    let window = window as HWND;
    let mut cloaked = 0u32;
    let (at, size) = ((&mut cloaked as *mut u32).cast(), 4);
    let read = unsafe { DwmGetWindowAttribute(window, DWMWA_CLOAKED as u32, at, size) } == 0;
    let iconic = unsafe { IsIconic(window) } != 0;
    iconic || (read && cloaked != 0)
}

fn class(window: HWND) -> String {
    let mut buf = [0; 256];
    let len = unsafe { GetClassNameW(window, buf.as_mut_ptr(), buf.len() as i32) };
    String::from_utf16_lossy(&buf[..len as usize])
}

/// Cua 0.76.3 walks SAL windows through MSAA, which supplies no password flags.
pub(crate) fn msaa(window: u64) -> bool {
    class(window as HWND).starts_with("SAL")
}

pub(crate) const MSAA: &str = "This window's accessibility provider cannot identify password fields. Use a screenshot to look at it.";

pub(crate) fn dialog(window: u64) -> bool {
    class(window as HWND) == "#32770"
}

/// The modal dialog `window` owns and waits on: a native `#32770` message box, or any enabled
/// visible popup while `window` itself is disabled by it.
pub(crate) fn popup(window: u64) -> Option<u64> {
    let w = window as HWND;
    let p = unsafe { GetWindow(w, GW_ENABLEDPOPUP) };
    if p.is_null() || p == w {
        return None;
    }
    let modal = dialog(p as u64)
        || (unsafe { IsWindowEnabled(w) } == 0
            && unsafe { IsWindowVisible(p) } != 0
            && unsafe { IsWindowEnabled(p) } != 0);
    modal.then_some(p as u64)
}

pub(crate) fn chromium(pid: i64) -> bool {
    let Some(exe) = i32::try_from(pid)
        .ok()
        .and_then(brigadier_frames::procs::exe)
    else {
        return false;
    };
    exe.parent().is_some_and(|dir| {
        dir.join("icudtl.dat").is_file()
            || exe.file_stem().is_some_and(|name| {
                ["chrome", "msedge", "brave", "vivaldi", "opera", "chromium"]
                    .iter()
                    .any(|browser| name.eq_ignore_ascii_case(browser))
            })
    })
}

/// ApplicationFrameHost owns the outer HWND. The CoreWindow child names the hosted process.
pub(crate) fn hosted_app(window: u64) -> Option<String> {
    let frame = window as HWND;
    if class(frame) != "ApplicationFrameWindow" {
        return None;
    }
    unsafe extern "system" fn find(child: HWND, out: isize) -> i32 {
        if class(child) != "Windows.UI.Core.CoreWindow" {
            return 1;
        }
        let pid = unsafe { &mut *(out as *mut u32) };
        unsafe { GetWindowThreadProcessId(child, pid) };
        i32::from(*pid == 0)
    }
    let mut pid = 0u32;
    unsafe { EnumChildWindows(frame, Some(find), (&mut pid as *mut u32) as isize) };
    let exe = brigadier_frames::procs::exe(i32::try_from(pid).ok()?)?;
    let name = exe.file_stem()?;
    (!name.eq_ignore_ascii_case("ApplicationFrameHost"))
        .then(|| name.to_string_lossy().into_owned())
}

pub(crate) fn secure(row: &Value) -> bool {
    row["is_password"] == true
        || row["subrole"] == super::super::SECURE
        || (row["role"] == "Edit" && row["is_password"] != false)
}

/// Quotes and line breaks in app text must stay inside the row that contains them.
pub(crate) fn quoted(text: &str) -> String {
    format!("{text:?}")
}

pub(crate) fn row(e: &Value) -> String {
    let mut out = String::new();
    if let Some(n) = e["element_index"].as_u64() {
        let _ = write!(out, "[{n}] ");
    }
    if secure(e) {
        out.push_str("password field (hidden)");
        return out;
    }
    let role = e["role"].as_str().unwrap_or("");
    out.push_str(
        if !role.is_empty() && role.bytes().all(|b| b.is_ascii_alphanumeric()) {
            role
        } else {
            "Control"
        },
    );
    if let Some(label) = e["label"].as_str() {
        let _ = write!(out, " {}", quoted(label));
    }
    if let Some(value) = super::value(e) {
        let _ = write!(out, " [value={}]", quoted(value));
    }
    if e["enabled"] == false {
        out.push_str(" (disabled)");
    }
    out
}

/// The two arrays retain their order, with parent_index pointing to the nearest numbered parent.
/// Rebuild that hierarchy without inspecting the driver's Markdown or any app text for syntax.
pub(crate) fn tree(found: &Value, menus: bool) -> String {
    let mut children: HashMap<Option<u64>, Vec<&Value>> = HashMap::new();
    for key in ["observations", "elements"] {
        for e in found[key].as_array().into_iter().flatten() {
            children
                .entry(e["parent_index"].as_u64())
                .or_default()
                .push(e);
        }
    }
    fn append(
        out: &mut String,
        children: &mut HashMap<Option<u64>, Vec<&Value>>,
        parent: Option<u64>,
        menus: bool,
    ) {
        for e in children.remove(&parent).into_iter().flatten() {
            if !menus && matches!(e["role"].as_str(), Some("MenuBar" | "Menu" | "MenuItem")) {
                continue;
            }
            let depth = e["depth"].as_u64().unwrap_or(0).min(25) as usize;
            let _ = writeln!(out, "{:width$}- {}", "", row(e), width = depth * 2);
            if let Some(n) = e["element_index"].as_u64() {
                append(out, children, Some(n), menus);
            }
        }
    }
    let mut out = String::new();
    append(&mut out, &mut children, None, menus);
    out.truncate(out.trim_end().len());
    out
}
