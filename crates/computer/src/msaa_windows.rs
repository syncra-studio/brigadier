//! Bounded MSAA (`IAccessible`) background path for Windows controls that have no native Win32
//! child HWND (Chromium/Electron, WPF, Qt): walks from `AccessibleObjectFromWindow` via
//! `accHitTest` so covered background windows stay reachable without activating them.

use super::controls::PROTECTED;
use super::{Action, Target, UNAVAILABLE, UNKNOWN, at, point};
use serde_json::{Value, json};
use std::ffi::c_void;
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::HWND as WinHwnd;
use windows::Win32::System::Com::{
    COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize, IDispatch,
};
use windows::Win32::System::Variant::{VARIANT, VT_DISPATCH, VT_I4};
use windows::Win32::UI::Accessibility::{
    AccessibleObjectFromWindow, IAccessible, SELFLAG_TAKESELECTION,
};
use windows::core::{BSTR, Interface};
use windows_sys::Win32::Foundation::HWND;

const OBJID_CLIENT: u32 = 0xFFFF_FFFC;
const CHILDID_SELF: i32 = 0;
const STATE_UNAVAILABLE: i32 = 0x0000_0001;
const STATE_READONLY: i32 = 0x0000_0040;
const STATE_PROTECTED: i32 = 0x2000_0000;
const TIMEOUT: Duration = Duration::from_secs(2);
const SETTLE_WAIT: Duration = Duration::from_millis(150);

struct Spec {
    pid: u32,
    top: usize,
    hit: usize,
    x: i32,
    y: i32,
    frame: [f64; 4],
    label: Option<String>,
    role: String,
    chromium: bool,
}

/// Shared gate between caller and worker: prevents a timed-out worker from mutating after fallback,
/// and reports `UNKNOWN` (never retrying) if a timeout happens once mutation began.
#[derive(Default)]
struct Gate {
    cancelled: bool,
    started: bool,
}

impl Spec {
    fn check(&self) -> Action {
        Target {
            pid: self.pid,
            window: self.top as HWND,
        }
        .check(self.hit as HWND)
    }
}

fn spec(app: &Target, p: &Value) -> Result<Spec, &'static str> {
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
    let center = point(&json!([
        frame[0] + frame[2] / 2.0,
        frame[1] + frame[3] / 2.0
    ]))?;
    let hit = at(app.window, center).unwrap_or(app.window);
    app.check(hit)?;
    Ok(Spec {
        pid: app.pid,
        top: app.window as usize,
        hit: hit as usize,
        x: center.x,
        y: center.y,
        frame,
        label: p["label"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(String::from),
        role: p["role"].as_str().unwrap_or_default().to_string(),
        chromium: p["chromium"] == true,
    })
}

pub(super) fn click(app: &Target, p: &Value) -> Action {
    let s = spec(app, p)?;
    // Chromium native <select> default action opens a popup that activates the browser window.
    if s.chromium && s.role == "ComboBox" {
        return Err(UNAVAILABLE);
    }
    bounded(move |gate| unsafe { run_click(&s, &gate) })
}

pub(super) fn type_text(app: &Target, p: &Value, text: &str) -> Action {
    let s = spec(app, p)?;
    if !matches!(s.role.as_str(), "Edit" | "Document") || text.contains('\0') {
        return Err(UNAVAILABLE);
    }
    let text = text.to_string();
    bounded(move |gate| unsafe { run_type(&s, &text, &gate) })
}

fn bounded(job: impl FnOnce(Arc<Mutex<Gate>>) -> Action + Send + 'static) -> Action {
    let gate = Arc::new(Mutex::new(Gate::default()));
    let worker_gate = gate.clone();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(job(worker_gate));
    });
    match rx.recv_timeout(TIMEOUT) {
        Ok(res) => res,
        Err(_) => {
            let mut g = gate.lock().unwrap_or_else(|e| e.into_inner());
            g.cancelled = true;
            if g.started {
                Err(UNKNOWN)
            } else {
                Err(UNAVAILABLE)
            }
        }
    }
}

/// Atomically re-checks user activity and cancellation right before committing an MSAA mutation.
fn begin_commit(s: &Spec, gate: &Mutex<Gate>) -> Action {
    let mut g = gate.lock().unwrap_or_else(|e| e.into_inner());
    if g.cancelled {
        return Err(UNAVAILABLE);
    }
    s.check()?;
    g.started = true;
    Ok(())
}

unsafe fn with_com<T>(f: impl FnOnce() -> Result<T, &'static str>) -> Result<T, &'static str> {
    let ok = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok() };
    let out = f();
    if ok {
        unsafe { CoUninitialize() };
    }
    out
}

unsafe fn resolve(s: &Spec) -> Result<(IAccessible, VARIANT), &'static str> {
    let mut raw: *mut c_void = std::ptr::null_mut();
    let hr = unsafe {
        AccessibleObjectFromWindow(
            WinHwnd(s.hit as HWND),
            OBJID_CLIENT,
            &IAccessible::IID,
            &mut raw,
        )
    };
    if hr.is_err() || raw.is_null() {
        return Err(UNAVAILABLE);
    }
    let mut acc: IAccessible = unsafe { IAccessible::from_raw(raw) };
    let mut child = VARIANT::from(CHILDID_SELF);
    for _ in 0..32 {
        let Ok(hit) = (unsafe { acc.accHitTest(s.x, s.y) }) else {
            break;
        };
        let vt = hit.vt();
        if vt == VT_I4 {
            let id = i32::try_from(&hit).unwrap_or(CHILDID_SELF);
            if id != CHILDID_SELF {
                child = VARIANT::from(id);
            }
            break;
        }
        if vt == VT_DISPATCH {
            let Ok(disp) = IDispatch::try_from(&hit) else {
                break;
            };
            let Ok(next) = disp.cast::<IAccessible>() else {
                break;
            };
            if next.as_raw() == acc.as_raw() {
                break;
            }
            acc = next;
            continue;
        }
        break;
    }
    unsafe { verify(&acc, &child, s) }?;
    Ok((acc, child))
}

unsafe fn verify(acc: &IAccessible, child: &VARIANT, s: &Spec) -> Action {
    let state = unsafe { acc.get_accState(child) }
        .ok()
        .and_then(|v| i32::try_from(&v).ok())
        .unwrap_or(0);
    if state & STATE_PROTECTED != 0 {
        return Err(PROTECTED);
    }
    if state & STATE_UNAVAILABLE != 0 {
        return Err("The target changed or is disabled. Read the window again.");
    }
    let (mut px, mut py, mut pw, mut ph) = (0i32, 0i32, 0i32, 0i32);
    if unsafe { acc.accLocation(&mut px, &mut py, &mut pw, &mut ph, child) }.is_err()
        || pw <= 0
        || ph <= 0
    {
        return Err(UNAVAILABLE);
    }
    let actual = [f64::from(px), f64::from(py), f64::from(pw), f64::from(ph)];
    if actual
        .into_iter()
        .zip(s.frame)
        .any(|(a, b)| (a - b).abs() > 4.0)
    {
        return Err(UNAVAILABLE);
    }
    if let Some(want) = &s.label {
        let name = unsafe { acc.get_accName(child) }
            .ok()
            .map(|b| b.to_string())
            .unwrap_or_default();
        if !name.is_empty() && name != *want {
            return Err(UNAVAILABLE);
        }
    }
    Ok(())
}

unsafe fn run_click(s: &Spec, gate: &Mutex<Gate>) -> Action {
    unsafe {
        with_com(|| {
            let (acc, child) = resolve(s)?;
            begin_commit(s, gate)?;
            if !s.chromium
                && matches!(
                    s.role.as_str(),
                    "ListItem" | "TabItem" | "TreeItem" | "RadioButton"
                )
                && acc.accSelect(SELFLAG_TAKESELECTION as i32, &child).is_ok()
            {
                return Ok(());
            }
            acc.accDoDefaultAction(&child).map_err(|_| UNAVAILABLE)
        })
    }
}

unsafe fn run_type(s: &Spec, text: &str, gate: &Mutex<Gate>) -> Action {
    unsafe {
        with_com(|| {
            let (acc, child) = resolve(s)?;
            let state = acc
                .get_accState(&child)
                .ok()
                .and_then(|v| i32::try_from(&v).ok())
                .unwrap_or(0);
            if state & (STATE_PROTECTED | STATE_READONLY) != 0 {
                return Err(PROTECTED);
            }
            // Require a readable existing value so we never wipe text when a provider can't read back.
            let old = acc.get_accValue(&child).map_err(|_| UNAVAILABLE)?;
            let want = format!("{old}{text}");
            let bstr = BSTR::from(&want);
            begin_commit(s, gate)?;
            acc.put_accValue(&child, &bstr).map_err(|_| UNAVAILABLE)?;
            // Give asynchronous renderers a brief moment to publish before the daemon's diff read.
            // Never return UNAVAILABLE after put_accValue succeeded, or the caller would replay it.
            let until = Instant::now() + SETTLE_WAIT;
            while Instant::now() < until {
                if acc.get_accValue(&child).ok().is_some_and(|v| v == want) {
                    break;
                }
                thread::sleep(Duration::from_millis(25));
            }
            Ok(())
        })
    }
}
