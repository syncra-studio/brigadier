//! The helper's start on Windows: its exe, checked by the caller, started directly with no window.
//! It ends with this daemon (its pipe breaks) and its driver with it (a job, helper's win.rs).

use super::fetch_windows::HELPER;
use super::start::{Starting, end_helpers};
use super::{HUB, lock, on, verbs};
use std::io;
use std::path::Path;
use std::process::Stdio;
use std::time::Instant;

/// Starts the helper in `app` for `data`; Windows has no grant to `ask` for. Every other helper goes
/// first, connected or not yet, so two starts leave one. Only while computer use is on, read here
/// under `_start`, right before the start.
pub(crate) fn open_helper(
    _start: &Starting,
    data: &Path,
    app: &Path,
    _ask: Option<&str>,
) -> io::Result<()> {
    if !on(data) {
        return Err(io::Error::other(verbs::OFF));
    }
    // An agent would drive every app as administrator; the helper refuses too.
    if elevated() {
        return Err(io::Error::other(
            "Computer use doesn't run while Brigadier runs as administrator. Open Brigadier normally, then try again.",
        ));
    }
    end_helpers(data);
    *lock(&HUB.launched) = Some(Instant::now());
    // Its failures go to this daemon's log.
    brigadier_frames::spawn::windowless(app.join(HELPER))
        .arg("--data")
        .arg(data)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .spawn()
        .map(drop)
        .map_err(|e| {
            io::Error::other(format!(
                "Windows couldn't start Brigadier Computer Use: {e}"
            ))
        })
}

/// Brigadier runs as administrator; a token that can't be read counts as so.
fn elevated() -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::Security::{
        GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    let mut token = std::ptr::null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return true;
    }
    let mut e = TOKEN_ELEVATION { TokenIsElevated: 0 };
    let (mut len, size) = (0, size_of::<TOKEN_ELEVATION>() as u32);
    let at = (&mut e as *mut TOKEN_ELEVATION).cast();
    let ok = unsafe { GetTokenInformation(token, TokenElevation, at, size, &mut len) };
    unsafe { CloseHandle(token) };
    ok == 0 || e.TokenIsElevated != 0
}
