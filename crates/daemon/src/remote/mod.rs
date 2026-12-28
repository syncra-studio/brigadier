//! Remote and phone access, step 1 (remote design rev 3.3 §4): the phone reaches this Mac on the
//! same Wi-Fi or Tailscale through `brigadier-remote`, a sandboxed gateway that holds the network
//! and no keys (`gateway`), and the daemon announces it on Bonjour (`bonjour`) while Allow
//! connections is on (`data/remote/on`). The daemon ends each phone's Noise channel (`link`),
//! pairs phones (`pair`) and keeps them (`devices`). On for every install [beat-competitors D159];
//! Allow connections stays off until the user turns it on.

mod activity;
mod allow;
mod bonjour;
mod bridge;
#[cfg(windows)]
mod container;
mod devices;
mod direct;
mod files;
#[cfg(windows)]
mod firewall;
mod flags;
mod fresh;
mod gateway;
mod link;
mod lookup;
mod notes;
mod offer;
mod pair;
mod panel;
mod paths;
mod power;
mod powers;
mod projects;
mod push;
mod relay;
mod route;
mod rows;
mod schedule;
mod screen;
mod send;
mod settings;
mod sim;
mod site;
mod start;
mod terminal;
mod voice;
mod workers;

use brigadier_frames::wire::Stream;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

/// Proposed: how soon a gateway that failed or died is started again.
const RETRY: Duration = Duration::from_secs(5);

/// The running gateway's pid, for `caller::of`; 0 while none runs.
static GATEWAY: AtomicI32 = AtomicI32::new(0);

/// Everything the phone side holds, under one lock: the gateway's frames, the app's `remote`
/// commands and the daemon's pass all change it.
#[derive(Default)]
struct State {
    data: PathBuf,
    key: [u8; 32],
    public: [u8; 32],
    /// The running gateway's port and the Mac's name, and the way to it.
    live: Option<(u16, String)>,
    out: Option<Arc<gateway::Writer>>,
    streams: HashMap<u32, link::Stream>,
    opens: HashMap<String, Vec<Instant>>,
    /// The last `link::tick`, and the first after this daemon was stopped (`link::FROZEN`).
    ticked: Option<Instant>,
    thawed: Option<Instant>,
    offer: Option<pair::Offer>,
    made: u64,
    pending: Option<pair::Pending>,
    warning: Option<&'static str>,
    /// Why the gateway last failed to start, for Connections' one line.
    unable: Option<String>,
    /// Windows: whether Windows Firewall lets phones in (`firewall`); None elsewhere.
    firewall: Option<bool>,
    sessions: HashMap<String, devices::Session>,
    /// Direct introductions by ticket (`direct`).
    direct: HashMap<String, direct::Ticket>,
    relay: relay::Relay,
    push: push::Push,
    activity: activity::Activity,
    /// The route last told to signed-in phones (`route`).
    route: Value,
    /// Revoked devices whose files are removed again for a while: when revoked, last tried.
    forgetting: HashMap<String, (Instant, Instant)>,
}

static STATE: LazyLock<Mutex<State>> = LazyLock::new(Mutex::default);

/// A lock a panicked thread held is taken all the same: one panic never ends phone access.
pub(super) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

pub(super) use bridge::Device;
pub(super) use fresh::tracked;
pub(super) use lookup::{lookup as paths, results};

type Lookup = dyn Fn(&str) -> Option<Value> + Send + Sync;

/// What the phone side needs of the daemon: its op table, served as a device, and its own rows.
pub(super) struct Host {
    pub(super) serve: Box<dyn Fn(Stream, u64, Device) + Send + Sync>,
    /// A session's row, if the daemon lists it.
    pub(super) row: Box<Lookup>,
    /// A project, if the daemon lists it.
    pub(super) project: Box<Lookup>,
}

static HOST: OnceLock<Host> = OnceLock::new();

/// Set once by `main`, before any phone can sign in.
pub(super) fn host(host: Host) {
    let _ = HOST.set(host);
}

/// The gateway, kept by the daemon's pass: running while Allow connections is on.
#[derive(Default)]
pub(super) struct Remote {
    gateway: Option<gateway::Gateway>,
    tried: Option<Instant>,
}

impl Remote {
    pub(super) fn pass(&mut self, data: &Path, rows: &BTreeMap<String, Value>) {
        pair::forget_again(&mut lock(&STATE), data);
        #[cfg(windows)]
        bonjour::reap();
        // Before the gateway is looked at, so notices that came while it was down are no news later.
        let mut s = lock(&STATE);
        push::pass(&mut s, data, rows);
        activity::pass(&mut s, data, rows);
        drop(s);
        let want = data.join("remote/on").exists();
        if let Some(running) = &mut self.gateway
            && (!want || !running.alive())
        {
            self.gateway = None;
            GATEWAY.store(0, Ordering::SeqCst);
            // Its streams went with it; signed-in sessions stay until they time out or a restart.
            let mut s = lock(&STATE);
            (s.live, s.out, s.offer, s.pending) = (None, None, None, None);
            s.streams.clear();
            s.push.in_flight.clear();
            relay::reset(&mut s);
        }
        if let Some(running) = &mut self.gateway {
            let mut s = lock(&STATE);
            link::tick(&mut s);
            route::pass(&mut s);
            relay::pass(&mut s, data);
            let open = s.offer.as_ref().is_some_and(pair::Offer::open);
            // One that didn't take is tried again next pass, whatever the offer.
            #[cfg(windows)]
            let lost = running.bonjour.wanted();
            #[cfg(not(windows))]
            let lost = false;
            if (open != running.open || lost)
                && running.bonjour.update(&bonjour::txt(&s.public, open))
            {
                running.open = open;
            }
        }
        if !want || self.gateway.is_some() || self.tried.is_some_and(|t| t.elapsed() < RETRY) {
            return;
        }
        self.tried = Some(Instant::now());
        let started = devices::mac_key(data).and_then(|(key, public)| {
            let started = gateway::start(data, &public)?;
            let mut s = lock(&STATE);
            (s.data, s.key, s.public) = (data.to_path_buf(), key, public);
            (s.live, s.out) = (Some((started.port, name())), Some(started.out.clone()));
            Ok(started)
        });
        match started {
            Ok(started) => {
                GATEWAY.store(started.pid(), Ordering::SeqCst);
                // Read before the lock: PowerShell takes a moment.
                #[cfg(windows)]
                let firewall = Some(firewall::allowed().unwrap_or(false));
                #[cfg(not(windows))]
                let firewall = None;
                let mut s = lock(&STATE);
                (s.unable, s.firewall) = (None, firewall);
                drop(s);
                self.gateway = Some(started);
            }
            Err(e) => {
                eprintln!("brigadierd: the phone gateway: {e}");
                lock(&STATE).unable = Some(e.to_string());
            }
        }
    }
}

/// The phone's Keep this Mac awake (remote design §4.6): held while it is asked for, Allow
/// connections is on and the Mac is plugged in. The Mac's own `awake` setting is never changed.
pub(super) fn awake(data: &Path) -> bool {
    data.join("remote/on").exists() && pair::awake_asked(data) && power::plugged_in()
}

/// Whether `pid` is the gateway or runs below it: its sandbox already keeps it off `daemon.sock`,
/// and this refuses it there too.
pub(super) fn under_gateway(mut pid: i32) -> bool {
    let gateway = GATEWAY.load(Ordering::SeqCst);
    let mut child = None;
    while gateway > 0 && pid > 1 {
        let info = brigadier_frames::procs::info(pid);
        // Windows reuses a dead parent's pid: one not born before its child never started it, and
        // following it could go round for ever. Elsewhere an orphan gets a new parent.
        if cfg!(windows) && (info.zip(child)).is_some_and(|(p, start)| p.start_us >= start) {
            return false;
        }
        if pid == gateway {
            return true;
        }
        let Some(info) = info else {
            return false;
        };
        (child, pid) = (Some(info.start_us), info.ppid);
    }
    false
}

/// The computer's name as the phone shows it.
#[cfg(windows)]
fn name() -> String {
    std::env::var("COMPUTERNAME").unwrap_or_else(|_| "Computer".into())
}

/// The computer's name as the phone shows it.
#[cfg(not(any(target_os = "macos", windows)))]
fn name() -> String {
    let mut buf = [0u8; 256];
    let ok = unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) } == 0;
    let name = String::from_utf8_lossy(buf.split(|&b| b == 0).next().unwrap_or_default());
    Some(name.trim().to_string())
        .filter(|n| ok && !n.is_empty())
        .unwrap_or_else(|| "Computer".into())
}

/// The Mac's name as the phone shows it.
#[cfg(target_os = "macos")]
fn name() -> String {
    let out = std::process::Command::new("/usr/sbin/scutil")
        .args(["--get", "ComputerName"])
        .output();
    out.ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "Mac".into())
}

/// The app's `remote …` commands (Settings › Connections).
pub(super) fn cli(data: &Path, args: &[String]) -> Value {
    // Off the remote state's lock: it waits for the owner's answer to Windows' prompt.
    #[cfg(windows)]
    if args.len() == 2 && args[1] == "firewall" {
        let done = firewall::allow();
        if let Some(allowed) = firewall::allowed() {
            lock(&STATE).firewall = Some(allowed);
        }
        return match done {
            Ok(()) => serde_json::json!({"ok": true}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        };
    }
    // Status re-reads the firewall (changed in Windows' own settings too), off the lock and at
    // most every 5 s: the page asks each second, and PowerShell takes a moment.
    #[cfg(windows)]
    if args.len() == 2 && args[1] == "status" {
        // A poll while another reads answers at once, with the last answer.
        static READ: Mutex<Option<Instant>> = Mutex::new(None);
        let read = match READ.try_lock() {
            Ok(at) => Some(at),
            Err(std::sync::TryLockError::Poisoned(e)) => Some(e.into_inner()),
            Err(std::sync::TryLockError::WouldBlock) => None,
        };
        if let Some(mut at) = read
            && at.is_none_or(|t| t.elapsed() > Duration::from_secs(5))
            && lock(&STATE).firewall.is_some()
        {
            *at = Some(Instant::now());
            if let Some(allowed) = firewall::allowed() {
                lock(&STATE).firewall = Some(allowed);
            }
        }
    }
    let answer = pair::cli(data, args);
    // Allow connections off: the rule the page added goes too, in whatever state, the owner saying
    // yes again.
    #[cfg(windows)]
    if args.len() == 2 && args[1] == "off" && answer["ok"] == true && firewall::present() {
        let done = firewall::remove();
        if let Some(allowed) = firewall::allowed() {
            lock(&STATE).firewall = Some(allowed);
        }
        if let Err(e) = done {
            return serde_json::json!({"ok": false, "error": e});
        }
    }
    answer
}
