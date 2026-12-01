//! The helper on Windows: the driver in a job that ends with this process, only a daemon of this
//! user run from this data folder's own builds, and the few calls the helper answers itself
//! (`brigadier/…`, as ax.rs does on macOS): the window in front, giving it back, what sits at a
//! point of the screen, and how long since the user's own input. The daemon decides when; these
//! only do.

use brigadier_frames::wire::{self, Stream};
use serde_json::{Value, json};
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use std::{env, io, mem, ptr, thread};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::Security::{
    GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JobObjectExtendedLimitInformation, SetInformationJobObject,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::SystemInformation::{GetTickCount, GetTickCount64};
use windows_sys::Win32::System::Threading::{
    AttachThreadInput, CREATE_NO_WINDOW, CREATE_SUSPENDED, GetCurrentProcess, GetCurrentThreadId,
    OpenProcessToken,
};
use windows_sys::Win32::UI::HiDpi::{
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetLastInputInfo, INPUT, INPUT_KEYBOARD, KEYEVENTF_KEYUP, LASTINPUTINFO, SendInput, VK_CONTROL,
    VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_MENU, VK_NONAME, VK_RCONTROL, VK_RMENU,
    VK_RSHIFT, VK_RWIN, VK_SHIFT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetForegroundWindow, GetMessageW, GetWindowThreadProcessId, HC_ACTION,
    IsIconic, IsWindow, KBDLLHOOKSTRUCT, LLKHF_INJECTED, LLKHF_LOWER_IL_INJECTED, LLMHF_INJECTED,
    LLMHF_LOWER_IL_INJECTED, MSG, MSLLHOOKSTRUCT, SetForegroundWindow, SetWindowsHookExW,
    WH_KEYBOARD_LL, WH_MOUSE_LL, WM_LBUTTONDOWN,
};

/// This process runs as administrator: an agent would then drive every app as one.
pub fn elevated() -> bool {
    let mut token: HANDLE = ptr::null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return false;
    }
    let mut e = TOKEN_ELEVATION { TokenIsElevated: 0 };
    let mut len = 0;
    let size = mem::size_of::<TOKEN_ELEVATION>() as u32;
    let at = (&mut e as *mut TOKEN_ELEVATION).cast();
    let ok = unsafe { GetTokenInformation(token, TokenElevation, at, size, &mut len) };
    unsafe { CloseHandle(token) };
    ok != 0 && e.TokenIsElevated != 0
}

/// Coordinates in physical pixels, as the driver gives frames, on every monitor.
pub fn per_monitor() {
    unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
}

/// The daemon at the pipe's other end runs as this user, from this data folder's own builds
/// (`<data>\bin`), so another folder's daemon, or a stranger's, can't drive this helper.
pub fn ours(stream: &Stream, data: &str) -> Result<(), String> {
    if !wire::same_user(stream).map_err(|e| e.to_string())? {
        return Err("the daemon runs as another user".into());
    }
    let pid = wire::peer_pid(stream).map_err(|e| e.to_string())?;
    let real = |p: &Path| brigadier_frames::canonical(p).ok();
    let exe = brigadier_frames::procs::exe(pid).and_then(|e| real(&e));
    let bin = real(&Path::new(data).join("bin"));
    match (exe, bin) {
        (Some(exe), Some(bin)) if exe.starts_with(&bin) => Ok(()),
        _ => Err("the daemon isn't this data folder's".into()),
    }
}

/// The job the driver runs in: it ends when this process does, however that is (Task Manager
/// too). What the driver starts, an app an agent opened, leaves it at once and stays.
static JOB: OnceLock<Option<usize>> = OnceLock::new();

fn job() -> Option<HANDLE> {
    let made = JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(ptr::null(), ptr::null());
        if job.is_null() {
            return None;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = mem::zeroed();
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
        let size = mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32;
        let at = (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast();
        if SetInformationJobObject(job, JobObjectExtendedLimitInformation, at, size) == 0 {
            CloseHandle(job);
            return None;
        }
        Some(job as usize)
    });
    made.map(|h| h as HANDLE)
}

/// The driver starts suspended with no console window, and with none of Cua's own variables
/// from this environment: those widen what it may do (scripts, unrestricted mode, approvals,
/// policy files, an HTTP port). The two it reads to refuse scripts and unrestricted mode are set.
pub fn contain(command: &mut Command) {
    command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
    for (key, _) in env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("CUA_")
        {
            command.env_remove(key);
        }
    }
    command
        .env("CUA_DRIVER_DISABLE_RUN_SCRIPT", "1")
        .env("CUA_DRIVER_DISABLE_UNRESTRICTED", "1");
}

/// Puts the driver `contain` started into the job, then lets it run; ended if it can't be held.
pub fn run(child: &mut Child) -> io::Result<()> {
    let held = job().is_some_and(|job| unsafe {
        AssignProcessToJobObject(job, child.as_raw_handle() as HANDLE) != 0
    });
    let done = match held {
        true => brigadier_frames::win::resume(child.id()),
        false => Err(io::Error::other("couldn't hold the driver in a job")),
    };
    if done.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    done
}

/// One `brigadier/…` call: its result, or why not.
pub fn handle(method: &str, p: &Value) -> Result<Value, String> {
    match method {
        "brigadier/front" => {
            let (pid, window) = front();
            Ok(json!({"pid": pid, "window": window}))
        }
        "brigadier/restore" => {
            let pid = p["pid"].as_u64().unwrap_or(0) as u32;
            let window = p["window"].as_u64().unwrap_or(0) as usize as HWND;
            let restored = restore(pid, window);
            Ok(json!({"restored": restored, "front": front().0}))
        }
        "brigadier/hit" => {
            let (x, y) = (
                p["x"].as_f64().unwrap_or(0.0),
                p["y"].as_f64().unwrap_or(0.0),
            );
            Ok(json!({"chain": uia::hit(x.round() as i32, y.round() as i32)}))
        }
        "brigadier/idle" => Ok(idle()),
        _ => Err(format!("{method} isn't a call of this helper.")),
    }
}

/// The process whose window is in front now, and that window.
fn front() -> (Option<u32>, usize) {
    let window = unsafe { GetForegroundWindow() };
    if window.is_null() {
        return (None, 0);
    }
    (owner(window), window as usize)
}

fn owner(window: HWND) -> Option<u32> {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(window, &mut pid) };
    (pid != 0).then_some(pid)
}

/// Gives `pid`'s window back the front, as it was before an action took it. Windows grants the
/// front only to the process with the last input, or to one sharing input with the window in
/// front: first a plain request, then one attached to the front window's thread, then one after a
/// key with no name (Cua's own way), which no app acts on. A minimized window stays minimized.
fn restore(pid: u32, window: HWND) -> bool {
    if window.is_null()
        || unsafe { IsWindow(window) } == 0
        || owner(window) != Some(pid)
        || unsafe { IsIconic(window) } != 0
    {
        return false;
    }
    let there = || {
        let until = Instant::now() + Duration::from_millis(150);
        loop {
            if unsafe { GetForegroundWindow() } == window {
                return true;
            }
            if Instant::now() > until {
                return false;
            }
            thread::sleep(Duration::from_millis(10));
        }
    };
    if unsafe { SetForegroundWindow(window) } != 0 && there() {
        return true;
    }
    let now = unsafe { GetForegroundWindow() };
    let theirs = unsafe { GetWindowThreadProcessId(now, ptr::null_mut()) };
    let me = unsafe { GetCurrentThreadId() };
    if theirs != 0 && theirs != me && unsafe { AttachThreadInput(me, theirs, 1) } != 0 {
        unsafe { SetForegroundWindow(window) };
        unsafe { AttachThreadInput(me, theirs, 0) };
        if there() {
            return true;
        }
    }
    let key = |flags| {
        let mut i: INPUT = unsafe { mem::zeroed() };
        i.r#type = INPUT_KEYBOARD;
        i.Anonymous.ki.wVk = VK_NONAME;
        i.Anonymous.ki.dwFlags = flags;
        i
    };
    let tap = [key(0), key(KEYEVENTF_KEYUP)];
    unsafe { SendInput(2, tap.as_ptr(), mem::size_of::<INPUT>() as i32) };
    unsafe { SetForegroundWindow(window) };
    there()
}

/// When the user's own input was last seen, by kind, in `GetTickCount64` milliseconds; 0 never.
/// Input any program injects is flagged so by Windows and not counted: the driver injects a key on
/// some activations, which would read as the user.
static ANY: AtomicU64 = AtomicU64::new(0);
static CLICK: AtomicU64 = AtomicU64::new(0);
static MODIFIER: AtomicU64 = AtomicU64::new(0);

/// Watches the user's keyboard and mouse for the rest of this process, from before the driver
/// starts. Until the first event, any input counts from Windows' own last-input time.
pub fn watch_input() {
    let mut last = LASTINPUTINFO {
        cbSize: mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    if unsafe { GetLastInputInfo(&mut last) } != 0 {
        let ago = unsafe { GetTickCount() }.wrapping_sub(last.dwTime);
        ANY.store(
            unsafe { GetTickCount64() }
                .saturating_sub(ago.into())
                .max(1),
            Ordering::Relaxed,
        );
    }
    thread::spawn(|| unsafe {
        let me = GetModuleHandleW(ptr::null());
        SetWindowsHookExW(WH_KEYBOARD_LL, Some(keys), me, 0);
        SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), me, 0);
        // Low-level hooks run on this thread's messages.
        let mut msg: MSG = mem::zeroed();
        while GetMessageW(&mut msg, ptr::null_mut(), 0, 0) > 0 {}
    });
}

unsafe extern "system" fn keys(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let k = unsafe { &*(l as *const KBDLLHOOKSTRUCT) };
        if k.flags & (LLKHF_INJECTED | LLKHF_LOWER_IL_INJECTED) == 0 {
            let now = unsafe { GetTickCount64() };
            ANY.store(now, Ordering::Relaxed);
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
        let m = unsafe { &*(l as *const MSLLHOOKSTRUCT) };
        if m.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED) == 0 {
            let now = unsafe { GetTickCount64() };
            ANY.store(now, Ordering::Relaxed);
            if w == WM_LBUTTONDOWN as WPARAM {
                CLICK.store(now, Ordering::Relaxed);
            }
        }
    }
    unsafe { CallNextHookEx(ptr::null_mut(), code, w, l) }
}

/// Seconds since the user's own input: any (moved, clicked or typed), a left click, a modifier
/// pressed or let go. Never seen reads as a very long time.
fn idle() -> Value {
    let now = unsafe { GetTickCount64() };
    let secs = |at: &AtomicU64| match at.load(Ordering::Relaxed) {
        0 => f64::MAX,
        at => now.saturating_sub(at) as f64 / 1000.0,
    };
    json!({"any": secs(&ANY), "click": secs(&CLICK), "modifier": secs(&MODIFIER)})
}

/// UI Automation, for what sits at a point.
mod uia {
    use serde_json::{Value, json};
    use windows::Win32::Foundation::POINT;
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomation2, IUIAutomationElement, IUIAutomationElement9,
    };
    use windows::core::Interface;

    /// UIA's control type names, as the driver writes them in its rows, from
    /// `UIA_ButtonControlTypeId` (50000) on.
    const ROLES: [&str; 41] = [
        "Button",
        "Calendar",
        "CheckBox",
        "ComboBox",
        "Edit",
        "Hyperlink",
        "Image",
        "ListItem",
        "List",
        "Menu",
        "MenuBar",
        "MenuItem",
        "ProgressBar",
        "RadioButton",
        "ScrollBar",
        "Slider",
        "Spinner",
        "StatusBar",
        "Tab",
        "TabItem",
        "Text",
        "ToolBar",
        "ToolTip",
        "Tree",
        "TreeItem",
        "Custom",
        "Group",
        "Thumb",
        "DataGrid",
        "DataItem",
        "Document",
        "SplitButton",
        "Window",
        "Pane",
        "Header",
        "HeaderItem",
        "Table",
        "TitleBar",
        "Separator",
        "SemanticZoom",
        "AppBar",
    ];

    /// The element at screen point `x, y`, whichever app's, and its ancestors up to its top-level
    /// window: a press that does nothing may be under another element, a dialog over it.
    pub fn hit(x: i32, y: i32) -> Vec<Value> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let Ok(ua) =
                CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
            else {
                return vec![];
            };
            // A hung app answers nothing: never wait on it for long.
            if let Ok(two) = ua.cast::<IUIAutomation2>() {
                let _ = two.SetConnectionTimeout(1000);
                let _ = two.SetTransactionTimeout(1000);
            }
            let (Ok(root), Ok(walker), Ok(mut at)) = (
                ua.GetRootElement(),
                ua.ControlViewWalker(),
                ua.ElementFromPoint(POINT { x, y }),
            ) else {
                return vec![];
            };
            let mut chain = vec![];
            while chain.len() < 30 {
                chain.push(row(&at));
                match walker.GetParentElement(&at) {
                    Ok(up)
                        if !ua
                            .CompareElements(&up, &root)
                            .is_ok_and(|same| same.as_bool()) =>
                    {
                        at = up
                    }
                    _ => break,
                }
            }
            chain
        }
    }

    unsafe fn row(e: &IUIAutomationElement) -> Value {
        unsafe {
            let role = (e.CurrentControlType().ok())
                .and_then(|t| ROLES.get((t.0 - 50000) as usize))
                .copied()
                .unwrap_or("Custom");
            let class = e
                .CurrentClassName()
                .map(|c| c.to_string())
                .unwrap_or_default();
            let dialog = class == "#32770"
                || (e.cast::<IUIAutomationElement9>().ok())
                    .and_then(|e| e.CurrentIsDialog().ok())
                    .is_some_and(|d| d.as_bool());
            let name = e.CurrentName().map(|n| n.to_string()).unwrap_or_default();
            let frame = e
                .CurrentBoundingRectangle()
                .ok()
                .map(|r| [r.left, r.top, r.right - r.left, r.bottom - r.top].map(f64::from));
            let pid = e.CurrentProcessId().ok();
            json!({"role": role, "subrole": if dialog { "Dialog" } else { "" }, "name": name, "frame": frame, "pid": pid})
        }
    }
}
