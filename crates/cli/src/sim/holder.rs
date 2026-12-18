//! Who has each device:
//! - Active drive (`HELD`): the agent session (lead or worker) currently mid-turn on a device.
//!   Cleared when its turn ends, it shuts the device down, or it's removed.
//! - Sticky lease (`LEASED`): the chat session that has the device attached across turns, until
//!   closed, switched, shut down, transferred by the user, or the session is archived/deleted.
//!   It keeps others off only while that chat works (`WORKING`): an idle chat's device is free.

use super::lock;
use brigadier_core as core;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};

/// By device, held through one action's read, send and read back, so parallel calls can't send
/// one's points into the screen another just changed.
static BUSY: Mutex<Option<HashMap<String, Arc<Mutex<()>>>>> = Mutex::new(None);

pub(super) fn one_at_a_time(udid: &str) -> Arc<Mutex<()>> {
    lock(&BUSY)
        .get_or_insert_default()
        .entry(udid.into())
        .or_default()
        .clone()
}

#[derive(Clone)]
struct Hold {
    runner: String,
    chat: String,
    /// A lead's boot, install or launch: its own chat's workers take the device over from it.
    soft: bool,
}

impl Hold {
    /// Whether this drive keeps `me` (in `chat`) off: another's, but a soft one gives way to its chat.
    fn keeps_off(&self, me: &str, chat: &str) -> bool {
        self.runner != me && !(self.soft && self.chat == chat)
    }
}

/// Device UDID to the agent session actively driving it this turn.
static HELD: Mutex<Option<HashMap<String, Hold>>> = Mutex::new(None);
/// Device UDID to the chat session holding a sticky soft lease across turns.
static LEASED: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

/// By chat, its agents with a turn under way on its devices, or the workers its lead left them
/// to: the chat is idle once none is left.
static WORKING: Mutex<Option<HashMap<String, HashSet<String>>>> = Mutex::new(None);

fn working(chat: &str) -> bool {
    lock(&WORKING)
        .as_ref()
        .is_some_and(|w| w.contains_key(chat))
}

/// Whether `me` already works on `chat`'s devices this turn.
pub(super) fn works(chat: &str, me: &str) -> bool {
    lock(&WORKING)
        .as_ref()
        .is_some_and(|w| w.get(chat).is_some_and(|r| r.contains(me)))
}

/// Whether `chat` still works on its devices: the workers its lead left them to drop out once
/// they no longer work (a start that failed, or a last turn with nothing after it).
fn settle(data: &Path, chat: &str) -> bool {
    let left = lock(&WORKING).as_ref().and_then(|w| w.get(chat).cloned());
    let Some(left) = left else { return false };
    if left.iter().all(|id| id == chat) {
        return true;
    }
    let now = crate::workers::working(data, chat);
    let quiet = {
        let mut all = lock(&WORKING);
        let all = all.get_or_insert_default();
        let Some(r) = all.get_mut(chat) else {
            return false;
        };
        r.retain(|id| id == chat || now.contains(id));
        r.is_empty() && all.remove(chat).is_some()
    };
    if quiet {
        tell_working(chat);
    }
    !quiet
}

fn leased_to(chat: &str) -> Vec<String> {
    (lock(&LEASED).iter())
        .flat_map(|m| m.iter().filter(|(_, c)| *c == chat).map(|(d, _)| d.clone()))
        .collect()
}

/// `chat` started or stopped working: who only looks on its devices changed.
fn tell_working(chat: &str) {
    for udid in leased_to(chat) {
        super::live::held(&udid);
        super::views::tell_looking(&udid);
    }
}

/// `me` works on `chat`'s devices: its leases keep other chats off till its turn ends. Whether
/// `chat` newly works, for `tell_working` once the taking is done.
fn work(chat: &str, me: &str) -> bool {
    if !real_session(chat) {
        return false;
    }
    let mut all = lock(&WORKING);
    let all = all.get_or_insert_default();
    let new = !all.contains_key(chat);
    all.entry(chat.into()).or_default().insert(me.into());
    new
}

/// `me`'s turn ended: a chat's devices stay its own, and are free to others once none of its
/// agents works on them. A lead that hands its device to a worker keeps it for that worker.
pub(super) fn idle(data: &Path, me: &str) {
    let emptied: Vec<String> = match lock(&WORKING).as_mut() {
        Some(all) => {
            for r in all.values_mut() {
                r.remove(me);
            }
            (all.iter())
                .filter(|(_, r)| r.is_empty())
                .map(|(c, _)| c.clone())
                .collect()
        }
        None => return,
    };
    for chat in emptied {
        let workers = match chat == me {
            true => crate::workers::working(data, &chat),
            false => vec![],
        };
        let quiet = {
            let mut all = lock(&WORKING);
            let all = all.get_or_insert_default();
            match all.get_mut(&chat) {
                Some(r) if r.is_empty() && workers.is_empty() => all.remove(&chat).is_some(),
                Some(r) => {
                    r.extend(workers);
                    false
                }
                None => false,
            }
        };
        if quiet {
            tell_working(&chat);
        }
    }
}

/// Whether an agent drives `udid` this turn: an idle chat's lease, its workers busy elsewhere, is the owner's.
pub(super) fn driven(udid: &str) -> bool {
    holder(udid).is_some()
}

/// Home drafts (`@home`, `@home:...`) and empty keys never hold blocking leases across sessions.
fn real_session(id: &str) -> bool {
    !id.is_empty() && !id.starts_with("@home")
}

/// Whether `session` still exists and is not archived (stale leases are evicted automatically).
fn session_live(data: &Path, id: &str) -> bool {
    if !real_session(id) {
        return false;
    }
    let dir = core::session_dir(data, id);
    dir.join("session.json").exists() && core::session::lifecycle(&dir).0.is_none()
}

/// Active driver (`runner`) for `udid`, if an agent is mid-turn on it.
pub(super) fn holder(udid: &str) -> Option<String> {
    lock(&HELD).as_ref()?.get(udid).map(|h| h.runner.clone())
}

/// The agent whose drive keeps `me` (in `chat`) off `udid`, if any.
pub(super) fn blocking_holder(me: &str, chat: &str, udid: &str) -> Option<String> {
    let held = lock(&HELD);
    let h = held.as_ref()?.get(udid)?;
    h.keeps_off(me, chat).then(|| h.runner.clone())
}

/// The working chat whose lease keeps others off `udid`, if any (without disk check).
pub(super) fn lease_of(udid: &str) -> Option<String> {
    lock(&LEASED)
        .as_ref()?
        .get(udid)
        .cloned()
        .filter(|c| working(c))
}

/// What a chat that only looks is told: another chat's agent works on the device.
pub const LOOKING: &str = "Another chat's agent is using this device.";

/// The chat whose agent works on `udid` while `session`'s view (None: not a panel's call) only
/// looks: it may watch, never press or change it, and has it once that chat is idle.
pub fn looking(session: Option<&str>, udid: &str) -> Option<String> {
    let me = session?;
    lease_of(udid).filter(|c| c != me)
}

/// The chat `udid` is leased to, working or not, evicting stale leases whose session was archived
/// or deleted: which device a chat's verbs mean.
pub(super) fn chat_lease(data: &Path, udid: &str) -> Option<String> {
    let cur = lock(&LEASED).as_ref()?.get(udid).cloned()?;
    if session_live(data, &cur) {
        return Some(cur);
    }
    unlease(&cur, udid);
    None
}

/// The working chat whose lease keeps others off `udid`, evicting stale leases.
pub(super) fn active_lease(data: &Path, udid: &str) -> Option<String> {
    chat_lease(data, udid).filter(|c| settle(data, c))
}

/// Who else has `udid` now: another working chat's lease, or another agent's drive.
pub(super) fn other(data: &Path, me: &str, chat: &str, udid: &str) -> Option<String> {
    (active_lease(data, udid).filter(|c| c != chat)).or_else(|| blocking_holder(me, chat, udid))
}

/// One taker at a time: whether a chat may have a device is decided and written as one step.
static TAKING: Mutex<()> = Mutex::new(());

/// Who keeps `chat` off `udid`: another chat whose agent works on it, or another chat's agent
/// driving it now. An idle chat keeps no one off.
fn blocker(data: &Path, chat: &str, udid: &str) -> Option<String> {
    (active_lease(data, udid).filter(|c| c != chat)).or_else(|| {
        let held = lock(&HELD);
        let h = held.as_ref()?.get(udid)?;
        (h.chat != chat).then(|| h.runner.clone())
    })
}

/// `chat` leases `udid` (from `chat` no other), whether newly.
fn lease(chat: &str, udid: &str) -> bool {
    real_session(chat)
        && lock(&LEASED)
            .get_or_insert_default()
            .insert(udid.into(), chat.into())
            .is_none_or(|was| was != chat)
}

/// Active turn drive for `me` (in `chat`) on `udid`, `soft` for a lead's boot, install or launch,
/// unless another agent is driving it or another working chat holds its lease. Also establishes
/// `chat`'s sticky lease. Whether it newly took hold, or `me` turned to it from another device.
pub(super) fn take(
    data: &Path,
    me: &str,
    chat: &str,
    udid: &str,
    soft: bool,
) -> Result<bool, String> {
    let (new_drive, new_lease, turned, new_work) = {
        let _one = lock(&TAKING);
        if let Some(other) = blocker(data, chat, udid) {
            return Err(other);
        }
        let mut held = lock(&HELD);
        let held = held.get_or_insert_default();
        if let Some(other) = held.get(udid)
            && other.keeps_off(me, chat)
        {
            return Err(other.runner.clone());
        }
        let last = lock(&LAST)
            .get_or_insert_default()
            .insert(me.into(), udid.into());
        let turned = last.as_deref() != Some(udid);
        let hold = Hold {
            runner: me.into(),
            chat: chat.into(),
            soft,
        };
        let new_drive = held
            .insert(udid.into(), hold)
            .is_none_or(|h| h.runner != me);
        (new_drive, lease(chat, udid), turned, work(chat, me))
    };
    if new_drive || new_lease {
        super::live::held(udid);
    }
    if new_work {
        tell_working(chat);
    } else if new_lease {
        super::views::tell_looking(udid);
    }
    Ok(new_drive || new_lease || turned)
}

/// By runner, the device it acted on last this turn.
static LAST: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

/// By chat, the device its Devices panel last followed its agent to.
static FOLLOWED: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

/// `chat`'s agent took hold of `udid`: the panel follows once, so the owner's own pick stands
/// while the agent keeps that device.
pub(super) fn follow(data: &Path, chat: &str, udid: &str) {
    let was = lock(&FOLLOWED).as_ref().and_then(|m| m.get(chat).cloned());
    if was.as_deref() != Some(udid) && super::views::front(data, chat, udid) {
        followed(chat, udid);
    }
}

/// `chat`'s agent put `udid` in sight itself (a boot or `sim show`).
pub(super) fn followed(chat: &str, udid: &str) {
    lock(&FOLLOWED)
        .get_or_insert_default()
        .insert(chat.into(), udid.into());
}

/// Softly leases `udid` to `chat` when the user attaches it in `chat`'s view, if no other chat's
/// agent works on it right now.
pub(super) fn try_lease(data: &Path, chat: &str, udid: &str) {
    if !real_session(chat) {
        return;
    }
    let changed = {
        let _one = lock(&TAKING);
        blocker(data, chat, udid).is_none() && lease(chat, udid)
    };
    if changed {
        super::live::held(udid);
        super::views::tell_looking(udid);
    }
}

/// `chat` releases its sticky lease on `udid` (tab closed, swapped away, or hidden).
pub(super) fn unlease(chat: &str, udid: &str) {
    let removed = lock(&LEASED)
        .as_mut()
        .is_some_and(|m| match m.get(udid).map(String::as_str) {
            Some(s) if s == chat => m.remove(udid).is_some(),
            _ => false,
        });
    if removed {
        super::live::held(udid);
        super::views::tell_looking(udid);
    }
}

/// `chat` releases every sticky lease it holds (archived or deleted).
pub(super) fn unlease_session(chat: &str) {
    if lock(&WORKING)
        .as_mut()
        .is_some_and(|w| w.remove(chat).is_some())
    {
        tell_working(chat);
    }
    let gone: Vec<String> = match lock(&LEASED).as_mut() {
        Some(leased) => {
            let gone = leased
                .iter()
                .filter(|(_, s)| *s == chat)
                .map(|(d, _)| d.clone())
                .collect();
            leased.retain(|_, s| s != chat);
            gone
        }
        None => vec![],
    };
    for udid in gone {
        super::live::held(&udid);
        super::views::tell_looking(&udid);
    }
}

/// Clears both active drive and sticky lease on `udid` (shut down or deleted).
pub(super) fn clear_device(udid: &str) {
    let had_hold = lock(&HELD)
        .as_mut()
        .is_some_and(|m| m.remove(udid).is_some());
    let had_lease = lock(&LEASED)
        .as_mut()
        .is_some_and(|m| m.remove(udid).is_some());
    if had_hold || had_lease {
        super::live::held(udid);
    }
    if had_lease {
        super::views::tell_looking(udid);
    }
    if had_hold {
        unread(vec![udid.into()]);
    }
}

/// `me` lets go of its active drive on `udid` (and clears its lease on shutdown).
pub(super) fn put_down(me: &str, udid: &str) {
    if let Some(held) = lock(&HELD).as_mut() {
        held.retain(|d, h| !(d == udid && h.runner == me));
    }
    clear_device(udid);
}

/// A refused or failed call lets go of what it took: `me`'s drive on `udid` unless it `had` it
/// before, `chat`'s lease unless it was `leased` before, and its work on them unless it `was` at it.
pub(super) fn undo(me: &str, chat: &str, udid: &str, had: bool, leased: bool, was: bool) {
    let dropped = !had
        && lock(&HELD).as_mut().is_some_and(|m| {
            let mine = m.get(udid).is_some_and(|h| h.runner == me);
            mine && m.remove(udid).is_some()
        });
    if !leased {
        unlease(chat, udid);
    }
    if dropped {
        super::live::held(udid);
        unread(vec![udid.into()]);
    }
    let quiet = !was
        && lock(&WORKING).as_mut().is_some_and(|all| {
            all.get_mut(chat)
                .is_some_and(|r| r.remove(me) && r.is_empty())
                && all.remove(chat).is_some()
        });
    if quiet {
        tell_working(chat);
    }
}

/// By session, the devices it read without holding them (a snapshot alone): their readers go too.
static READ: Mutex<Option<HashMap<String, Vec<String>>>> = Mutex::new(None);

pub(super) fn read(me: &str, udid: &str) {
    let mut all = lock(&READ);
    let mine = all.get_or_insert_default().entry(me.into()).or_default();
    if !mine.iter().any(|u| u == udid) {
        mine.push(udid.into());
    }
}

/// `me`'s turn ended: releases active turn drives and screen readers, while preserving sticky leases.
pub(super) fn release(me: &str) {
    if let Some(last) = lock(&LAST).as_mut() {
        last.remove(me);
    }
    let read = (lock(&READ).as_mut())
        .and_then(|r| r.remove(me))
        .unwrap_or_default();
    let mut gone: Vec<String> = match lock(&HELD).as_mut() {
        Some(held) => {
            let gone = held
                .iter()
                .filter(|(_, h)| h.runner == me)
                .map(|(d, _)| d.clone())
                .collect();
            held.retain(|_, h| h.runner != me);
            gone
        }
        None => vec![],
    };
    gone.iter().for_each(|udid| super::live::held(udid));
    gone.extend(read.into_iter().filter(|u| holder(u).is_none()));
    unread(gone);
}

/// The hold on these devices ended: an emulator's screen reader goes, and its UiAutomation with it,
/// so the owner's own instrumented tests and `uiautomator` can have it. Not if another session took
/// the device meanwhile.
fn unread(udids: Vec<String>) {
    if udids.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        let all = super::verbs::devices().unwrap_or_default();
        for d in all.iter().filter(|d| udids.contains(&d.udid)) {
            let Some(serial) = d.serial.as_deref().filter(|_| d.android()) else {
                continue;
            };
            let one = super::reader::one_at_a_time(serial);
            let _one = lock(&one);
            if holder(&d.udid).is_none() {
                super::reader::stop(serial);
            }
        }
    });
}
