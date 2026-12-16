//! Windows: the computer announced as `_brigadier._tcp` through Windows' own DNS-SD (dnsapi's
//! `DnsServiceRegister`, Windows 10 1809 on), under its name, while the gateway runs. A changed TXT
//! is registered again. `announced` says whether Windows confirmed the last registration.

use super::super::lock;
use std::ffi::c_void;
use std::io;
use std::ptr::{null, null_mut};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::time::Duration;
use windows_sys::Win32::NetworkManagement::Dns::{
    DNS_QUERY_REQUEST_VERSION1, DNS_SERVICE_INSTANCE, DNS_SERVICE_REGISTER_REQUEST,
    DnsServiceConstructInstance, DnsServiceDeRegister, DnsServiceFreeInstance, DnsServiceRegister,
};

/// DNS_REQUEST_PENDING: the answer comes to the callback.
const PENDING: u32 = 9506;
/// How long a withdrawal is waited for, under the remote state's lock at most this long.
const WAIT: Duration = Duration::from_millis(500);

static ANNOUNCED: AtomicBool = AtomicBool::new(false);
/// Withdrawals not answered in time, each with the answers still due: freed once they come.
static LATE: Mutex<Vec<(Live, usize)>> = Mutex::new(vec![]);

pub(in super::super) fn announced() -> bool {
    ANNOUNCED.load(Ordering::SeqCst)
}

/// What the callback reaches: whether a withdrawal began (an answer then says nothing of the
/// announce), whether Windows refused the registration, and where to say each answer came.
struct Context {
    withdrawing: AtomicBool,
    failed: AtomicBool,
    tell: Sender<bool>,
}

struct Live {
    request: DNS_SERVICE_REGISTER_REQUEST,
    answers: std::sync::mpsc::Receiver<bool>,
    context: *mut Context,
}

pub(in super::super) struct Registration {
    port: u16,
    live: Option<Live>,
}

// Its pointers are only used by its owner, one call at a time, and dnsapi's own thread.
unsafe impl Send for Registration {}
unsafe impl Send for Live {}

unsafe extern "system" fn answered(
    status: u32,
    context: *const c_void,
    made: *const DNS_SERVICE_INSTANCE,
) {
    if !made.is_null() {
        unsafe { DnsServiceFreeInstance(made) };
    }
    // All it needs is read first, and sent on a sender of its own: once the answer is seen the
    // context may be freed, and nothing here touches it after.
    let (withdrawing, tell) = {
        let context = unsafe { &*context.cast::<Context>() };
        let withdrawing = context.withdrawing.load(Ordering::SeqCst);
        if !withdrawing && status != 0 {
            context.failed.store(true, Ordering::SeqCst);
        }
        (withdrawing, context.tell.clone())
    };
    if !withdrawing {
        ANNOUNCED.store(status == 0, Ordering::SeqCst);
    }
    let _ = tell.send(withdrawing);
}

/// The `key=value` entries of a TXT record as `bonjour::txt` makes it.
fn entries(txt: &[u8]) -> Vec<(Vec<u16>, Vec<u16>)> {
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let mut out = vec![];
    let mut rest = txt;
    while let Some((&len, tail)) = rest.split_first() {
        let (entry, next) = tail.split_at((len as usize).min(tail.len()));
        let entry = String::from_utf8_lossy(entry);
        let (k, v) = entry.split_once('=').unwrap_or((&entry, ""));
        out.push((wide(k), wide(v)));
        rest = next;
    }
    out
}

fn start(port: u16, txt: &[u8]) -> io::Result<Live> {
    let name = std::env::var("COMPUTERNAME").unwrap_or_else(|_| "Computer".into());
    let wide = |s: String| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let service = wide(format!("{name}._brigadier._tcp.local"));
    let host = wide(format!("{name}.local"));
    let pairs = entries(txt);
    let keys: Vec<*const u16> = pairs.iter().map(|p| p.0.as_ptr()).collect();
    let values: Vec<*const u16> = pairs.iter().map(|p| p.1.as_ptr()).collect();
    let instance = unsafe {
        DnsServiceConstructInstance(
            service.as_ptr(),
            host.as_ptr(),
            null(),
            null(),
            port,
            0,
            0,
            keys.len() as u32,
            keys.as_ptr(),
            values.as_ptr(),
        )
    };
    if instance.is_null() {
        return Err(io::Error::other("DNS-SD couldn't make the service"));
    }
    let (tell, answers) = channel();
    let context = Box::into_raw(Box::new(Context {
        withdrawing: AtomicBool::new(false),
        failed: AtomicBool::new(false),
        tell,
    }));
    let request = DNS_SERVICE_REGISTER_REQUEST {
        Version: DNS_QUERY_REQUEST_VERSION1,
        InterfaceIndex: 0,
        pServiceInstance: instance,
        pRegisterCompletionCallback: Some(answered),
        pQueryContext: context.cast(),
        hCredentials: null_mut(),
        unicastEnabled: 0,
    };
    let live = Live {
        request,
        answers,
        context,
    };
    match unsafe { DnsServiceRegister(&live.request, null_mut()) } {
        PENDING => Ok(live),
        e => {
            free(live);
            Err(io::Error::other(format!(
                "DNS-SD registration failed ({e})"
            )))
        }
    }
}

fn free(live: Live) {
    unsafe {
        DnsServiceFreeInstance(live.request.pServiceInstance);
        drop(Box::from_raw(live.context));
    }
}

/// Withdraws it, waiting for Windows to say so; one that doesn't in time is left to it.
fn stop(live: Live) {
    unsafe { &*live.context }
        .withdrawing
        .store(true, Ordering::SeqCst);
    // Freed only once every answer came, the registration's and the withdrawal's if it went: after
    // them no callback reaches them.
    let mut due = match unsafe { DnsServiceDeRegister(&live.request, null_mut()) } {
        PENDING => 2,
        _ => 1,
    };
    while due > 0 && live.answers.recv_timeout(WAIT).is_ok() {
        due -= 1;
    }
    lock(&LATE).push((live, due));
    reap();
}

/// Frees each withdrawal whose answers have all come now; the daemon's pass calls it too.
pub(in super::super) fn reap() {
    let mut late = lock(&LATE);
    for (live, due) in late.iter_mut() {
        while *due > 0 && live.answers.try_recv().is_ok() {
            *due -= 1;
        }
    }
    let (done, waiting): (Vec<_>, Vec<_>) = late.drain(..).partition(|(_, due)| *due == 0);
    *late = waiting;
    drop(late);
    for (live, _) in done {
        free(live);
    }
}

pub(in super::super) fn register(port: u16, txt: &[u8]) -> io::Result<Registration> {
    let live = Some(start(port, txt)?);
    Ok(Registration { port, live })
}

impl Registration {
    /// Whether it isn't registered (it failed, then or in Windows' answer): to be registered again.
    pub(in super::super) fn wanted(&self) -> bool {
        (self.live.as_ref()).is_none_or(|l| unsafe { &*l.context }.failed.load(Ordering::SeqCst))
    }

    /// A new TXT: withdrawn and registered again. False when it failed: it is tried again.
    pub(in super::super) fn update(&mut self, txt: &[u8]) -> bool {
        if let Some(live) = self.live.take() {
            stop(live);
        }
        // Still announced while a new TXT replaces the old: Windows' answer, or a failure, says otherwise.
        self.live = start(self.port, txt).ok();
        if self.live.is_none() {
            ANNOUNCED.store(false, Ordering::SeqCst);
        }
        self.live.is_some()
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        ANNOUNCED.store(false, Ordering::SeqCst);
        if let Some(live) = self.live.take() {
            stop(live);
        }
    }
}
