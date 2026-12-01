//! The user's own keyboard and mouse, watched by low-level hooks, for how long since they were used.

use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::{mem, ptr, sync::mpsc, thread};
use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::SystemInformation::{GetTickCount, GetTickCount64};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetLastInputInfo, LASTINPUTINFO, VK_CONTROL, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN,
    VK_MENU, VK_RCONTROL, VK_RMENU, VK_RSHIFT, VK_RWIN, VK_SHIFT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetMessageW, HC_ACTION, HHOOK, KBDLLHOOKSTRUCT, LLKHF_INJECTED,
    LLKHF_LOWER_IL_INJECTED, LLMHF_INJECTED, LLMHF_LOWER_IL_INJECTED, MSG, MSLLHOOKSTRUCT,
    SetTimer, SetWindowsHookExW, UnhookWindowsHookEx, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_LBUTTONDOWN,
    WM_TIMER,
};

/// When the user's own input was last seen, by kind, in `GetTickCount64` milliseconds; 0 never.
/// Input any program injects is flagged so by Windows and not counted: the driver injects a key on
/// some activations, which would read as the user.
static ANY: AtomicU64 = AtomicU64::new(0);
pub(super) static INPUT_EPOCH: AtomicU64 = AtomicU64::new(0);
static CLICK: AtomicU64 = AtomicU64::new(0);
static MODIFIER: AtomicU64 = AtomicU64::new(0);

/// Set when the hooks couldn't be installed: the user's input can't be told apart, so `idle` says
/// they're there now, every time.
pub(super) static BLIND: AtomicBool = AtomicBool::new(false);

/// When either hook last ran, for any input, injected or not, in `GetTickCount` milliseconds.
static SEEN: AtomicU32 = AtomicU32::new(0);

/// Watches the user's keyboard and mouse for the rest of this process, from before the driver
/// starts; returns once both hooks are in, or failed. Until the first event, any input counts from
/// Windows' own last-input time, or from now when that can't be read.
pub fn watch_input() {
    let mut last = LASTINPUTINFO {
        cbSize: mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    let now = unsafe { GetTickCount64() };
    let since = match unsafe { GetLastInputInfo(&mut last) } != 0 {
        true => now.saturating_sub(unsafe { GetTickCount() }.wrapping_sub(last.dwTime).into()),
        false => now,
    };
    ANY.store(since.max(1), Ordering::Relaxed);
    let (to, installed) = mpsc::channel();
    thread::spawn(move || unsafe {
        let me = GetModuleHandleW(ptr::null());
        let hook = || -> [HHOOK; 2] {
            SEEN.store(GetTickCount(), Ordering::Relaxed);
            [
                SetWindowsHookExW(WH_KEYBOARD_LL, Some(keys), me, 0),
                SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), me, 0),
            ]
        };
        let mut hooks = hook();
        let watched = !hooks.contains(&ptr::null_mut()) && super::actions::watch_foreground();
        let _ = to.send(watched);
        SetTimer(ptr::null_mut(), 0, 1000, None);
        // Low-level hooks run on this thread's messages.
        let mut msg: MSG = mem::zeroed();
        while GetMessageW(&mut msg, ptr::null_mut(), 0, 0) > 0 {
            // Windows drops a low-level hook that once answers too slowly, and doesn't say so.
            if msg.message == WM_TIMER && missed() {
                hooks.iter().for_each(|&h| _ = UnhookWindowsHookEx(h));
                hooks = hook();
                eprintln!("brigadier-computer: Windows dropped the input hooks; installed again");
                if hooks.contains(&ptr::null_mut()) {
                    break;
                }
            }
        }
        // The loop ended, so the hooks no longer run.
        BLIND.store(true, Ordering::Relaxed);
    });
    if installed.recv() != Ok(true) {
        eprintln!("brigadier-computer: can't watch the keyboard and mouse: never idle");
        BLIND.store(true, Ordering::Relaxed);
    }
}

/// Windows had input half a second or more after the hooks last ran: they missed it, so it counts
/// as the user's.
fn missed() -> bool {
    let mut last = LASTINPUTINFO {
        cbSize: mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    let seen = SEEN.load(Ordering::Relaxed);
    if unsafe { GetLastInputInfo(&mut last) } == 0 || (last.dwTime.wrapping_sub(seen) as i32) < 500
    {
        return false;
    }
    let ago = unsafe { GetTickCount() }.wrapping_sub(last.dwTime);
    let at = unsafe { GetTickCount64() }.saturating_sub(ago.into());
    ANY.fetch_max(at, Ordering::Relaxed);
    INPUT_EPOCH.fetch_add(1, Ordering::Release);
    true
}

unsafe extern "system" fn keys(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        SEEN.store(unsafe { GetTickCount() }, Ordering::Relaxed);
        let k = unsafe { &*(l as *const KBDLLHOOKSTRUCT) };
        if k.flags & (LLKHF_INJECTED | LLKHF_LOWER_IL_INJECTED) == 0 {
            let now = unsafe { GetTickCount64() };
            ANY.store(now, Ordering::Relaxed);
            INPUT_EPOCH.fetch_add(1, Ordering::Release);
            let modifiers = [
                VK_SHIFT,
                VK_CONTROL,
                VK_MENU,
                VK_LSHIFT,
                VK_RSHIFT,
                VK_LCONTROL,
                VK_RCONTROL,
                VK_LMENU,
                VK_RMENU,
                VK_LWIN,
                VK_RWIN,
            ];
            if modifiers.contains(&(k.vkCode as u16)) {
                MODIFIER.store(now, Ordering::Relaxed);
            }
        }
    }
    unsafe { CallNextHookEx(ptr::null_mut(), code, w, l) }
}

unsafe extern "system" fn mouse(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        SEEN.store(unsafe { GetTickCount() }, Ordering::Relaxed);
        let m = unsafe { &*(l as *const MSLLHOOKSTRUCT) };
        if m.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED) == 0 {
            let now = unsafe { GetTickCount64() };
            ANY.store(now, Ordering::Relaxed);
            INPUT_EPOCH.fetch_add(1, Ordering::Release);
            if w == WM_LBUTTONDOWN as WPARAM {
                CLICK.store(now, Ordering::Relaxed);
            }
        }
    }
    unsafe { CallNextHookEx(ptr::null_mut(), code, w, l) }
}

/// Seconds since the user's own input: any (moved, clicked or typed), a left click, a modifier
/// pressed or let go. Never seen reads as a very long time; with no hooks, all just now.
pub(super) fn idle() -> Value {
    if BLIND.load(Ordering::Relaxed) {
        return json!({"any": 0.0, "click": 0.0, "modifier": 0.0});
    }
    let now = unsafe { GetTickCount64() };
    let secs = |at: &AtomicU64| match at.load(Ordering::Relaxed) {
        0 => f64::MAX,
        at => now.saturating_sub(at) as f64 / 1000.0,
    };
    json!({"any": secs(&ANY), "click": secs(&CLICK), "modifier": secs(&MODIFIER)})
}
