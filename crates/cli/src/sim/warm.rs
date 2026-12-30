//! How many devices are up, as each one loads the machine: an agent boots no more than `most` in
//! all unless the user asked for one more; one no chat works on makes room first. A device an agent
//! booted shuts down, its view with it, once its chat's work is done. The user's own (`theirs`) stay
//! up longer. One booted outside Brigadier counts, and is never shut down.

use super::simctl::Device;
use super::{control, create, holder, live, lock, records, verbs, views};
use brigadier_frames::procs;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, TryLockError};
use std::time::{Duration, Instant};

/// Unused this long, and no chat of it at work, the user's shuts down.
const IDLE: Duration = Duration::from_secs(25 * 60);
/// An agent's shuts down after this long.
const DONE: Duration = Duration::from_secs(5 * 60);

/// One agent's boot is counted and recorded at a time, so two can't both pass the cap.
static CLAIM: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy)]
struct Seen {
    used: Instant,
    /// Last used, or a chat of it at work.
    worked: Instant,
}

/// When each device Brigadier booted was last seen used.
static SEEN: Mutex<Option<HashMap<String, Seen>>> = Mutex::new(None);

/// `udid` is used now: an agent or the user acts on it, or the user's view of it opens, which can
/// end between two of the minute's looks.
pub(super) fn touch(udid: &str) {
    let now = Instant::now();
    let seen = Seen {
        used: now,
        worked: now,
    };
    lock(&SEEN)
        .get_or_insert_default()
        .insert(udid.into(), seen);
}

fn theirs_file(data: &Path) -> PathBuf {
    records::dir(data).join("theirs")
}

/// The user started `udid`, acted on it, or opened or moved its view: theirs until an agent boots
/// it afresh. On disk, as a daemon restarts with devices up.
pub(super) fn theirs(data: &Path, udid: &str) {
    touch(udid);
    if !is_theirs(data, udid) {
        records::add(data, &theirs_file(data), udid);
    }
}

pub(super) fn is_theirs(data: &Path, udid: &str) -> bool {
    records::lines(&theirs_file(data)).iter().any(|l| l == udid)
}

/// The machine's memory in bytes, if it could be read.
fn memory() -> Option<u64> {
    #[cfg(target_os = "macos")]
    {
        let mut bytes: u64 = 0;
        let mut size = std::mem::size_of::<u64>();
        let rc = unsafe {
            libc::sysctlbyname(
                c"hw.memsize".as_ptr(),
                (&mut bytes as *mut u64).cast(),
                &mut size,
                std::ptr::null_mut(),
                0,
            )
        };
        (rc == 0).then_some(bytes)
    }
    #[cfg(windows)]
    {
        let mut kb = 0;
        let read = unsafe {
            windows_sys::Win32::System::SystemInformation::GetPhysicallyInstalledSystemMemory(
                &mut kb,
            )
        };
        (read != 0).then_some(kb * 1024)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let text = std::fs::read_to_string("/proc/meminfo").ok()?;
        let total = text.lines().find_map(|l| l.strip_prefix("MemTotal:"))?;
        let kb: u64 = total.split_whitespace().next()?.parse().ok()?;
        Some(kb * 1024)
    }
}

/// The most devices up at once when an agent boots one: two on a machine with 16 GB of memory or less.
fn most() -> usize {
    match memory() {
        Some(bytes) if bytes <= 16 << 30 => 2,
        _ => 3,
    }
}

/// An agent of `chat` boots `d`: recorded as Brigadier's, once fewer than `most` others are up,
/// whoever started them, or the user asked for one more. `who` names a chat.
pub(super) fn claim(
    data: &Path,
    d: &Device,
    chat: &str,
    w: &verbs::Words,
    who: &dyn Fn(&str) -> String,
) -> Result<(), String> {
    let _one = lock(&CLAIM);
    let mine = records::all_booted(data);
    let ours = |x: &Device| mine.contains(&x.udid) && records::ours(data, x);
    let mut up = verbs::devices()?;
    up.retain(|x| {
        x.udid != d.udid && (x.booted || x.booting || create::booting(&x.udid).is_some() || ours(x))
    });
    let most = most();
    let mut over = match w.asked {
        Some(true) => 0,
        _ => (up.len() + 1).saturating_sub(most),
    };
    // Longest unused first; none shuts down unless enough can.
    let last = |x: &Device| lock(&SEEN).as_ref()?.get(&x.udid).map(|s| s.used);
    let mut free: Vec<&Device> = (up.iter())
        .filter(|x| over > 0 && ours(x) && spare(data, x))
        .collect();
    free.sort_by_key(|x| last(x));
    if free.len() >= over {
        for x in free {
            if over > 0 && make_room(data, x) {
                over -= 1;
            }
        }
    }
    if over > 0 {
        return Err(refusal(data, d, &up, most, chat, w, who));
    }
    records::locked(data, || {
        records::strip(&theirs_file(data), &|l| l != d.udid)
    });
    touch(&d.udid);
    records::booted(data, &d.udid);
    Ok(())
}

/// Whether `x` may shut down for another: an agent's, that no chat works on and nothing uses.
fn spare(data: &Path, x: &Device) -> bool {
    x.booted
        && !is_theirs(data, &x.udid)
        && !used(data, &x.udid)
        && at_work(data, &x.udid).is_none()
}

/// `x` shut down, unless something took it meanwhile. Never waits for its lock: another boot can
/// hold it while it waits for this claim.
fn make_room(data: &Path, x: &Device) -> bool {
    let busy = holder::one_at_a_time(&x.udid);
    let _one = match busy.try_lock() {
        Ok(one) => one,
        Err(TryLockError::Poisoned(e)) => e.into_inner(),
        Err(TryLockError::WouldBlock) => return false,
    };
    if !spare(data, x) {
        return false;
    }
    if let Err(e) = verbs::stop(data, vec![x.udid.clone()], false) {
        eprintln!("brigadier: a device didn't shut down to make room: {e}");
        return false;
    }
    views::close(data, &x.udid);
    true
}

fn refusal(
    data: &Path,
    d: &Device,
    up: &[Device],
    most: usize,
    chat: &str,
    w: &verbs::Words,
    who: &dyn Fn(&str) -> String,
) -> String {
    // One of `d`'s platform to use in its place: this chat's own, else one no agent works on.
    let (mut own, mut free) = (None, None);
    let each: Vec<String> = (up.iter())
        .map(|x| {
            let has = at_work(data, &x.udid).or_else(|| {
                holder::chat_lease(data, &x.udid).filter(|_| !is_theirs(data, &x.udid))
            });
            let kin = x.booted && x.android() == d.android();
            let by = match has {
                Some(c) if c == chat => {
                    own = own.or(kin.then_some(x));
                    "this chat".into()
                }
                has => {
                    let idle = holder::holder(&x.udid).is_none()
                        && holder::active_lease(data, &x.udid).is_none();
                    free = free.or((kin && idle).then_some(x));
                    has.map_or("the user".into(), |c| who(&c))
                }
            };
            format!("\"{}\" by {by}", x.name)
        })
        .collect();
    let next = match own.or(free) {
        Some(x) => format!(
            "Use one that's up: brigadier sim boot --device \"{}\". If it can't do the job, wait",
            x.udid
        ),
        None => "Wait".into(),
    };
    format!(
        "Not sent: at most {most} simulators and emulators run at once on this machine, over all chats, and these are up: {}. {next} and try again, or for a web page use the browser's device sizes (brigadier browser audit <url> --viewports phone-se). Never open another browser or app instead. {}",
        each.join(", "),
        w.unless_asked("one more at once")
    )
}

/// The chat `udid` is with while its lead or a worker works; no lease (a daemon's restart, a view
/// the user closed), any chat that used it on this boot.
fn at_work(data: &Path, udid: &str) -> Option<String> {
    let chats = match holder::chat_lease(data, udid) {
        Some(chat) => vec![chat],
        None => (records::all_used(data).into_iter())
            .filter(|(_, devices)| devices.iter().any(|d| d == udid))
            .map(|(chat, _)| chat)
            .collect(),
    };
    let all = procs::all();
    (chats.into_iter()).find(|c| {
        crate::sessions::working(data, c, &all) || !crate::workers::working(data, c).is_empty()
    })
}

/// Whether anything uses `udid`: an agent's turn or its chat's workers, its boot, a recording or
/// route running on it, or the user's view of it open. A view an agent opened is no use by itself.
fn used(data: &Path, udid: &str) -> bool {
    holder::holder(udid).is_some()
        || holder::active_lease(data, udid).is_some()
        || create::booting(udid).is_some()
        || control::under_way(udid)
        || control::routing(udid)
        || (live::watched(udid) && is_theirs(data, udid))
}

/// Whether `udid` shuts down now: its last use and its chat's work ended `DONE` ago, the user's `IDLE`.
fn due(data: &Path, udid: &str) -> bool {
    let now = Instant::now();
    let (used, work) = (used(data, udid), at_work(data, udid).is_some());
    let seen = {
        let mut all = lock(&SEEN);
        let seen = (all.get_or_insert_default().entry(udid.into())).or_insert(Seen {
            used: now,
            worked: now,
        });
        if used {
            seen.used = now;
        }
        if used || work {
            seen.worked = now;
        }
        *seen
    };
    seen.worked.elapsed()
        >= match is_theirs(data, udid) {
            true => IDLE,
            false => DONE,
        }
}

/// Each minute: of `all`, those Brigadier booted (`mine`) that are `due` shut down.
pub(super) fn idle(data: &Path, all: &[Device], mine: &[String]) {
    lock(&SEEN)
        .get_or_insert_default()
        .retain(|udid, _| mine.contains(udid));
    for d in all.iter().filter(|d| d.booted && mine.contains(&d.udid)) {
        if !due(data, &d.udid) {
            continue;
        }
        // Checked again under its lock, so no action starts between.
        let busy = holder::one_at_a_time(&d.udid);
        let _one = lock(&busy);
        if !due(data, &d.udid) {
            continue;
        }
        lock(&SEEN).get_or_insert_default().remove(&d.udid);
        if let Err(e) = verbs::stop(data, vec![d.udid.clone()], false) {
            eprintln!("brigadier: an idle device didn't shut down: {e}");
            continue;
        }
        if !is_theirs(data, &d.udid) {
            views::close(data, &d.udid);
        }
    }
}
