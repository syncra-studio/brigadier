//! Native Win32 background routes beyond plain push buttons and edits: modal-dialog blocking,
//! WinForms class normalization, ComboBox selection, ListBox selection, single-edit containers
//! (such as WinForms NumericUpDown), and native scrollbar detection.

use super::{Action, Target, UNAVAILABLE, UNKNOWN, class, client, message, point};
use serde_json::{Value, json};
use std::mem;
use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
use windows_sys::Win32::UI::Controls::{
    COMBOBOXINFO, EM_GETPASSWORDCHAR, EM_GETSEL, EM_REPLACESEL, GetComboBoxInfo,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CB_ERR, CB_FINDSTRINGEXACT, CB_GETCOUNT, CB_GETLBTEXT, CB_GETLBTEXTLEN, CB_SETCURSEL,
    CBN_EDITCHANGE, CBN_SELCHANGE, CBN_SELENDOK, CBS_DROPDOWNLIST, CBS_SIMPLE, ES_MULTILINE,
    ES_PASSWORD, ES_READONLY, EnumChildWindows, GW_ENABLEDPOPUP, GWL_STYLE, GetDlgCtrlID,
    GetParent, GetWindow, GetWindowLongW, GetWindowRect, IsWindowUnicode, IsWindowVisible, LB_ERR,
    LB_GETTEXT, LB_GETTEXTLEN, LB_ITEMFROMPOINT, LB_SETCURSEL, LB_SETSEL, LBN_SELCHANGE,
    LBS_EXTENDEDSEL, LBS_MULTIPLESEL, WM_COMMAND, WS_HSCROLL, WS_VSCROLL,
};

pub(super) const PROTECTED: &str = "The control is protected or read-only. Ask the user.";
pub(super) const MODAL_BLOCKED: &str =
    "The window is blocked by a dialog. Answer the dialog first, then read again.";

/// A modal dialog owned by `window`: the owner is disabled while an enabled visible popup is up.
/// Modeless owned windows (floating palettes) leave the owner enabled and are not treated as modal.
pub(super) fn modal_blocker(window: HWND) -> Option<HWND> {
    if unsafe { IsWindowEnabled(window) } != 0 {
        return None;
    }
    let popup = unsafe { GetWindow(window, GW_ENABLEDPOPUP) };
    if !popup.is_null()
        && popup != window
        && unsafe { IsWindowVisible(popup) } != 0
        && unsafe { IsWindowEnabled(popup) } != 0
    {
        Some(popup)
    } else {
        None
    }
}

/// Resolves `window` when blocked by a modal dialog: retargets to the modal dialog if `p` aims at
/// a control inside it, otherwise refuses with `MODAL_BLOCKED`.
pub(super) fn resolve_modal(
    window: HWND,
    pid: u32,
    p: &Value,
    owner: fn(HWND) -> Option<u32>,
) -> Result<HWND, &'static str> {
    let Some(popup) = modal_blocker(window) else {
        return Ok(window);
    };
    if owner(popup) == Some(pid) && targets_popup(popup, p) {
        Ok(popup)
    } else {
        Err(MODAL_BLOCKED)
    }
}

/// Whether request `p`'s target screen point lies inside `popup`'s window rectangle.
fn targets_popup(popup: HWND, p: &Value) -> bool {
    let pt = if let Some(arr) = p["frame"].as_array()
        && let [x, y, w, h] = arr.as_slice()
        && let (Some(x), Some(y), Some(w), Some(h)) =
            (x.as_f64(), y.as_f64(), w.as_f64(), h.as_f64())
    {
        Some((x + w / 2.0, y + h / 2.0))
    } else if p["capture_bounds"].is_null()
        && let Some(arr) = p["point"].as_array()
        && let [x, y] = arr.as_slice()
        && let (Some(x), Some(y)) = (x.as_f64(), y.as_f64())
    {
        Some((x, y))
    } else {
        None
    };
    let Some((x, y)) = pt else { return false };
    let mut r = RECT::default();
    let ok = unsafe { GetWindowRect(popup, &mut r) != 0 };
    ok && x >= f64::from(r.left)
        && x < f64::from(r.right)
        && y >= f64::from(r.top)
        && y < f64::from(r.bottom)
}

/// Reduces WinForms dynamic class names (`WindowsForms10.EDIT.app.0.…`) to their Win32 base name.
pub(super) fn base_class(name: &str) -> &str {
    if let Some(rest) = name.strip_prefix("WindowsForms10.") {
        rest.split('.').next().unwrap_or(name)
    } else {
        name
    }
}

pub(super) fn is_button(name: &str) -> bool {
    base_class(name).eq_ignore_ascii_case("Button")
}

pub(super) fn is_edit(name: &str) -> bool {
    base_class(name).eq_ignore_ascii_case("Edit")
}

pub(super) fn is_combo(name: &str) -> bool {
    base_class(name).eq_ignore_ascii_case("ComboBox")
}

pub(super) fn is_listbox(name: &str) -> bool {
    base_class(name).eq_ignore_ascii_case("ListBox")
}

/// Whether `child` handles native `WM_VSCROLL`/`WM_HSCROLL` messages for `direction`.
pub(super) fn is_scrollable(child: HWND, direction: &str) -> bool {
    let style = unsafe { GetWindowLongW(child, GWL_STYLE) } as u32;
    let axis = match direction {
        "up" | "down" => style & WS_VSCROLL != 0,
        "left" | "right" => style & WS_HSCROLL != 0,
        _ => false,
    };
    if axis {
        return true;
    }
    let raw = class(child);
    let name = base_class(&raw);
    name.eq_ignore_ascii_case("ScrollBar")
        || name.eq_ignore_ascii_case("Edit")
        || name.eq_ignore_ascii_case("ListBox")
        || name.eq_ignore_ascii_case("ComboBox")
        || name.eq_ignore_ascii_case("SysListView32")
        || name.eq_ignore_ascii_case("SysTreeView32")
        || name.to_ascii_lowercase().starts_with("richedit")
}

/// A container control (like WinForms NumericUpDown) whose own bounds match `frame` and that has
/// exactly one direct visible, enabled Edit child.
pub(super) fn only_edit_child(container: HWND, frame: [f64; 4], role: &str) -> Option<HWND> {
    if !matches!(role, "Spinner" | "Edit" | "ComboBox") {
        return None;
    }
    let mut bounds = RECT::default();
    if unsafe { GetWindowRect(container, &mut bounds) } == 0
        || [bounds.left, bounds.top, bounds.right, bounds.bottom]
            .into_iter()
            .zip([frame[0], frame[1], frame[0] + frame[2], frame[1] + frame[3]])
            .any(|(a, b)| (f64::from(a) - b).abs() > 4.0)
    {
        return None;
    }
    struct Scan {
        parent: HWND,
        found: Option<HWND>,
        many: bool,
    }
    unsafe extern "system" fn visit(child: HWND, param: LPARAM) -> i32 {
        let scan = unsafe { &mut *(param as *mut Scan) };
        if unsafe { GetParent(child) } == scan.parent
            && unsafe { IsWindowVisible(child) } != 0
            && unsafe { IsWindowEnabled(child) } != 0
            && is_edit(&class(child))
        {
            if scan.found.is_some() {
                scan.many = true;
                return 0;
            }
            scan.found = Some(child);
        }
        1
    }
    let mut scan = Scan {
        parent: container,
        found: None,
        many: false,
    };
    unsafe { EnumChildWindows(container, Some(visit), (&mut scan as *mut Scan) as LPARAM) };
    (!scan.many).then_some(scan.found).flatten()
}

/// Inserts into a direct Win32 Edit matching `frame`, or into the sole Edit child of a verified
/// container (such as a WinForms NumericUpDown) whose own bounds match `frame`.
pub(super) fn insert_edit_for(
    app: &Target,
    hit: HWND,
    frame: [f64; 4],
    role: &str,
    text: &str,
) -> Action {
    let direct = insert_edit(app, hit, Some(frame), text);
    if direct != Err(UNAVAILABLE) {
        return direct;
    }
    let parent = unsafe { GetParent(hit) };
    if !parent.is_null()
        && parent != app.window
        && only_edit_child(parent, frame, role) == Some(hit)
    {
        return insert_edit(app, hit, None, text);
    }
    Err(UNAVAILABLE)
}

/// Inserts `text` into a verified standard Unicode Win32 Edit HWND in the background.
pub(super) fn insert_edit(
    app: &Target,
    edit: HWND,
    expected_frame: Option<[f64; 4]>,
    text: &str,
) -> Action {
    let mut bounds = RECT::default();
    if !is_edit(&class(edit))
        || unsafe { IsWindowUnicode(edit) } == 0
        || unsafe { GetWindowRect(edit, &mut bounds) } == 0
    {
        return Err(UNAVAILABLE);
    }
    if let Some([x, y, w, h]) = expected_frame
        && [bounds.left, bounds.top, bounds.right, bounds.bottom]
            .into_iter()
            .zip([x, y, x + w, y + h])
            .any(|(a, b)| (f64::from(a) - b).abs() > 2.0)
    {
        return Err(UNAVAILABLE);
    }
    app.check(edit)?;
    let style = unsafe { GetWindowLongW(edit, GWL_STYLE) };
    if style & (ES_PASSWORD | ES_READONLY) != 0
        || message(edit, EM_GETPASSWORDCHAR, 0, 0) != Some(0)
    {
        return Err(PROTECTED);
    }
    if style & ES_MULTILINE == 0 && text.contains(['\r', '\n']) {
        return Err("This field only accepts one line.");
    }
    let wide: Vec<u16> = text.encode_utf16().chain([0]).collect();
    let caret = message(edit, EM_GETSEL, 0, 0).ok_or(UNAVAILABLE)? as u32;
    if caret == u32::MAX || caret & 0xffff != caret >> 16 {
        return Err(
            "The field has a selection or its caret could not be verified. Its text was kept.",
        );
    }
    app.check(edit)?;
    message(edit, EM_REPLACESEL, 1, wide.as_ptr() as isize).ok_or(UNKNOWN)?;
    Ok(())
}

/// Selects a matching option on a Win32 ComboBox, or inserts into its Edit child if editable.
pub(super) fn combo_type(app: &Target, combo: HWND, text: &str) -> Action {
    app.check(combo)?;
    let style = unsafe { GetWindowLongW(combo, GWL_STYLE) };
    let drop_down_list = (style & 0x3) == CBS_DROPDOWNLIST && (style & 0x3) != CBS_SIMPLE;
    let wide: Vec<u16> = text.encode_utf16().chain([0]).collect();
    if let Some(index) = find_combo_item(combo, text, &wide) {
        app.check(combo)?;
        let prev = message(combo, CB_SETCURSEL, index, 0).ok_or(UNKNOWN)? as i32;
        if prev == CB_ERR {
            return Err(UNAVAILABLE);
        }
        notify_parent(app, combo, CBN_SELENDOK as u16)?;
        return notify_parent(app, combo, CBN_SELCHANGE as u16);
    }
    if drop_down_list {
        return Err("No matching option in that dropdown list. Read the window again.");
    }
    let mut info = COMBOBOXINFO {
        cbSize: mem::size_of::<COMBOBOXINFO>() as u32,
        ..Default::default()
    };
    if unsafe { GetComboBoxInfo(combo, &mut info) } == 0 || info.hwndItem.is_null() {
        return Err(UNAVAILABLE);
    }
    insert_edit(app, info.hwndItem, None, text)?;
    let _ = notify_parent(app, combo, CBN_EDITCHANGE as u16);
    Ok(())
}

fn find_combo_item(combo: HWND, text: &str, wide: &[u16]) -> Option<usize> {
    if let Some(found) = message(
        combo,
        CB_FINDSTRINGEXACT,
        usize::MAX,
        wide.as_ptr() as isize,
    ) {
        let idx = found as i32;
        if idx != CB_ERR && idx >= 0 {
            return Some(idx as usize);
        }
    }
    let count = message(combo, CB_GETCOUNT, 0, 0)? as i32;
    if count <= 0 || count > 2048 {
        return None;
    }
    let want = text.trim();
    for i in 0..count as usize {
        let len = message(combo, CB_GETLBTEXTLEN, i, 0)? as i32;
        if !(0..=4096).contains(&len) {
            continue;
        }
        let mut buf = vec![0u16; len as usize + 1];
        if message(combo, CB_GETLBTEXT, i, buf.as_mut_ptr() as isize).is_some() {
            let item = String::from_utf16_lossy(&buf[..len as usize]);
            if item.trim().eq_ignore_ascii_case(want) {
                return Some(i);
            }
        }
    }
    None
}

/// Selects the exact ListBox row at the target's geometry and verifies its label when given.
pub(super) fn listbox_click(app: &Target, list: HWND, target: &Value) -> Action {
    app.check(list)?;
    let coords = target["frame"].as_array().ok_or(UNAVAILABLE)?;
    let [x, y, w, h] = coords.as_slice() else {
        return Err(UNAVAILABLE);
    };
    let (x, y, w, h) = (
        x.as_f64().ok_or(UNAVAILABLE)?,
        y.as_f64().ok_or(UNAVAILABLE)?,
        w.as_f64().ok_or(UNAVAILABLE)?,
        h.as_f64().ok_or(UNAVAILABLE)?,
    );
    let local = client(list, point(&json!([x + w / 2.0, y + h / 2.0]))?)?;
    let lparam = ((local.x as u16) as isize) | (((local.y as u16) as isize) << 16);
    let hit = message(list, LB_ITEMFROMPOINT, 0, lparam).ok_or(UNAVAILABLE)? as u32;
    if (hit >> 16) != 0 {
        return Err(UNAVAILABLE);
    }
    let idx = (hit & 0xffff) as usize;
    if let Some(want) = target["label"].as_str().filter(|s| !s.is_empty()) {
        let len = message(list, LB_GETTEXTLEN, idx, 0).ok_or(UNAVAILABLE)? as i32;
        if !(0..=4096).contains(&len) {
            return Err(UNAVAILABLE);
        }
        let mut buf = vec![0u16; len as usize + 1];
        message(list, LB_GETTEXT, idx, buf.as_mut_ptr() as isize).ok_or(UNAVAILABLE)?;
        if String::from_utf16_lossy(&buf[..len as usize]) != want {
            return Err(UNAVAILABLE);
        }
    }
    app.check(list)?;
    let style = unsafe { GetWindowLongW(list, GWL_STYLE) };
    let multi = style & (LBS_MULTIPLESEL | LBS_EXTENDEDSEL) != 0;
    let ok = if multi {
        message(list, LB_SETSEL, 1, idx as isize)
    } else {
        message(list, LB_SETCURSEL, idx, 0)
    };
    if ok.is_none_or(|r| r as i32 == LB_ERR) {
        return Err(UNAVAILABLE);
    }
    notify_parent(app, list, LBN_SELCHANGE as u16)
}

fn notify_parent(app: &Target, child: HWND, code: u16) -> Action {
    let parent = unsafe { GetParent(child) };
    if parent.is_null() {
        return Ok(());
    }
    let id = unsafe { GetDlgCtrlID(child) } as u16;
    let wparam = usize::from(id) | (usize::from(code) << 16);
    app.post(parent, WM_COMMAND, wparam, child as isize)
}
