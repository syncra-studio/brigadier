//! Following one session's thread: its snapshot, then what changed, until the client moves on.

use super::lock;
use super::pace::Window;
use super::store::Store;
use brigadier_core::fold;
use brigadier_core::thread::{Saved, Thread};
use brigadier_core::{check_id, session_dir};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::fs;
use std::hash::{BuildHasher, RandomState};
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

/// How often an open thread checks its log for new frames.
const FOLLOW: Duration = Duration::from_millis(100);
/// The same in a hidden window, and how often a thread is checked for a turn its host left unended.
const HIDDEN: Duration = Duration::from_secs(1);

type Watch = (String, Arc<Mutex<Saved>>, Option<Held>);
pub(super) type Shown = Arc<Mutex<Option<Watch>>>;

/// What a page's turns made, as they are now; a phone's (`phone`, put on it by its allowlist) as it may see them.
pub(super) fn made(data: &Path, id: &str, req: &Value, page: &mut Value) {
    brigadier::made::live(data, id, page);
    if req["phone"] == true {
        super::remote::results(data, id, page);
    }
}

/// Leaves a frame's growing rows only the words after those already `sent`: `textFrom` is how many
/// UTF-16 units came before them, as JavaScript counts. Text rewritten, not only grown, goes whole.
/// A drawing's page goes the same way, `pageFrom` before it.
/// One reply, one thought and one page are written at a time, so the last of each kind is held; not by
/// `streaming`, which a worker's row ends on screen while the reply's words still come.
fn pieces(frame: &mut Value, sent: &mut HashMap<String, (String, String)>) {
    for row in frame["items"].as_array_mut().into_iter().flatten() {
        let kind = row["kind"].as_str().unwrap_or("");
        let (key, from) = match kind {
            "reasoning" => ("text", "textFrom"),
            "message" if row["role"] != "user" => ("text", "textFrom"),
            "drawing" => ("page", "pageFrom"),
            _ => continue,
        };
        let (Some(id), Some(text)) = (row["id"].as_str(), row[key].as_str()) else {
            continue;
        };
        let was = sent.insert(kind.into(), (id.into(), text.into()));
        if let Some((_, was)) = was.filter(|(held, was)| held == id && !was.is_empty())
            && let Some(new) = text.strip_prefix(&was).map(String::from)
        {
            row[key] = new.into();
            row[from] = was.encode_utf16().count().into();
        }
    }
}

/// Sends a session's thread, from the store's copy folded to the log's end [D503], then follows
/// the log and sends what changed, numbered on from the snapshot and tagged with this watch's
/// request, until `watching` moves past `mine`. A host that died mid-turn writes no frame, so the
/// live state ends such a turn [D60]; a worker that ended with no note of it lets go of the turn it
/// held [D336]. Those ends stay in this copy, never saved. The thread is locked while a change is
/// taken and sent, so an older page never passes it.
/// A client asking with `pieces` gets a streaming row's new words alone (`pieces`).
/// With no `mine` it's a peek: the snapshot only, nothing shown or followed.
#[allow(clippy::too_many_arguments)]
pub(super) fn watch(
    data: &Path,
    id: &str,
    title: Value,
    req: &Value,
    re: Value,
    out: &Sender<String>,
    mine: Option<u64>,
    watching: &AtomicU64,
    shown: &Shown,
    store: &Store,
    window: &Window,
) {
    let dir = session_dir(data, id);
    if check_id(id).is_err() || !dir.join("session.json").exists() {
        let _ = out.send(json!({"re": re, "ok": false, "error": "not_found"}).to_string());
        return;
    }
    let since = req["since"].as_str();
    let (mut setup_at, mut setup) = (None, Value::Null);
    let mut drain = |saved: &mut Saved, advance: bool| -> io::Result<()> {
        // Setup writes rename files in the session directory, so unchanged ticks need only a stat.
        let at = fs::metadata(&dir).and_then(|m| m.modified()).ok();
        if at != setup_at {
            setup = brigadier_core::worktrees::setup_state(&dir, true);
            setup_at = at;
        }
        if advance {
            saved.advance(&dir, false)?;
        }
        let thread = &mut saved.thread;
        let alive = !thread.setup_running(&setup)
            || (thread
                .status_fold()
                .child
                .as_ref()
                .is_some_and(|c| !c.exited)
                && brigadier::owner::state(data, id) != fold::Owner::Dead);
        thread.sync_setup(setup.clone(), alive);
        Ok(())
    };
    let interrupted = |thread: &mut Thread| {
        thread.workers_over(|w| brigadier::workers::over(data, id, w));
        brigadier::index::end_lost(data, id, thread, super::switch::rebirth_failed(id));
    };
    let title = title.as_str().unwrap_or("");
    // A saved row that can't be read: what was saved goes, and it's folded once more from the log.
    let mut tries = 0;
    let (saved, session) = loop {
        let mut saved = match store
            .copy(data, id)
            .and_then(|mut s| drain(&mut s, false).map(|()| s))
        {
            Ok(saved) => saved,
            Err(e) => {
                let _ =
                    out.send(json!({"re": re, "ok": false, "error": e.to_string()}).to_string());
                return;
            }
        };
        interrupted(&mut saved.thread);
        let session = saved.thread.session_page(
            id,
            title,
            req["from"].as_u64(),
            req["to"].as_u64(),
            since.is_some(),
        );
        if !saved.thread.items.broken() || tries > 0 {
            break (saved, session);
        }
        store.invalidate(data, id);
        tries += 1;
    };
    let shared = Arc::new(Mutex::new(saved));
    let thread = lock(&shared);
    // The session's Mockups board goes with its thread, then again on each write of it.
    let mut board = brigadier::MockupWatch::default();
    let mut session = session;
    made(data, id, req, &mut session);
    session["board"] = board.changed(data, id, true).unwrap_or_default();
    // Its tabs on the computer go too, then again on each write of its strip, for the phone's Tabs sheet.
    // Whether a terminal's shell runs is in no file here: a phone's watch asks once a second, off the snapshot.
    let strip = dir.join("tabs.json");
    let stamp = || fs::metadata(&strip).and_then(|m| m.modified()).ok();
    let mut tabs_at = stamp();
    let mut tabs = brigadier::phone_tabs(data, id, false);
    session["tabs"] = tabs.clone();
    // The client holds the snapshot's rows, so the first push goes on from them.
    let mut sent = (req["pieces"] == true).then(HashMap::new);
    if let Some(sent) = &mut sent {
        pieces(&mut session, sent);
    }
    let mut snapshot = json!({"re": re, "ok": true, "n": 0});
    snapshot["session"] = session;
    let page = since.map(|cursor| resume(id, cursor, &mut snapshot));
    let Some(mine) = mine else {
        let _ = out.send(snapshot.to_string());
        return;
    };
    // The first page can be requested as soon as the snapshot arrives.
    {
        let mut shown = lock(shown);
        if watching.load(Ordering::SeqCst) != mine {
            return;
        }
        *shown = Some((id.to_string(), shared.clone(), page.clone()));
    }
    if out.send(snapshot.to_string()).is_err() {
        return;
    }
    drop(snapshot);
    drop(thread);
    let tag = |mut frame: Value| {
        frame["thread"] = id.into();
        frame["watch"] = re.clone();
        frame.to_string()
    };
    let (mut n, mut changed) = (0u64, 0);
    let mut checked = Instant::now();
    for tick in 1u64.. {
        // A queue change can be a message steered in: shown as it leaves the queue [D30].
        changed =
            brigadier::queue::wake::changed(changed, if window.hidden() { HIDDEN } else { FOLLOW });
        if watching.load(Ordering::SeqCst) != mine {
            return;
        }
        // Before the lock: a terminal's host can be slow to answer.
        let at = stamp();
        let phone = req["phone"] == true;
        let listed = (at != tabs_at || phone && tick % 10 == 1)
            .then(|| brigadier::phone_tabs(data, id, phone))
            .filter(|now| *now != tabs);
        tabs_at = at;
        let mut saved = lock(&shared);
        // Deleted: say so.
        if !dir.join("session.json").exists() {
            let _ = out.send(tag(json!({"error": "not_found"})));
            return;
        }
        // A damaged frame stays damaged: say so once and stop following.
        if let Err(e) = drain(&mut saved, true) {
            let _ = out.send(tag(json!({"error": e.to_string()})));
            return;
        }
        // A rewind's rows are gone from what was sent, a log made again under the same id isn't
        // this one, and a saved row that couldn't be read leaves pages wrong: the client asks for a
        // fresh thread.
        if saved.rewound || saved.thread.items.broken() {
            if saved.thread.items.broken() {
                store.invalidate(data, id);
            }
            let _ = out.send(tag(json!({"reset": true})));
            return;
        }
        let thread = &mut saved.thread;
        if checked.elapsed() >= HIDDEN {
            checked = Instant::now();
            interrupted(thread);
        }
        // Sent only when the board's file changed, never on a timer.
        let shown = board.changed(data, id, false);
        let update = match (thread.take(), shown, listed) {
            (None, None, None) => None,
            (u, m, listed) => {
                let mut u = u.unwrap_or_else(|| json!({"items": [], "turns": [], "work": []}));
                if let Some(m) = m {
                    u["board"] = m;
                }
                if let Some(listed) = listed {
                    tabs = listed;
                    u["tabs"] = tabs.clone();
                }
                Some(u)
            }
        };
        if let Some(mut update) = update {
            made(data, id, req, &mut update);
            n += 1;
            if let Some(page) = &page {
                lock(page).record(&update, n);
            }
            // After the page's fingerprints, which are of whole rows.
            if let Some(sent) = &mut sent {
                pieces(&mut update, sent);
            }
            update["n"] = n.into();
            if out.send(tag(update)).is_err() {
                return;
            }
        }
    }
}

// A watch starts again at zero. Keep fingerprints, never message bodies, across short gaps.
// An older cursor can reuse only rows last sent at or before its number.
pub(super) fn cursor() -> String {
    format!(
        "{:016x}",
        getrandom::u64().expect("the system's random source")
    )
}

#[derive(Default)]
pub(super) struct Page {
    n: u64,
    items: BTreeMap<u64, (u64, u64)>,
    fields: BTreeMap<String, u64>,
}

type Held = Arc<Mutex<Page>>;
static RECENT: Mutex<VecDeque<(String, String, Held)>> = Mutex::new(VecDeque::new());
static HASH: LazyLock<RandomState> = LazyLock::new(RandomState::new);

impl Page {
    pub(super) fn older(&mut self, frame: &Value) {
        // The client merges the page's turns and work, so neither can stand for a new snapshot.
        self.fields.remove("turns");
        self.fields.remove("work");
        self.rows(frame, self.n);
    }

    fn rows(&mut self, frame: &Value, n: u64) {
        for row in frame["items"].as_array().into_iter().flatten() {
            if let Some(at) = row["n"].as_u64() {
                self.items.insert(at, (n, HASH.hash_one(row)));
            }
        }
        while self.items.len() > 2000 {
            self.items.pop_first();
        }
    }

    fn record(&mut self, frame: &Value, n: u64) {
        self.n = n;
        self.rows(frame, n);
        if n > 0
            && frame["items"]
                .as_array()
                .is_some_and(|items| items.iter().any(|row| row["kind"] == "childAgent"))
        {
            self.fields.remove("subagents");
        }
        for (key, value) in frame.as_object().into_iter().flatten() {
            // Merged arrays are reliable only until a push changes them. Board edits can be local.
            match key.as_str() {
                "items" | "board" | "before" | "after" => (),
                "turns" | "work" if n > 0 => {
                    if value.as_array().is_some_and(|v| !v.is_empty()) {
                        self.fields.remove(key);
                    }
                }
                _ if n == 0 => {
                    self.fields.insert(key.clone(), HASH.hash_one(value));
                }
                _ => {
                    self.fields.remove(key);
                }
            }
        }
    }
}

fn resume(id: &str, since: &str, reply: &mut Value) -> Held {
    let key = cursor();
    reply["cursor"] = key.as_str().into();
    let session = &mut reply["session"];
    let mut page = Page::default();
    page.record(session, 0);
    let agents = since.strip_suffix(":agents");
    if let Some((was, n)) = agents.unwrap_or(since).split_once(':')
        && let Ok(n) = n.parse::<u64>()
        && let Some(old) = lock(&RECENT)
            .iter()
            .find(|(k, s, _)| k == was && s == id)
            .map(|(_, _, p)| p.clone())
    {
        let old = lock(&old);
        let rows = session["items"].as_array_mut().unwrap();
        let count = rows.len();
        rows.retain(|row| {
            let Some(at) = row["n"].as_u64() else {
                return true;
            };
            !old.items.get(&at).is_some_and(|&(sent, hash)| {
                sent <= n && page.items.get(&at).is_some_and(|&(_, now)| now == hash)
            })
        });
        session.as_object_mut().unwrap().retain(|k, _| {
            (k == "subagents" && agents.is_none())
                || !page
                    .fields
                    .get(k)
                    .is_some_and(|v| old.fields.get(k) == Some(v))
        });
        reply["count"] = count.into();
    }
    let page = Arc::new(Mutex::new(page));
    let mut recent = lock(&RECENT);
    recent.push_back((key, id.into(), page.clone()));
    if recent.len() > 24 {
        recent.pop_front();
    }
    page
}
