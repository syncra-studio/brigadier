//! Windows input stays on the selected window's message queue.

use super::{BLIND, INPUT_EPOCH, front, idle, owner, restore};
use serde_json::{Value, json};
use std::sync::Mutex;
use std::sync::atomic::{
    AtomicBool, AtomicU32,
    Ordering::{Acquire, Relaxed, Release},
};
use std::time::{Duration, Instant};
use std::{mem, ptr, thread};
use windows_sys::Win32::Foundation::{HWND, POINT, RECT};
use windows_sys::Win32::Graphics::Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute};
use windows_sys::Win32::Graphics::Gdi::MapWindowPoints;
use windows_sys::Win32::System::SystemInformation::GetTickCount;
use windows_sys::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, IsWindowEnabled, MAPVK_VK_TO_VSC_EX, MapVirtualKeyW, VK_CONTROL, VK_LWIN,
    VK_MENU, VK_RWIN, VK_SHIFT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

#[path = "button_windows.rs"]
mod buttons;
#[path = "controls_windows.rs"]
mod controls;
#[path = "menu_windows.rs"]
mod menus;
#[path = "msaa_windows.rs"]
mod msaa;

static ACTION: Mutex<()> = Mutex::new(());
static WATCH_PID: AtomicU32 = AtomicU32::new(0);
static WATCH_FROM: AtomicU32 = AtomicU32::new(0);
static ACTIVATED: AtomicBool = AtomicBool::new(false);
/// A begun action's target, the front before it, the input epoch then, and when it began.
static ARMED: Mutex<Option<(u32, Front, u64, Instant)>> = Mutex::new(None);
/// Longer than the daemon gives a begun action: one whose end never comes holds no later one.
const HELD: Duration = Duration::from_secs(60);
const ONE: &str = "A Windows action is still in progress.";
/// The process in front and its window.
type Front = (Option<u32>, usize);

pub(super) fn watch_foreground() -> bool {
    let hook = unsafe {
        SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_FOREGROUND,
            ptr::null_mut(),
            Some(activated),
            0,
            0,
            WINEVENT_OUTOFCONTEXT,
        )
    };
    !hook.is_null()
}

unsafe extern "system" fn activated(
    _: HWINEVENTHOOK,
    _: u32,
    window: HWND,
    _: i32,
    _: i32,
    _: u32,
    tick: u32,
) {
    let pid = WATCH_PID.load(Acquire);
    if pid != 0
        && tick.wrapping_sub(WATCH_FROM.load(Relaxed)) < i32::MAX as u32
        && owner(window) == Some(pid)
    {
        ACTIVATED.store(true, Relaxed);
    }
}

const MONITOR: &str = "Windows input monitoring is unavailable. No action was sent.";

pub(super) fn input_state() -> Result<Value, String> {
    if BLIND.load(Relaxed) {
        return Err(MONITOR.into());
    }
    let mut state = idle();
    state["front_pid"] = json!(front().0);
    Ok(state)
}

pub(super) fn act(p: &Value) -> Result<Value, String> {
    let _one = ACTION.try_lock().map_err(|_| ONE)?;
    if BLIND.load(Relaxed) {
        return Err(MONITOR.into());
    }
    if p["kind"] == "end" {
        let (pid, before, epoch, _) =
            (ARMED.lock().unwrap().take()).ok_or("No action was begun.")?;
        // Held back by `stirred`, nothing was sent: no foreground change is the action's.
        let sent = p["withheld"] != true;
        WATCH_PID.store(if sent { pid } else { 0 }, Relaxed);
        let foreground = sent.then(|| settle(pid, before, epoch, true)).flatten();
        return Ok(json!({"effect": "unverifiable", "hint": null, "foreground": foreground}));
    }
    // A begun action holds the watch until its end, as ACTION holds it for the rest.
    if (ARMED.lock().unwrap().as_ref()).is_some_and(|a| a.3.elapsed() < HELD) {
        return Err(ONE.into());
    }
    let pid = p["pid"].as_u64().and_then(|pid| u32::try_from(pid).ok());
    let window = p["window_id"].as_u64().unwrap_or_default() as HWND;
    let Some(pid) = pid.filter(|&pid| owner(window) == Some(pid)) else {
        return Err("The Windows target changed. Read its window again.".into());
    };
    if unsafe { IsIconic(window) } != 0 {
        return Err(
            "The window is minimized. Ask the user to restore it, then read it again.".into(),
        );
    }
    let window = controls::resolve_modal(window, pid, p, owner)?;
    let app = Target { pid, window };
    let before = front();
    if before.0.is_none() {
        return Err("The Windows input desktop could not be verified. No action was sent.".into());
    }
    let epoch = INPUT_EPOCH.load(Acquire);
    let send = || match p["kind"].as_str() {
        Some("click" | "scroll") => pointer(&app, p),
        Some("type") => insert(&app, p),
        Some("key") => key(&app, p),
        Some("menu" | "shortcut") => menus::menu(&app, p),
        _ => Err("That Windows action has no background route."),
    };
    if before.0 == Some(pid) && app.busy() {
        return Ok(json!({"effect": "busy"}));
    }
    ACTIVATED.store(false, Relaxed);
    WATCH_FROM.store(unsafe { GetTickCount() }, Relaxed);
    WATCH_PID.store(pid, Release);
    // The driver's UI Automation click or typing runs between this and "end", in the same watch.
    if p["kind"] == "begin" {
        *ARMED.lock().unwrap() = Some((pid, before, epoch, Instant::now()));
        return Ok(json!({"effect": "armed"}));
    }
    let result = send();
    let foreground = settle(pid, before, epoch, result.is_ok() || result == Err(UNKNOWN));
    let (effect, hint) = match result {
        Ok(()) => ("unverifiable", None),
        Err(BUSY) => ("busy", None),
        Err(UNKNOWN) => ("partial", Some(UNKNOWN)),
        Err(UNAVAILABLE) => ("unrouted", Some(UNAVAILABLE)),
        Err(why) => ("refused", Some(why)),
    };
    Ok(json!({"effect": effect, "hint": hint, "foreground": foreground}))
}

/// Whether a begun action's UI Automation click or typing waits, checked right before the driver
/// gets it [D40]: the front changed since its begin, or the user gave input with the target in
/// front. Input to another app in front is no use of the target.
pub(super) fn stirred() -> bool {
    let Some((pid, before, epoch, _)) = *ARMED.lock().unwrap() else {
        return false;
    };
    let now = front();
    BLIND.load(Relaxed)
        || now != before
        || (now.0 == Some(pid) && INPUT_EPOCH.load(Acquire) != epoch)
}

/// Ends an action's foreground watch: why it's refused if the target took the front, else None.
fn settle(pid: u32, before: Front, epoch: u64, sent: bool) -> Option<&'static str> {
    // Posted messages may activate a new window after the target dequeues them.
    if sent {
        thread::sleep(Duration::from_millis(120));
    }
    WATCH_PID.store(0, Relaxed);

    let now = front();
    let changed = before.0 != Some(pid) && (now.0 == Some(pid) || ACTIVATED.load(Relaxed));
    if changed {
        // A person who selected a new window keeps it, including when it's the action's target.
        Some(
            if BLIND.load(Relaxed) || INPUT_EPOCH.load(Acquire) != epoch {
                "The target reached the foreground while the user was giving input. Read again."
            } else if now == before
                || (now.0 == Some(pid)
                    && before.0.is_some_and(|pid| {
                        restore(pid, before.1 as HWND, || {
                            !BLIND.load(Relaxed)
                                && INPUT_EPOCH.load(Acquire) == epoch
                                && front() == now
                        })
                    }))
            {
                "The target reached the foreground and the previous window is back. Read again."
            } else {
                "The target reached the foreground. The previous window could not be restored. Read again."
            },
        )
    } else {
        None
    }
}

const BUSY: &str = "The user is giving input to the target.";
const UNKNOWN: &str = "The action may have partly reached the window. Read again.";
const UNAVAILABLE: &str = "This control has no supported background route. Ask the user.";
const MOVED: &str = "The target is outside the window's client area. Read again.";
type Action = Result<(), &'static str>;

struct Target {
    pid: u32,
    window: HWND,
}

impl Target {
    fn busy(&self) -> bool {
        front().0 == Some(self.pid) && idle()["any"].as_f64().is_none_or(|s| s < 2.0)
    }

    fn check(&self, child: HWND) -> Action {
        if owner(child) != Some(self.pid)
            || (child != self.window && unsafe { IsChild(self.window, child) } == 0)
            || unsafe { IsWindowEnabled(child) } == 0
            || unsafe { IsWindowEnabled(self.window) } == 0
            || unsafe { IsWindowVisible(child) } == 0
        {
            return Err(UNAVAILABLE);
        }
        if BLIND.load(Relaxed) {
            return Err(MONITOR);
        }
        if self.busy() { Err(BUSY) } else { Ok(()) }
    }

    fn post(&self, child: HWND, message: u32, wparam: usize, lparam: isize) -> Action {
        self.check(child)?;
        post(child, message, wparam, lparam)
    }
}

fn post(child: HWND, message: u32, wparam: usize, lparam: isize) -> Action {
    if unsafe { PostMessageW(child, message, wparam, lparam) } == 0 {
        Err(
            "Windows refused the background message. Ask the user if the app runs as administrator.",
        )
    } else {
        Ok(())
    }
}

fn point(p: &Value) -> Result<POINT, &'static str> {
    let coord = |i| {
        p[i].as_f64()
            .filter(|v| v.is_finite() && v.abs() < f64::from(i32::MAX))
    };
    let (Some(x), Some(y)) = (coord(0usize), coord(1usize)) else {
        return Err(MOVED);
    };
    Ok(POINT {
        x: x.round() as i32,
        y: y.round() as i32,
    })
}

fn at(window: HWND, screen: POINT) -> Result<HWND, &'static str> {
    let mut child = window;
    loop {
        let local = client(child, screen)?;
        let next = unsafe {
            ChildWindowFromPointEx(
                child,
                local,
                CWP_SKIPINVISIBLE | CWP_SKIPDISABLED | CWP_SKIPTRANSPARENT,
            )
        };
        if next == child || next.is_null() {
            return Ok(child);
        }
        child = next;
    }
}

fn client(window: HWND, mut point: POINT) -> Result<POINT, &'static str> {
    let mut bounds = RECT::default();
    unsafe { MapWindowPoints(ptr::null_mut(), window, &mut point, 1) };
    if unsafe { GetClientRect(window, &mut bounds) } == 0
        || point.x < 0
        || point.y < 0
        || point.x >= bounds.right
        || point.y >= bounds.bottom
    {
        return Err(MOVED);
    }
    Ok(point)
}

fn pointer(app: &Target, p: &Value) -> Action {
    let start = if p["capture_bounds"].is_array() {
        capture_point(app.window, p)?
    } else {
        point(&p["point"])?
    };
    let child = at(app.window, start)?;
    let kind = p["kind"].as_str().unwrap_or_default();
    if kind == "click" {
        return click(app, child, p);
    }
    if kind == "scroll" {
        let dir = p["direction"].as_str().unwrap_or_default();
        if !controls::is_scrollable(child, dir) {
            return Err(UNAVAILABLE);
        }
        let (message, page) = match dir {
            "up" => (WM_VSCROLL, SB_PAGEUP),
            "down" => (WM_VSCROLL, SB_PAGEDOWN),
            "left" => (WM_HSCROLL, SB_PAGELEFT),
            "right" => (WM_HSCROLL, SB_PAGERIGHT),
            _ => return Err(UNAVAILABLE),
        };
        for i in 0..p["amount"].as_u64().unwrap_or(1).clamp(1, 10) {
            app.post(child, message, page as usize, 0)
                .map_err(|e| if i == 0 { e } else { UNKNOWN })?;
        }
        return Ok(());
    }
    Err(UNAVAILABLE)
}

fn click(app: &Target, child: HWND, target: &Value) -> Action {
    if child != app.window {
        let name = class(child);
        if controls::is_button(&name) {
            app.check(child)?;
            buttons::check(child, target)?;
            let parent = unsafe { GetParent(child) };
            let id = unsafe { GetDlgCtrlID(child) } as u16;
            app.check(child)?;
            // BN_CLICKED is zero in the high word. Notify the native parent without asking the button
            // to simulate a press, which would focus it.
            return app.post(parent, WM_COMMAND, usize::from(id), child as isize);
        }
        if controls::is_listbox(&name) {
            return controls::listbox_click(app, child, target);
        }
    }
    msaa::click(app, target)
}

fn capture_point(window: HWND, p: &Value) -> Result<POINT, &'static str> {
    let mut original = RECT::default();
    if unsafe { GetWindowRect(window, &mut original) } == 0 {
        return Err(MOVED);
    }
    let mut visible = RECT::default();
    let has_dwm = unsafe {
        DwmGetWindowAttribute(
            window,
            DWMWA_EXTENDED_FRAME_BOUNDS as u32,
            (&mut visible as *mut RECT).cast(),
            mem::size_of::<RECT>() as u32,
        )
    } >= 0;
    let frame = if has_dwm { visible } else { original };
    let bounds = [
        frame.left,
        frame.top,
        frame.right - frame.left,
        frame.bottom - frame.top,
    ];
    if bounds
        .into_iter()
        .enumerate()
        .any(|(i, v)| p["capture_bounds"][i].as_f64() != Some(f64::from(v)))
    {
        return Err("The window moved or changed size. Take another screenshot.");
    }
    // The pinned driver crops one pixel inside the DWM frame when that crop fits.
    if has_dwm {
        visible.left += 1;
        visible.top += 1;
        visible.right -= 1;
        visible.bottom -= 1;
    }
    let crop = if has_dwm
        && visible.left >= original.left
        && visible.top >= original.top
        && visible.right <= original.right
        && visible.bottom <= original.bottom
        && visible.right > visible.left
        && visible.bottom > visible.top
    {
        visible
    } else {
        original
    };
    let fraction = |i: usize| {
        p["point"][i]
            .as_f64()
            .filter(|v| (0.0..1.0).contains(v))
            .ok_or(MOVED)
    };
    Ok(POINT {
        x: crop.left + (fraction(0)? * f64::from(crop.right - crop.left)).floor() as i32,
        y: crop.top + (fraction(1)? * f64::from(crop.bottom - crop.top)).floor() as i32,
    })
}

// Win32 Edit, ComboBox, single-edit containers (NumericUpDown), else MSAA `put_accValue`.
fn insert(app: &Target, p: &Value) -> Action {
    let coords = p["frame"].as_array().ok_or(UNAVAILABLE)?;
    let [x, y, w, h] = coords.as_slice() else {
        return Err(UNAVAILABLE);
    };
    let frame = [
        x.as_f64().ok_or(UNAVAILABLE)?,
        y.as_f64().ok_or(UNAVAILABLE)?,
        w.as_f64().ok_or(UNAVAILABLE)?,
        h.as_f64().ok_or(UNAVAILABLE)?,
    ];
    let text = p["text"]
        .as_str()
        .filter(|s| !s.contains('\0'))
        .ok_or(UNAVAILABLE)?;
    let hit = at(
        app.window,
        point(&json!([
            frame[0] + frame[2] / 2.0,
            frame[1] + frame[3] / 2.0
        ]))?,
    )?;
    let name = class(hit);
    let role = p["role"].as_str().unwrap_or_default();
    if controls::is_edit(&name) {
        return controls::insert_edit_for(app, hit, frame, role, text);
    }
    if controls::is_combo(&name) {
        return controls::combo_type(app, hit, text);
    }
    if hit != app.window
        && let Some(edit) = controls::only_edit_child(hit, frame, role)
    {
        return controls::insert_edit(app, edit, None, text);
    }
    msaa::type_text(app, p, text)
}

fn class(window: HWND) -> String {
    let mut name = [0; 256];
    let len = unsafe { GetClassNameW(window, name.as_mut_ptr(), name.len() as i32) } as usize;
    String::from_utf16_lossy(&name[..len])
}

fn message(window: HWND, msg: u32, wparam: usize, lparam: isize) -> Option<usize> {
    let mut result = 0;
    let sent = unsafe {
        SendMessageTimeoutW(
            window,
            msg,
            wparam,
            lparam,
            SMTO_ABORTIFHUNG | SMTO_BLOCK | SMTO_ERRORONEXIT,
            500,
            &mut result,
        )
    };
    (sent != 0).then_some(result)
}

fn key(app: &Target, p: &Value) -> Action {
    let vk = p["vk"]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .ok_or(UNAVAILABLE)?;
    if [VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN]
        .into_iter()
        .any(|modifier| unsafe { GetAsyncKeyState(i32::from(modifier)) } < 0)
    {
        return Err("A modifier key is held. Try again once it is released.");
    }
    let mut info = GUITHREADINFO {
        cbSize: mem::size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    let tid = unsafe { GetWindowThreadProcessId(app.window, ptr::null_mut()) };
    if tid == 0 || unsafe { GetGUIThreadInfo(tid, &mut info) } == 0 {
        return Err(UNAVAILABLE);
    }
    let to = if info.hwndFocus.is_null() {
        app.window
    } else {
        info.hwndFocus
    };
    let scan = unsafe { MapVirtualKeyW(vk, MAPVK_VK_TO_VSC_EX) };
    let flags = 1 | ((scan & 0xff) << 16) | (u32::from(scan & 0xff00 != 0) << 24);
    app.post(to, WM_KEYDOWN, vk as usize, flags as isize)?;
    post(to, WM_KEYUP, vk as usize, (flags | 0xc000_0000) as isize).map_err(|_| UNKNOWN)
}
