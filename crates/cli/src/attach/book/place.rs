//! Where a draft's book is [C65]: a session's folder (`draft`, `draft.lock`, `draft-<cid>.lock`),
//! or one of Home's drafts (`home-draft[-<p>]`, its locks beside it). A paired device's are its own
//! slot's (`drafts/<device>` in the session's folder, `drafts/home-<device>[-<p>]` in the data
//! folder), its unsent files in `drafts/<device>-attachments/` beside them [D51]. Home's keeps the new chats it
//! starts (`start`), as the session one makes may never be, or may go. A start refused on its first
//! try is undone in stages, each saved before the next, so a crash goes on from the last one saved:
//! its files and tabs back, then its session deleted, then its words shown [D35, D363].

use super::args::{has_opt, opt};
use super::verdict::How;
use super::{Book, Given, Going, change, opts, read, settle};
use brigadier_core::{self as core, message};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io;

use std::path::{Path, PathBuf};

pub enum Place {
    /// A session's folder, and the device whose slot it is: None, the Mac's own draft.
    Session(PathBuf, Option<String>),
    /// Home's draft file, the data folder the sessions it starts are in, and the device whose
    /// slot it is: None, the Mac's.
    Home {
        data: PathBuf,
        file: PathBuf,
        device: Option<String>,
    },
}

/// Device `device`'s unsent files under `base`, a session's folder or the data folder [D51].
pub(crate) fn slot_files(base: &Path, device: &str) -> PathBuf {
    base.join("drafts").join(format!("{device}-attachments"))
}

impl Place {
    pub(crate) fn file(&self) -> PathBuf {
        match self {
            Place::Session(dir, None) => dir.join("draft"),
            Place::Session(dir, Some(device)) => dir.join("drafts").join(device),
            Place::Home { file, .. } => file.clone(),
        }
    }

    /// Where this draft's unsent files are, and a give-back puts its files.
    pub(crate) fn unsent(&self) -> PathBuf {
        match self {
            Place::Session(dir, None) => message::draft(dir),
            Place::Session(dir, Some(device)) => slot_files(dir, device),
            Place::Home { data, device, .. } => match device {
                Some(device) => slot_files(data, device),
                None => message::home(data),
            },
        }
    }

    pub(crate) fn device(&self) -> Option<&str> {
        match self {
            Place::Session(_, device) | Place::Home { device, .. } => device.as_deref(),
        }
    }

    fn beside(&self, end: &str) -> PathBuf {
        let mut name = self.file().into_os_string();
        name.push(end);
        name.into()
    }

    pub(super) fn lock(&self) -> PathBuf {
        self.beside(".lock")
    }

    /// Held by the command for `cid` until it has settled it: free, that command is gone. Its file
    /// goes once its message is settled; one waiting on it makes it again (`hold`).
    pub(super) fn cid_lock(&self, cid: &str) -> PathBuf {
        self.beside(&format!("-{cid}.lock"))
    }

    /// Whether the book has a place: a session's folder must be there.
    pub(super) fn there(&self) -> bool {
        match self {
            Place::Session(dir, _) => dir.is_dir(),
            Place::Home { .. } => true,
        }
    }

    pub(crate) fn home(&self) -> Option<&Path> {
        match self {
            Place::Session(..) => None,
            Place::Home { data, .. } => Some(data),
        }
    }

    /// The session message `op` goes to, whose queue and log show it went: this one, or the one a
    /// start makes. The book is a file anything can write, so its id is checked first.
    pub(super) fn at(&self, op: &[String]) -> Option<PathBuf> {
        match self {
            Place::Session(dir, _) => Some(dir.clone()),
            Place::Home { data, .. } => (op.get(1))
                .filter(|id| core::check_id(id).is_ok())
                .map(|id| core::session_dir(data, id)),
        }
    }

    /// Message `words`' files a give-back brings back: a session's not sent before; all of Home's.
    pub(super) fn files(&self, words: &Value) -> Vec<String> {
        let ids = message::ids(words).into_iter();
        match self {
            Place::Session(dir, _) => {
                let sent = message::sent(dir);
                ids.filter(|f| message::file_in(&sent, f).is_none())
                    .collect()
            }
            Place::Home { .. } => ids.collect(),
        }
    }
}

/// The messages session `dir` holds chips for, in the Mac's book and each device's: on their way,
/// or given back with their chips still to come back. Read without draft.lock, which a give-back
/// holds while it takes the chips' lock; the file is written whole.
pub(crate) fn holding(dir: &Path) -> Vec<String> {
    let slots = fs::read_dir(dir.join("drafts"))
        .into_iter()
        .flatten()
        .flatten();
    let slots =
        slots.filter(|e| crate::attach::slot::check(&e.file_name().to_string_lossy()).is_ok());
    let books = [dir.join("draft")]
        .into_iter()
        .chain(slots.map(|e| e.path()));
    let mut held = vec![];
    for book in books.map(|b| read(&b)) {
        let going = book.inflight.iter().chain(&book.adding).map(|g| &g.cid);
        let given = book.given.iter().filter(|g| !g.done).map(|g| &g.cid);
        held.extend(going.chain(given).cloned());
    }
    held
}

pub(super) fn hold(path: &Path) -> io::Result<File> {
    loop {
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(path)?;
        lock.lock()?;
        // One removed while this waited (`CidLock`) is made again: every holder locks the same.
        if same(path, &lock) {
            return Ok(lock);
        }
    }
}

fn same(path: &Path, lock: &File) -> bool {
    core::os::file_id(path).is_some_and(|at| core::os::open_id(lock) == Some(at))
}

/// Message `cid`'s lock, held till it's dropped. It then goes with its file once the message is
/// settled, so neither the data folder nor a session's keeps one per message sent [C65].
pub(super) struct CidLock {
    path: PathBuf,
    book: PathBuf,
    cid: String,
    _file: File,
}

impl Drop for CidLock {
    fn drop(&mut self) {
        if settled(&read(&self.book), &self.cid) {
            let _ = fs::remove_file(&self.path);
        }
    }
}

/// Neither on its way nor given back with its files still to come.
fn settled(b: &Book, cid: &str) -> bool {
    let on_its_way = b.inflight.iter().chain(&b.adding).any(|g| g.cid == cid);
    !on_its_way && !b.given.iter().any(|g| g.cid == cid && !g.done)
}

/// A session book's message locks an older build left behind once their messages settled: free and
/// settled, each goes; one a command makes again meanwhile is its own (`hold`).
fn sweep_locks(place: &Place) {
    let book = place.file();
    let (Some(dir), Some(name)) = (book.parent(), book.file_name()) else {
        return;
    };
    let prefix = format!("{}-", name.to_string_lossy());
    let b = read(&book);
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let file = e.file_name().to_string_lossy().into_owned();
        let Some(cid) = (file.strip_prefix(&prefix)).and_then(|f| f.strip_suffix(".lock")) else {
            continue;
        };
        if settled(&b, cid) && !brigadier_frames::lock_held(&e.path()) {
            let _ = fs::remove_file(e.path());
        }
    }
}

/// Holds message `cid`'s lock, waiting for it.
pub(super) fn hold_cid(place: &Place, cid: &str) -> io::Result<CidLock> {
    let path = place.cid_lock(cid);
    let file = hold(&path)?;
    Ok(cid_lock(place, cid, path, file))
}

fn cid_lock(place: &Place, cid: &str, path: PathBuf, file: File) -> CidLock {
    CidLock {
        path,
        book: place.file(),
        cid: cid.into(),
        _file: file,
    }
}

/// A start's undo, as far as it got.
#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Undo {
    /// "intent": nothing moved yet; "back": its files and tabs are Home's again.
    stage: String,
    pub(super) session: String,
    parts: Value,
    tabs: bool,
    /// The user's Discard, which deletes whatever is left of the session; else only one that holds
    /// nothing goes.
    #[serde(default)]
    asked: bool,
    /// Why its session couldn't go: tried again by Discard alone, never on every read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) error: Option<String>,
}

/// Start `op`'s undo, before anything of it moves: so Home's draft names its files (`sweep_home`).
pub(super) fn intent(op: &[String], asked: bool) -> Undo {
    let o = opts(op);
    Undo {
        stage: "intent".into(),
        session: op.get(1).cloned().unwrap_or_default(),
        parts: (opt(o, "--parts").and_then(|p| serde_json::from_str(p).ok())).unwrap_or_default(),
        tabs: has_opt(o, "--carry-tabs"),
        asked,
        error: None,
    }
}

/// Whether session `dir` holds nothing yet: never made, or no worktree and nothing in its log. A
/// start's own refusal then leaves nothing of it worth keeping; one that took git work stays [D35].
/// Nor a draft another than `device`'s started it (the Mac's, or a device's) saved there: its
/// give-back carries only its own [D51].
pub(super) fn undoable(dir: &Path, device: Option<&str>) -> bool {
    let slots = fs::read_dir(dir.join("drafts"))
        .into_iter()
        .flatten()
        .flatten();
    let theirs =
        |e: fs::DirEntry| device.is_none_or(|d| !e.file_name().to_string_lossy().starts_with(d));
    let others = (device.is_some() && dir.join("draft").exists()) || slots.into_iter().any(theirs);
    !dir.join("session.json").exists()
        || (!others
            && !dir.join(core::worktrees::RECORD).exists()
            && core::fold(dir, true).is_ok_and(|f| f.fold.cids.is_empty()))
}

/// PROPOSED: what a start's row says when its session couldn't go.
pub(super) fn left(why: &str) -> String {
    format!("Couldn't remove it: {why}")
}

/// Given-back message `g` brought home, its lock held: a session's files and chips back, or a
/// start's undo. Its words, or why its session stays.
pub(super) fn give(place: &Place, mut g: Given) -> io::Result<Result<Given, String>> {
    let Place::Session(dir, _) = place else {
        return undo(place, &g.cid, false);
    };
    finish(dir, &place.unsent(), &mut g)?;
    change(place, |book| {
        if let Some(kept) = book.given.iter_mut().find(|each| each.cid == g.cid) {
            (kept.chips, kept.done) = (g.chips.clone(), true);
        }
        Ok(())
    })?;
    Ok(Ok(g))
}

/// A given-back message's files back in its draft's folder `draft`, then its chips waiting again;
/// each step is safe to repeat.
pub(super) fn finish(dir: &Path, draft: &Path, g: &mut Given) -> io::Result<()> {
    let sent = message::sent(dir);
    for id in &g.files {
        if message::file_in(&sent, id).is_some() && !draft.join(id).exists() {
            fs::create_dir_all(draft)?;
            fs::rename(sent.join(id), draft.join(id))?;
        }
    }
    crash_at("send:files");
    let back = crate::chips::back(dir, &g.cid)?;
    if !back.is_empty() {
        g.chips = back;
    }
    g.done = true;
    Ok(())
}

/// Start `cid`'s give-back from its saved stage, its lock held and never the draft's: its files and
/// tabs back to Home while its session is there to give them, then the session through the delete
/// a user's runs, which stops its host first; only then are its words shown. A replay of one Rust
/// started on its own checks again that the session holds nothing, as the file is anyone's.
pub(super) fn undo(place: &Place, cid: &str, replay: bool) -> io::Result<Result<Given, String>> {
    let data = place.home().expect("a start's undo is Home's");
    let Some(g) = change(place, |book| Ok(mine(book, cid).cloned()))? else {
        return Ok(Err(left("it isn't here any more")));
    };
    let Some(u) = g.undo.clone() else {
        return Ok(Ok(g));
    };
    let stage = |f: &dyn Fn(&mut Given)| change(place, |book| Ok(mine(book, cid).map(f)));
    let fail = |why: String| -> io::Result<Result<Given, String>> {
        stage(&|g| g.undo.iter_mut().for_each(|u| u.error = Some(why.clone())))?;
        Ok(Err(left(&why)))
    };
    if core::check_id(&u.session).is_err() {
        return fail("it names no session".into());
    }
    let dir = core::session_dir(data, &u.session);
    if u.stage == "intent" {
        if dir.join("session.json").exists() {
            let spec = core::load(data, &u.session);
            let back = |s| crate::attach::back_into(&place.unsent(), data, &s, &u.parts, u.tabs);
            if let Err(e) = spec.and_then(back) {
                return fail(e.to_string());
            }
        }
        // Tabs may not be safe to give back twice: a replay from here on skips them.
        stage(&|g| g.undo.iter_mut().for_each(|u| u.stage = "back".into()))?;
        crash_at("start:back");
    }
    if replay && !u.asked && !undoable(&dir, place.device()) {
        return fail("it was used meanwhile".into());
    }
    if let Err(e) = super::typed::carry(place, data, cid, &u.session) {
        return fail(e.to_string());
    }
    let args = ["delete", &u.session].map(String::from);
    match crate::sessions::run(data, &args) {
        Ok(r) if r["ok"] == true => {}
        Ok(r) => return fail(reason(&r)),
        Err(e) => return fail(e.to_string()),
    }
    crash_at("start:deleted");
    let done = change(place, |book| {
        Ok(mine(book, cid).map(|g| {
            (g.done, g.undo) = (true, None);
            g.clone()
        }))
    })?;
    Ok(done.ok_or_else(|| left("it isn't here any more")))
}

pub(super) fn mine<'a>(book: &'a mut Book, cid: &str) -> Option<&'a mut Given> {
    book.given.iter_mut().find(|g| g.cid == cid)
}

fn reason(reply: &Value) -> String {
    let left = reply["left"].as_array().into_iter().flatten();
    let left: Vec<&str> = left.filter_map(Value::as_str).collect();
    match left.is_empty() {
        true => reply["error"].as_str().unwrap_or("it was refused").into(),
        false => left.join("; "),
    }
}

/// Home's give-backs a command cut short, carried on from their saved stage: collected under the
/// draft's lock, each run under its message's, skipped while that's held, and never under the
/// draft's, as delete takes other locks. One whose session couldn't go waits for Discard.
pub(super) fn resume(place: &Place) -> io::Result<()> {
    if place.home().is_none() {
        sweep_locks(place);
        return Ok(());
    }
    let cut = change(place, |book| {
        let waiting = |g: &&Given| !g.done && g.undo.as_ref().is_some_and(|u| u.error.is_none());
        Ok((book.given.iter().filter(waiting))
            .map(|g| g.cid.clone())
            .collect::<Vec<_>>())
    })?;
    for cid in cut {
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(place.cid_lock(&cid))?;
        match lock.try_lock() {
            // Removed meanwhile, its message is settled.
            Ok(()) if !same(&place.cid_lock(&cid), &lock) => {}
            Ok(()) => {
                let _held = cid_lock(place, &cid, place.cid_lock(&cid), lock);
                drop(undo(place, &cid, true)?);
            }
            Err(TryLockError::WouldBlock) => {}
            Err(TryLockError::Error(e)) => return Err(e),
        }
    }
    Ok(())
}

/// Discard of a start (`drop`), its lock held: in its session's log it went, and stays; else what
/// is left of its session goes as a refused one's does, and its words come back to Home [C65].
pub(super) fn discard(place: &Place, cid: &str) -> io::Result<Value> {
    let found = change(place, |book| Ok(book.find(cid).map(|(_, g)| g.clone())))?;
    let logged = |g: &Going| {
        (place.at(&g.op))
            .is_some_and(|d| core::fold(&d, true).is_ok_and(|f| f.fold.cids.contains_key(cid)))
    };
    if found.as_ref().is_some_and(logged) {
        return Ok(
            json!({"ok": false, "logged": true, "cid": cid, "error": "It was already sent."}),
        );
    }
    let session = change(place, |book| {
        if let Some(g) = found {
            book.inflight.retain(|each| each.cid != cid);
            let (session, undo) = (g.op.get(1).cloned(), intent(&g.op, true));
            settle(book, g, How::Refused, Value::Null, Some(undo));
            return Ok(session);
        }
        book.refuse(cid);
        let given = book.given.iter_mut().find(|g| g.cid == cid);
        let undo = given.and_then(|g| g.undo.as_mut());
        Ok(undo.map(|u| {
            (u.error, u.asked) = (None, true);
            u.session.clone()
        }))
    })?;
    crash_at("start:intent");
    if session.is_some() {
        return Ok(match undo(place, cid, false)? {
            Ok(g) => given_back(&g),
            Err(why) => {
                json!({"ok": false, "left": true, "session": session, "cid": cid, "error": why})
            }
        });
    }
    // Back already, or never here: what's back shows with the draft's next read or save.
    let book = read(&place.file());
    Ok(match book.given.iter().find(|g| g.cid == cid) {
        Some(g) => given_back(g),
        None => json!({"ok": true, "cid": cid}),
    })
}

fn given_back(g: &Given) -> Value {
    let mut reply = super::reply_of(g);
    (reply["ok"], reply["given_back"], reply["session"]) =
        (true.into(), true.into(), "none".into());
    reply
}

/// Drill hook: the command dies at `point`.
pub(crate) fn crash_at(point: &str) {
    if std::env::var("BRIGADIER_CRASH_AT").is_ok_and(|at| at == point) {
        std::process::abort();
    }
}

/// Drill hook: the first input or spawn gets no answer, as from a host that stalled on it;
/// `send:late`, it still reaches the host just after its sender gave up on it.
pub(crate) fn stalls<'a>(
    data: &Path,
    id: &str,
    call: impl Fn(Value) -> io::Result<Value> + 'a,
) -> impl Fn(Value) -> io::Result<Value> + 'a {
    let at = std::env::var("BRIGADIER_CRASH_AT").unwrap_or_default();
    let late = (at == "send:late").then(|| (data.to_path_buf(), id.to_string()));
    let stall = std::cell::Cell::new(at == "send:stall" || late.is_some());
    move |req| match matches!(req["op"].as_str(), Some("input" | "spawn")) && stall.take() {
        true => {
            if let Some((data, id)) = late.clone() {
                let req = req.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(20));
                    let _ = crate::owner::call(&data, &id, req);
                });
            }
            Err(io::Error::other("no answer (drill)"))
        }
        false => call(req),
    }
}
