//! Pipes for a child that is handed no handle, as one in an AppContainer: it opens them by name.

use super::{Owner, Stream, last, ms, my_user, peer_pid, sid};
use crate::win::{Handle, wide};
use std::io;
use std::mem::{size_of, zeroed};
use std::time::Duration;
use windows_sys::Win32::Foundation::{
    ERROR_IO_PENDING, ERROR_PIPE_CONNECTED, GetLastError, INVALID_HANDLE_VALUE, LocalFree,
    WAIT_OBJECT_0,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::{PSID, SECURITY_ATTRIBUTES};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, PIPE_ACCESS_DUPLEX,
};
use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS,
    PIPE_TYPE_BYTE, PIPE_WAIT,
};
use windows_sys::Win32::System::Threading::{CreateEventW, WaitForSingleObject};

/// The server's end of a pipe a child opens by `name` (`\\.\pipe\…`, random: the caller's), for
/// a child that is given no handle, as one in an AppContainer: then nothing this process makes
/// inheritable can reach anyone else. One instance, made first here, local clients only; this user
/// and the `package` SID let in. `written`: the child writes to it, which an AppContainer, at Low
/// integrity, may only with the pipe's label lowered to Low (reading needs no label).
pub fn pair_for(package: PSID, name: &str, written: bool) -> io::Result<Waiting> {
    let text_of = |id: PSID| {
        let mut text = std::ptr::null_mut();
        if unsafe { ConvertSidToStringSidW(id, &mut text) } == 0 {
            return Err(last());
        }
        let len = (0..).take_while(|&i| unsafe { *text.add(i) } != 0).count();
        let out = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(text, len) });
        unsafe { LocalFree(text.cast()) };
        Ok(out)
    };
    let (user, package) = (text_of(sid(my_user()?))?, text_of(package)?);
    let label = if written { "S:(ML;;NW;;;LW)" } else { "" };
    let sddl = wide(format!("D:P(A;;GA;;;{user})(A;;GRGW;;;{package}){label}"));
    let mut sd = std::ptr::null_mut();
    let made = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut sd,
            std::ptr::null_mut(),
        )
    };
    if made == 0 {
        return Err(last());
    }
    let owner = Owner(sd);
    let sa = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: owner.0,
        bInheritHandle: 0,
    };
    let h = unsafe {
        CreateNamedPipeW(
            wide(name).as_ptr(),
            PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            64 << 10,
            64 << 10,
            0,
            &sa,
        )
    };
    if h == INVALID_HANDLE_VALUE {
        return Err(last());
    }
    Ok(Waiting(Handle(h)))
}

/// `pair_for`'s pipe, until its child opens it.
pub struct Waiting(Handle);

impl Waiting {
    /// Waits up to `within` for process `pid` to open it. Any other process (the name is on the
    /// child's command line) is refused, and the pipe closed with it.
    pub fn connect(self, pid: u32, within: Duration) -> io::Result<Stream> {
        let pipe = self.0;
        let event =
            crate::win::handle(unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) })
                .ok_or_else(last)?;
        let mut ov: OVERLAPPED = unsafe { zeroed() };
        ov.hEvent = event.0;
        if unsafe { ConnectNamedPipe(pipe.0, &mut ov) } == 0 {
            match unsafe { GetLastError() } {
                ERROR_PIPE_CONNECTED => {}
                ERROR_IO_PENDING => {
                    let mut n = 0;
                    if unsafe { WaitForSingleObject(event.0, ms(Some(within)) as u32) }
                        != WAIT_OBJECT_0
                    {
                        unsafe {
                            CancelIoEx(pipe.0, &ov);
                            GetOverlappedResult(pipe.0, &ov, &mut n, 1);
                        }
                        return Err(io::ErrorKind::TimedOut.into());
                    }
                    if unsafe { GetOverlappedResult(pipe.0, &ov, &mut n, 0) } == 0 {
                        return Err(last());
                    }
                }
                e => return Err(io::Error::from_raw_os_error(e as i32)),
            }
        }
        let stream = Stream::new(pipe, true);
        if peer_pid(&stream)? as u32 != pid {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Another process opened the pipe.",
            ));
        }
        Ok(stream)
    }
}
