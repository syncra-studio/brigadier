//! The session list in SQLite [D67]: `index.db`, kept off the write path by whoever holds
//! `daemon.lock`, and always rebuildable from the logs. Search is FTS5 over user inputs and
//! assistant text, whole words and word starts [D72].

use crate::owner;

mod bridge;
mod find;
mod marks;
mod rollup;
mod search;
mod store;
pub use bridge::Hooks;
use brigadier_core::fold::{self, Owner};
use brigadier_core::{self as core, Folded, adapters, projects};
use brigadier_frames::{procs, take_lock};
pub use find::found;
use marks::{Marks, Stamp};
pub use marks::{clear_mark, mtime, touch_marks, touched};
use rollup::{ProjectsCache, Rollup, at_rest, own_mark};
pub use rollup::{cut_off, end_lost};
use rusqlite::Connection;
pub use search::search;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use std::{fs, io};
use store::{fold_into, load, open_db, reset};

/// Bumped with any change to the tables. Together with the normaliser's version it decides
/// whether `index.db` is still ours, or is rebuilt from the logs.
/// 10: keeps, card prompts, tool outputs, answers and pasted attachments in search (9: `text_ids`).
const SCHEMA: i64 = 10;
/// Longer than the watchdog's TERM, wait, KILL, wait (2 s), so it always goes first.
const SWEEP_AFTER_MS: u64 = 3_000;
/// A pass with sessions never folded returns after this much work, so their rows show as they come.
const BUDGET: Duration = Duration::from_millis(500);

fn version() -> i64 {
    // The fold's own version too: a checkpoint of another one replays every item [C40].
    SCHEMA * 1000 + core::FOLDED as i64
}

pub(crate) fn db_err(e: rusqlite::Error) -> io::Error {
    io::Error::other(format!("index: {e}"))
}

#[derive(Default)]
struct Entry {
    /// The last clean fold, the one stored and resumed from, shared with core's kept one [O111].
    pub(super) done: Arc<Folded>,
    /// A fold past `done` that ended mid-line: good for status, never stored.
    pub(super) ahead: Option<Folded>,
    /// This session's own mark before rolling up its workers' states.
    pub(super) own_mark: Option<&'static str>,
    title: String,
    seen_len: u64,
    error: Option<String>,
    orphaned_since: Option<u64>,
    /// Its `session.json`, read again when the folder changes: a level pick renames it in [D30].
    spec: Option<core::Spec>,
    /// Small session files, read again only when the folder changes.
    marks: Marks,
    /// Other sessions' messages its agent hasn't got yet, read again only when their folder changes.
    held: (Option<SystemTime>, Vec<Value>),
    /// At rest, what its row was worked out from: the log's length, its folder's, inbox's and results' times.
    rest: Option<Key>,
    /// True once an archived session is settled at rest: skipped on 5s full passes until touched.
    archived_settled: bool,
    /// At rest with nothing to move its row but a file: its row is kept on quiet full passes.
    asleep: bool,
    /// When `sessions.folded` BLOB was last persisted while streaming mid-turn.
    blob_at: Option<Instant>,
}

type Row = (String, &'static str, u64, String, String);
type Key = (u64, Stamp, Option<SystemTime>, Option<SystemTime>);

/// An archive entry as the index keeps it: reference, sender, time, words, files.
fn row(e: core::archive::Entry) -> Row {
    let text = match e.who.is_empty() {
        true => e.text,
        false => format!("{} {}", e.who, e.text),
    };
    (e.at, e.from, e.ts, text, e.files.join(" "))
}

pub struct Index {
    db: Connection,
    data: PathBuf,
    passes: marks::Seen,
    entries: BTreeMap<String, Entry>,
    /// Each session folder's repository, asked of git once [D165].
    roots: projects::Roots,
    /// The projects the rows were last worked out with, cached by `projects.json`'s stat.
    projects: ProjectsCache,
    rollup: Rollup,
    pub rows: BTreeMap<String, Value>,
    /// The sessions the last pass looked at: all of them in a full one, else those not at rest.
    pub looked: BTreeSet<String>,
    /// The last pass stopped at its budget with sessions not looked at yet: the next one carries on.
    pub behind: bool,
    /// A one-shot rebuild: no later pass, so each fold goes once its row is out [D176].
    once: bool,
}

impl Index {
    /// Opens `index.db`, rebuilding in-place when missing, `cold`, or another schema version.
    pub fn open(data: &Path, cold: bool) -> io::Result<Index> {
        let db = open_db(data, cold, version())?;
        let entries = load(&db).map_err(db_err)?;
        Ok(Index {
            db,
            data: data.to_path_buf(),
            passes: marks::Seen::default(),
            entries,
            roots: projects::Roots::default(),
            projects: ProjectsCache::default(),
            rollup: Rollup::default(),
            rows: BTreeMap::new(),
            looked: BTreeSet::new(),
            behind: false,
            once: false,
        })
    }

    /// One pass: folds what each log added, works out every session's status, sweeps what a dead
    /// host left running, and writes the changes in one short transaction. Returns the rows that
    /// changed and the ids that are gone. Unless `full`, a session at rest is skipped until its log,
    /// folder or inbox changes: nothing runs in it, waits on a clock or on another session. What
    /// shows in none of those (its host's end, a setting) waits for the next full pass.
    pub fn sync(&mut self, full: bool) -> io::Result<(Vec<Value>, Vec<String>)> {
        self.sync_with(full, &mut ())
    }

    /// Looks at these sessions in the next pass, at rest or not, and at the rest in the next full
    /// one: what only the daemon knows changed.
    pub fn touch(&mut self, ids: &[String]) {
        self.passes.moved = true;
        for (_, e) in self.entries.iter_mut().filter(|(id, _)| ids.contains(id)) {
            e.rest = None;
        }
    }

    /// `sync`, with what only the daemon knows of its rows (`Hooks`).
    pub fn sync_with(
        &mut self,
        full: bool,
        hooks: &mut impl Hooks,
    ) -> io::Result<(Vec<Value>, Vec<String>)> {
        let _scope = procs::scope();
        let mut all = None;
        let projects_changed = self.projects.refresh(&self.data);
        let full = full || projects_changed;
        let mut ids = self.passes.ids(&self.data, full, &self.entries);
        let quiet = full && !projects_changed && self.passes.quiet(&self.data);
        self.looked.clear();
        let mut gone: Vec<String> = (self.entries.keys())
            .filter(|id| ids.binary_search(id).is_err())
            .cloned()
            .collect();
        // Sessions never folded (a rebuild's) go after the rest, newest first, each budget's rows
        // out as they're done; the budget runs from the first of them.
        let fresh = !self.once
            && (ids.iter()).any(|id| core::check_id(id).is_ok() && !self.entries.contains_key(id));
        if fresh {
            let log = |id: &String| core::session_dir(&self.data, id).join("log");
            let at = |id: &String| fs::metadata(log(id)).and_then(|m| m.modified()).ok();
            let new = |id: &String| !self.entries.contains_key(id);
            ids.sort_by_cached_key(|id| (new(id), std::cmp::Reverse(at(id))));
        }
        let mut started: Option<Instant> = None;
        let catching = fresh && self.behind;
        self.behind = false;
        let mut changed = vec![];
        let mut pending = BTreeMap::new();
        let poked = crate::computer::poked(); // its place at the computer changed [D907]
        let mut known = None;
        for id in ids.iter().filter(|id| core::check_id(id).is_ok()) {
            let dir = core::session_dir(&self.data, id);
            // Settled archived sessions have no live host/processes/PRs: skip even on 5s full passes
            // until their folder/log/inbox changes or the project list changes.
            let settled = |e: &Entry| e.archived_settled && !projects_changed;
            let kept = (self.entries.get(id)).filter(|_| !poked.contains(id));
            let skips = kept.is_some_and(|e| !full || settled(e) || quiet && e.asleep);
            // Its row stands, but what its passes do by the clock goes on.
            if full && !kept.is_some_and(settled) {
                self.looked.insert(id.clone());
            }
            if skips && kept.is_some_and(|e| marks::still(e, &dir, full)) {
                continue;
            }
            self.passes.moved |= skips && kept.is_some_and(|e| e.rest.is_some());
            // Being removed: it goes from the list, never reset to a blank "New chat" row.
            if !marks::listed(&dir) {
                gone.push(id.clone());
                continue;
            }
            let meta = fs::metadata(dir.join("log")).ok();
            let len = meta.as_ref().map_or(0, |m| m.len());
            let updated = meta
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as u64);
            let new = !self.entries.contains_key(id);
            // Catching up, one done already only when its log grew: the full pass after sees all.
            if catching && !new && self.entries[id].seen_len == len {
                continue;
            }
            // Read before all else, so a change meanwhile shows in the next pass.
            let key = marks::key(len, &dir, self.entries.get(id));
            if fresh && new {
                started.get_or_insert_with(Instant::now);
            }
            let e = self.entries.entry(id.clone()).or_default();
            if skips && marks::same_rest(e, &key) {
                continue;
            }
            self.looked.insert(id.clone());
            if len < e.done.pos {
                *e = Entry::default(); // the log was replaced: start over, old text included
                if let Err(err) = reset(&mut self.db, id) {
                    return Err(self.recover(err));
                }
            }
            if len != e.seen_len
                && let Err(err) = fold_into(&mut self.db, id, &dir, e, len, !self.once)
            {
                return Err(self.recover(err));
            }
            let f = e.ahead.as_ref().unwrap_or(&e.done);
            let all = all.get_or_insert_with(procs::all);
            let mut live = fold::live(&f.fold, owner::state_in(&self.data, id, all), &dir, all);
            // Its agent started after this pass's snapshot: read again with one that has it.
            if (live.child).is_some_and(|c| !all.iter().any(|p| p.pid == c.pid)) {
                *all = procs::all();
                procs::reset_scope();
                live = fold::live(&f.fold, owner::state_in(&self.data, id, all), &dir, all);
            }
            let status = fold::status(&f.fold, &live);
            let (state, reason) = match &e.error {
                Some(_) => ("error".into(), Value::Null),
                None if fold::quiet(&f.fold, status["state"].as_str().unwrap_or("")) => {
                    ("idle".into(), Value::Null)
                }
                None => (status["state"].clone(), status["reason"].clone()),
            };
            if key.1 != e.marks.stamp {
                e.marks = Marks::read(&dir, key.1.clone());
                e.spec = None;
            }
            if key.2 != e.held.0 {
                e.held = (key.2, crate::peers::held::row(&self.data, id));
            }
            let auto = fold::switchable(&f.fold).is_some_and(|why| {
                crate::wants(&self.data, &f.fold.backend, why, f.fold.limit_on.as_deref())
            });
            let holds = crate::workers::holds(&self.data, id, &f.fold, live.child.is_some());
            let state_str = state.as_str().unwrap_or("");
            let worker = crate::workers::row(&dir, state_str, &f.fold);
            // A worker's mark says working as its row does, and one between turns whose queue, a
            // worker's result or another session's message sends next stays there, never quiet.
            let held = holds
                || worker["kind"] == "working"
                || bridge::wakes(&self.data, id, e, &f.fold, state_str, key.3.is_some())
                || !e.marks.queue.is_null()
                    && crate::queue::will_go(
                        &self.data,
                        id,
                        &json!({"holding": holds, "dealt": f.fold.dealt, "state": state}),
                    );
            let shell_bg = crate::tabs::terminal::shell::backgrounded(
                &self.data,
                id,
                &e.marks.queue["running"],
                all,
            );
            let mark = own_mark(
                fold::mark(&f.fold, &live, e.marks.seen, auto, held),
                e.error.is_some(),
                0,
                !shell_bg.is_empty(),
            );
            marks::sweep(&mut e.orphaned_since, &f.fold, &live, &dir);
            let works = e.error.is_none() && fold::works(&f.fold, &live);
            let shell_none = shell_bg.is_empty();
            e.spec = e.spec.take().or_else(|| core::load(&self.data, id).ok());
            let project = (e.spec.as_ref())
                .and_then(|s| projects::of(s, &self.projects.list, &mut self.roots));
            let title = e.marks.title.as_ref().unwrap_or(&e.title);
            let backend = match f.fold.backend.as_str() {
                "" => e.spec.as_ref().map_or("", |s| s.backend.as_str()),
                b => b,
            };
            let adapter = adapters::get(backend);
            let steer = adapter.is_some_and(|a| a.can().steer);
            let account = (f.fold.accounts.get(backend)).filter(|a| !core::gone(&self.data, a));
            let known =
                known.get_or_insert_with(|| crate::accounts::start::label_facts(&self.data));
            let login =
                adapter.and_then(|a| crate::accounts::session_label(&self.data, known, a, account));
            // What the next turn runs at, by the same rule send uses [D129, D166, D225].
            let held = (project.as_deref())
                .is_some_and(|p| crate::models::held_in(&self.projects.list, p));
            let sent = if f.fold.sent > 0 {
                f.fold.sent
            } else {
                e.spec.as_ref().map_or(0, |s| s.created)
            };
            let updated = updated.max(sent);
            let next = e
                .spec
                .as_ref()
                .map(|s| (s, adapters::get(crate::models::next_agent(s, &f.fold))));
            let (levels, level) = match next {
                Some((s, Some(a))) => (json!(a.can().levels), core::level(s, a, held)),
                _ => (json!([]), Ok(None)),
            };
            let run = e
                .spec
                .as_ref()
                .map(|s| core::as_run(s, &f.fold, backend, None));
            let mut row = json!({"id": id, "title": title, "pinned": e.marks.pinned, "touched": e.marks.at, "state": state, "reason": reason, "mark": mark,
                             "notice": (e.error.is_none() && worker.is_null()).then(|| fold::notice(&f.fold, state.as_str().unwrap_or(""))).flatten(), // a worker's reach its lead [plan D119]
                             "resets": f.fold.resets, "sent": sent, "finished": f.fold.finished, "backend": backend,
                             "updated": updated, "items": f.fold.items, "error": e.error, "works": works,
                             "switchable": fold::switchable(&f.fold), "account": account,
                             "project": project, "model": run.as_ref().and_then(|s| s.model.as_ref()),
                             "archived": e.marks.archived, "lifecycle": e.marks.lifecycle,
                             "effort": run.as_ref().and_then(|s| s.effort.as_ref()), "fast": run.as_ref().is_some_and(|s| s.fast), "picked": f.fold.picked, "setup_op": f.fold.setup_op,
                             "queue": e.marks.queue, "steer": steer, "prs": e.marks.prs, "pr": e.marks.pr,
                             // A turn whose host is gone has nothing left to stop or queue behind [D60].
                             "running": !f.fold.turn.is_none() && state != "undelivered" && !cut_off(&f.fold, &live, state.as_str().unwrap_or("")),
                             "levels": levels, "level": level.as_ref().ok(), "level_refused": level.as_ref().err(), "held": held,
                             "level_op": e.spec.as_ref().and_then(|s| s.level_op.as_ref()), "forkOf": e.spec.as_ref().and_then(|s| s.fork_of.as_ref()),
                             // Its last turn was the user's Stop: Send and the queue offer Resume [D373, D2004].
                             "resumable": fold::resumable(&f.fold, state.as_str().unwrap_or("")),
                             // Where it works: its worktree, else the project's folder; a chat's own scratch folder is none [D348, D2022].
                             "folder": e.spec.as_ref().map(|s| &s.cwd).filter(|cwd| Path::new(cwd) != core::session_dir(&self.data, id).join("scratch")),
                             "worker": worker,
                             "stalled": f.fold.last.as_ref().filter(|_| core::rebirth::stalled(&f.fold)).map(|l| &l["id"])}); // the turn the loop guard stopped: its line offers Continue [D144]
            row["account_label"] = login.into();
            row["ask"] = json!(f.fold.users_ask()); // the question or approval its card reads out
            row["quit"] = fold::quit(&f.fold, state.as_str().unwrap_or("")).into(); // that Stop was the app's quit: its rail offers Resume
            // A drag's place, till a later send moves it up.
            row["placed"] = json!(
                e.marks
                    .placed
                    .filter(|&(_, at)| at > sent)
                    .map(|(key, _)| key)
            );
            row["images"] = json!(f.fold.images); // a worker's images, which its parent's thread shows too [D289]
            // Waiting till its record moves on, or its sender is deleted: the thread's waiting bubbles.
            let waits = |m: &&Value| crate::peers::held::kept(&self.data, m);
            row["arriving"] = json!(e.held.1.iter().filter(waits).collect::<Vec<_>>());
            row["labels"] = e.marks.labels.clone(); // its labels [D3101, D3103]
            row["prWatch"] = e.marks.pr_watch.clone(); // what its PRs wake it for [D1027]
            row["archiveFailed"] = e.marks.archive_failed.clone(); // its archive's failure, for a toast [D32]
            row["plan"] = f.fold.plan.shown(); // its agent's to-do list and what it finished, the summary card's Plan [D144]
            row["woke"] = json!(fold::woke(&f.fold)); // woke itself after a Stop or Pause: stopped again [D95]
            row["woke_from"] = json!(f.fold.stop_from); // a lead's stop: the re-stop names it [C76]
            // Using the computer now: holding its lock, its turn running, not waiting on the user [D907, D957].
            row["computer"] = json!(
                row["running"] == true && state != "waiting_answer" && crate::computer::holds(id)
            );
            row["computerUse"] = crate::computer::shown(id); // running or queued, its app, window and step [D907]
            row["holding"] = holds.into(); // answered, its block open on its subagents or workers: a message waits or steers [D521]
            row["dealt"] = f.fold.dealt.into(); // when it last dealt with a worker's result: a held `!` command goes after [D48]
            row["unchecked"] = json!(f.fold.unchecked()); // its check gave no verdict: it asks, then back [D455]
            row["child"] = live.child.is_some().into(); // its agent's process is up: a finished worker's idle one is closed
            fold::background_row(&mut row, &dir, &live);
            if let Some(jobs) = row["background"].as_array_mut() {
                jobs.extend(shell_bg);
            }
            crate::overnight::row(&self.data, &mut row, &e.marks.overnight, f.fold.finished);
            // It holds its project's own folder: Local checkout can't start there again [D306].
            row["local"] = json!(core::share::holds_local(
                e.spec.as_ref(),
                &self.projects.list
            ));
            let opt = |key: &str| e.spec.as_ref().and_then(|s| s.opts.get(key));
            row["noteChat"] = json!(opt("note").is_some()); // in its note's tab, not the sidebar [D281]
            // The schedule whose run it is, while it's kept: a deleted one's are chats like any other.
            row["schedule"] =
                json!(opt("schedule").filter(|id| crate::schedules::kept(&self.data, id)));
            // It sets a schedule up, till that's saved: on the Scheduled page, never in its space.
            row["scheduling"] = json!(opt("scheduling").is_some());
            row["limits"] = json!(f.fold.limits); // its CLI's newest usage report, for the store [D2039]
            // A summary turn's end, which `finished` leaves out: the daemon's turn-end work sees it.
            let summary = (f.fold.last.as_ref()).filter(|l| l["origin"] == "summary");
            row["summarized"] = json!(summary.map(|l| &l["ts"]));
            row["context"] = json!(f.fold.context); // how full its context is; a rebirth due now below [D88, D108]
            // A cut's input lost before its CLI read it, or a summary turn whose host died: the new
            // host ends that one failed, never sent again, and the renewal goes ahead [rev 3 §2.2].
            let first = f.fold.turn.as_ref();
            let lost = (state == "undelivered"
                && first.is_some_and(|t| t.switch["why"] == "cut" || t.switch["quiet"] == true))
                || (first.is_some_and(|t| t.origin == "summary")
                    && cut_off(&f.fold, &live, state.as_str().unwrap_or("")));
            let due = e.spec.as_ref().and_then(|s| core::rebirth::due(s, &f.fold));
            row["rebirth"] = json!(due.or(lost.then_some("cut")));
            // Carried on by itself once its API answers [D339]; a death nobody chose has none [D58].
            let back = (state == "reconnecting").then(|| reason.clone());
            row["reconnect"] = json!(back.filter(Value::is_object).map(|mut r| {
                let a = adapters::get(r["backend"].as_str().unwrap_or(backend));
                r["host"] = json!(a.filter(|_| r["died"] != true).and_then(|a| a.api_host()));
                r
            }));
            // A chat at its usage limit carries on by itself at the reset, or says why not [C34, C54].
            row["reset"] = json!((e.spec.as_ref()).and_then(|s| {
                crate::accounts::reset::row(s, &f.fold, !row["worker"].is_null())
            }));
            // Being stopped for one, or its fresh conversation not yet under way: the composer says so [D112].
            // A cut for a model picked mid-turn is no rebirth [D124].
            let cut = f.fold.cut.as_deref().filter(|_| !f.fold.switched);
            // The user's Continue, till its fresh conversation starts.
            let last = f.fold.last.as_ref().filter(|_| f.fold.turn.is_none());
            let going = last.is_some_and(|l| f.fold.go_on.as_deref() == l["id"].as_str());
            // Its CLI compacting, asked or on its own, never past its host's death: what's queued waits for it [D31].
            row["compacting"] =
                json!(live.owner != Owner::Dead && core::rebirth::compacting(&f.fold));
            row["optimizing"] = json!(
                going
                    || f.fold.turn.as_ref().is_some_and(|t| cut == Some(&t.id)
                        || (!t.began
                            && t.switch["silent"] != true
                            && matches!(t.switch["why"].as_str(), Some("rebirth" | "cut"))))
                    || row["compacting"] == true
            );
            let mark = bridge::mark(&self.data, e, &f.fold, &mut row, hooks, mark);
            (row["mark"], e.own_mark) = (mark.into(), mark);
            let rests = at_rest(&f.fold, &live, shell_none, mark, &worker);
            e.asleep = rests && marks::asleep(&e.marks, &f.fold, &live, &worker);
            e.rest = rests.then_some(key);
            e.archived_settled = rests && e.marks.archived.is_some() && e.marks.lifecycle.is_null();
            if !dir.join("session.json").exists() {
                gone.push(id.clone());
                continue;
            }
            pending.insert(id.clone(), row);
            // The rest have no entry, so the next pass looks at them, at rest or not.
            if started.is_some_and(|t| t.elapsed() >= BUDGET) {
                self.behind = true;
                break;
            }
        }
        for id in &gone {
            self.entries.remove(id);
            self.rows.remove(id);
        }
        self.rollup.apply(
            &self.data,
            &self.entries,
            &mut self.rows,
            pending,
            &gone,
            &mut changed,
        );
        self.passes.moved |= !changed.is_empty() || !gone.is_empty() || catching || self.behind;
        if self.once {
            self.entries.clear();
        }
        if projects_changed || !gone.is_empty() {
            self.roots = projects::Roots::default();
        }
        if let Err(e) = store::write(&mut self.db, &changed, &gone) {
            return Err(self.recover(e));
        }
        Ok((changed, gone))
    }

    /// A write failed: carry on from what was stored, each session's fold with its text, so the
    /// next pass redoes the rest.
    fn recover(&mut self, e: rusqlite::Error) -> io::Error {
        match load(&self.db) {
            Ok(entries) => self.entries = entries,
            Err(e) => return db_err(e),
        }
        self.rows.clear();
        self.rollup.clear();
        db_err(e)
    }
}

/// `index [--cold]`: the index brought up to date, or built afresh.
pub fn rebuild(data: &Path, cold: bool) -> io::Result<Value> {
    let started = Instant::now();
    // The daemon keeps the index while it runs; a second writer would only fight it.
    let Some(_lock) = take_lock(&data.join("daemon.lock"))? else {
        return Err(io::Error::other(
            "the daemon is running and keeps the index",
        ));
    };
    let mut ix = Index::open(data, cold)?;
    ix.once = true;
    ix.sync(true)?;
    Ok(json!({"ok": true, "sessions": ix.rows.len(), "ms": started.elapsed().as_millis() as u64}))
}
