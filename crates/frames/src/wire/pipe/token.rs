//! Who is on the other end of a pipe, by its token: its user, and whether it is elevated.

use super::{Stream, last, peer_pid};
use crate::win::Handle;
use std::io;
use std::sync::OnceLock;
use windows_sys::Win32::Foundation::{ERROR_ACCESS_DENIED, HANDLE};
use windows_sys::Win32::Security::{
    EqualSid, GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, RevertToSelf,
    TOKEN_MANDATORY_LABEL, TOKEN_QUERY, TOKEN_USER, TokenIntegrityLevel, TokenUser,
};
use windows_sys::Win32::System::Pipes::ImpersonateNamedPipeClient;
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentThread, OpenProcessToken, OpenThreadToken,
};

/// This user's SID, as the token gives it.
fn user_of(token: HANDLE) -> io::Result<Vec<u8>> {
    let mut size = 0;
    unsafe { GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut size) };
    let mut buf = vec![0u8; size as usize];
    if unsafe { GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), size, &mut size) }
        == 0
    {
        return Err(last());
    }
    Ok(buf)
}

pub(super) fn sid(buf: &[u8]) -> *mut core::ffi::c_void {
    unsafe { (*buf.as_ptr().cast::<TOKEN_USER>()).User.Sid }
}

pub(super) fn my_user() -> io::Result<&'static [u8]> {
    static CACHE: OnceLock<Vec<u8>> = OnceLock::new();
    if let Some(u) = CACHE.get() {
        return Ok(u);
    }
    let u = process_user(unsafe { GetCurrentProcess() })?;
    Ok(CACHE.get_or_init(|| u))
}

/// The user a process runs as, by its token.
fn process_user(process: HANDLE) -> io::Result<Vec<u8>> {
    let mut token = std::ptr::null_mut();
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
        return Err(last());
    }
    user_of(Handle(token).0)
}

/// The other end runs as this user: its process's token names our SID.
pub fn same_user(stream: &Stream) -> io::Result<bool> {
    use windows_sys::Win32::System::Threading::PROCESS_QUERY_LIMITED_INFORMATION;
    let pid = peer_pid(stream)? as u32;
    let process = crate::win::open(pid, PROCESS_QUERY_LIMITED_INFORMATION).ok_or_else(last)?;
    let (theirs, mine) = (process_user(process.0)?, my_user()?);
    Ok(unsafe { EqualSid(sid(&theirs), sid(mine)) } != 0)
}

/// At the server end, once the client's version bytes are read: the client runs as this user. An
/// elevated client's process token is closed to us, so then its own is read by impersonating it.
pub fn client_is_me(stream: &Stream) -> io::Result<bool> {
    let theirs = match same_user(stream) {
        Err(e) if e.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) => {
            user_of(impersonated(stream)?.0)?
        }
        same => return same,
    };
    Ok(unsafe { EqualSid(sid(&theirs), sid(my_user()?)) } != 0)
}

/// The client's token at identification level (the level its flags allow), as its pipe end hands
/// it over, this thread itself again before anything else runs.
fn impersonated(stream: &Stream) -> io::Result<Handle> {
    if unsafe { ImpersonateNamedPipeClient(stream.pipe.0) } == 0 {
        return Err(last());
    }
    let mut token = std::ptr::null_mut();
    // As self: an identification-level token can't open anything as the client.
    let opened = unsafe { OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, 1, &mut token) } != 0;
    let error = last();
    // Ends this connection's thread, so it never serves a request as the client.
    assert!(unsafe { RevertToSelf() } != 0, "still impersonating");
    opened.then(|| Handle(token)).ok_or(error)
}

/// At the server end: the client's token, as its pipe end hands it over, is at high integrity or
/// above, as an elevated shell's is, whose process a medium server can't read.
pub fn elevated(stream: &Stream) -> bool {
    // The label and the SID it points at; SECURITY_MANDATORY_HIGH_RID.
    let (mut buf, mut size, high) = ([0u64; 16], 0, 0x3000);
    let Ok(token) = impersonated(stream) else {
        return false;
    };
    let at = buf.as_mut_ptr().cast();
    if unsafe { GetTokenInformation(token.0, TokenIntegrityLevel, at, 128, &mut size) } == 0 {
        return false;
    }
    let sid = unsafe { (*buf.as_ptr().cast::<TOKEN_MANDATORY_LABEL>()).Label.Sid };
    let n = u32::from(unsafe { *GetSidSubAuthorityCount(sid) });
    n > 0 && unsafe { *GetSidSubAuthority(sid, n - 1) } >= high
}
