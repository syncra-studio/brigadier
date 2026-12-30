use super::{Action, Target, UNAVAILABLE};
use serde_json::Value;
use std::mem;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

pub(super) fn menu(app: &Target, p: &Value) -> Action {
    let root = unsafe { GetMenu(app.window) };
    let by = p["shortcut"].as_str();
    let path: Vec<&str> = p["path"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let mut matches = Vec::new();
    find_menu(root, by, &path, 0, &mut matches);
    let [(menu, pos, id, pastes)] = matches.as_slice() else {
        if by.is_some() && matches.is_empty() {
            return Err(UNAVAILABLE);
        }
        return Err(
            "No unique enabled Windows menu command matches. Use a visible control or ask the user.",
        );
    };
    if p["no_paste"] == true && *pastes {
        return Err("This window has a password field, so no pasting. Ask the user.");
    }
    let mut info = MENUINFO {
        cbSize: mem::size_of::<MENUINFO>() as u32,
        fMask: MIM_STYLE,
        ..Default::default()
    };
    if unsafe { GetMenuInfo(*menu, &mut info) } == 0 {
        return Err(UNAVAILABLE);
    }
    if info.dwStyle & MNS_NOTIFYBYPOS != 0 {
        app.post(app.window, WM_MENUCOMMAND, *pos as usize, *menu as isize)
    } else {
        app.post(app.window, WM_COMMAND, *id as usize, 0)
    }
}

fn find_menu(
    menu: HMENU,
    by: Option<&str>,
    path: &[&str],
    depth: usize,
    out: &mut Vec<(HMENU, u32, u32, bool)>,
) {
    if menu.is_null() || depth == 12 || out.len() > 1 {
        return;
    }
    for pos in 0..unsafe { GetMenuItemCount(menu) }.clamp(0, 512) as u32 {
        let mut caption = [0u16; 512];
        let mut item = MENUITEMINFOW {
            cbSize: mem::size_of::<MENUITEMINFOW>() as u32,
            fMask: MIIM_ID | MIIM_STATE | MIIM_SUBMENU | MIIM_STRING | MIIM_FTYPE,
            dwTypeData: caption.as_mut_ptr(),
            cch: caption.len() as u32,
            ..Default::default()
        };
        if unsafe { GetMenuItemInfoW(menu, pos, 1, &mut item) } == 0
            || item.fState & (MFS_DISABLED | MFS_GRAYED) != 0
            || item.fType & (MFT_SEPARATOR | MFT_OWNERDRAW) != 0
        {
            continue;
        }
        let caption = String::from_utf16_lossy(&caption[..item.cch.min(511) as usize]);
        let (label, shortcut) = caption.split_once('\t').unwrap_or((&caption, ""));
        let label = label
            .replace("&&", "\0")
            .replace('&', "")
            .replace('\0', "&");
        let rest = match by {
            Some(_) => path,
            None if path
                .first()
                .is_some_and(|p| p.eq_ignore_ascii_case(label.trim())) =>
            {
                &path[1..]
            }
            None => continue,
        };
        if !item.hSubMenu.is_null() {
            find_menu(item.hSubMenu, by, rest, depth + 1, out);
        } else if item.wID > 0
            && item.wID <= u16::MAX.into()
            && match by {
                Some(by) => shortcut.eq_ignore_ascii_case(by),
                None => rest.is_empty(),
            }
        {
            // By its Ctrl+V too, which finds a paste item in any language.
            let pastes = label.to_ascii_lowercase().contains("paste")
                || shortcut.trim().to_ascii_lowercase().ends_with("+v");
            out.push((menu, pos, item.wID, pastes));
        }
        if out.len() > 1 {
            break;
        }
    }
}
