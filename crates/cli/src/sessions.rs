//! Archive, restore and delete [D35, D180, D181, D198]: the session's host stops first, then
//! core does the work under the session's lock. Each answers the folder's time after its marks,
//! so the row that shows it has `touched` as late. Remove project runs the same delete on each
//! of its sessions [D172, D179].
//! A job a turn left running is stopped here too, alone [D105].

use crate::{arg, flag, has, index, owner, workers};
use brigadier_core::{
    self as core, fold, projects, session,
    session::{Chosen, Guard},
};
use brigadier_frames::procs;
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::Path;

mod audit;
pub(crate) mod freed;
mod jobs;
pub(crate) mod servers;
pub(crate) use jobs::{end as end_jobs, quit};

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let id = arg(args, 1)?;
    if args[0] == "delete" && has(args, "--check") {
        return check_delete(data, &args[1..]);
    }
    let spec = match core::load(data, id) {
        // One already deleted, by another delete, has nothing to check or remove.
        Err(e) if e.kind() == io::ErrorKind::NotFound && args[0] == "delete" => {
            return Ok(session::gone(&core::session_dir(data, id)));
        }
        spec => spec?,
    };
    match args[0].as_str() {
        // The hand-off a renewal would send now, from the same records.
        "audit" if has(args, "--handoff") => {
            let f = core::fold(&spec.dir, true)?.fold;
            let last = f.last.clone().unwrap_or_default();
            let note = core::handoff::renewal(&spec, &f, "rebirth", &last, "")?;
            crate::heard(io::Write::write_all(&mut io::stdout(), note.as_bytes()))?;
            return Ok(Value::Null);
        }
        "audit" => return audit::run(&spec, args),
        // Settled first too: an archived session gets no host to settle with.
        "archive" if has(args, "--check") => return Ok(check(data, &args[1..])),
        // Every id given, each loaded first so an unknown one refuses before any is archived.
        "archive" => {
            let ids = args[1..].iter().filter(|a| !a.starts_with("--"));
            let specs: Vec<_> = ids
                .map(|id| core::load(data, id).map(|s| (id, s)))
                .collect::<io::Result<_>>()?;
            // The workers whose losses its confirm named (`--named=<id>,…`).
            let named = (args.iter().find_map(|a| a.strip_prefix("--named="))).map(|n| {
                n.split(',')
                    .filter(|w| !w.is_empty())
                    .map(String::from)
                    .collect()
            });
            // Archived without a confirm (`--lossless`): what freeing its folder would lose keeps the folder.
            let guard = match has(args, "--lossless") {
                true => Guard::Lossless,
                false => Guard::Named,
            };
            // Each shows archived now; the daemon keeps its work and frees its folder after [D32].
            for (id, spec) in specs {
                archive(data, id, &spec, false, named.clone(), guard)?;
            }
        }
        // A worker's is its chat's: it went with that, and comes back with it.
        "restore" => {
            let root = freed::lead(data, id).map(|(_, root)| core::load(data, &root));
            let root = root.transpose()?.unwrap_or(spec);
            let failed = freed::restore(data, &root)?;
            if !failed.is_empty() {
                let failed = failed.join("; ");
                return Err(io::Error::other(format!(
                    "restored, but not all that went with it: {failed}"
                )));
            }
        }
        // `jobs <id> history`: everything that ran in the background, its workers' too, each with
        // its worker's name, newest first [D200].
        "jobs" if arg(args, 2)? == "history" => {
            let all = procs::all();
            let runs = |dir: &Path| {
                let f = core::fold(dir, true)?;
                let left = fold::live(&f.fold, fold::Owner::Alive, dir, &all).left;
                Ok::<_, io::Error>(fold::history(dir, &left))
            };
            let mut history = runs(&spec.dir)?;
            for r in workers::below(data, id) {
                let dir = core::session_dir(data, &r.wid);
                if dir.join(fold::HISTORY).exists() {
                    history.extend(runs(&dir)?.into_iter().map(|mut run| {
                        run["owner"] = r.title.clone().into();
                        run
                    }));
                }
            }
            history.sort_by_key(|run| std::cmp::Reverse(run["startedAt"].as_u64()));
            return Ok(json!({"ok": true, "history": history}));
        }
        // `jobs <id> servers`: the local servers its steps printed, while a job its turns left runs, and
        // its terminals, while their shell runs [D508, D315].
        "jobs" if arg(args, 2)? == "servers" => {
            let f = core::fold(&spec.dir, true)?;
            let left = fold::live(&f.fold, fold::Owner::Alive, &spec.dir, &procs::all()).left;
            let shells = crate::tabs::terminal::printed(data, id);
            let servers = servers::of(&spec.dir, !left.is_empty(), shells);
            return Ok(json!({"ok": true, "servers": servers}));
        }
        // `jobs <id> stop <pid> <start_us> [--copy <data>]`: one process tree its turns left running, or a
        // test copy's every one [D105].
        "jobs" => {
            let f = core::fold(&spec.dir, true)?;
            let num = |i| arg(args, i)?.parse().map_err(io::Error::other);
            let (pid, start_us) = (num(3)? as i32, num(4)?);
            let copy = flag(args, "--copy").map(Path::new);
            return jobs::stop(data, &spec, &f.fold, pid, start_us, copy);
        }
        // Its terminals go too, also those of one cut short before [repo D35].
        _ => {
            // A folder chat's, each repository's as chosen.
            let repos = args.windows(2).filter(|w| w[0] == "--delete-in");
            let repos: Vec<String> = repos.map(|w| w[1].clone()).collect();
            let chosen = match repos.is_empty() {
                true => Chosen::All(flag(args, "--branch") == Some("delete")),
                false => Chosen::In(repos),
            };
            let done = workers::delete(data, id, &chosen);
            crate::tabs::terminal::sweep(data);
            return done;
        }
    }
    crate::tabs::terminal::sweep(data);
    Ok(json!({"ok": true, "at": index::touched(&core::session_dir(data, id))}))
}

/// What delete's confirm says: which of every id given, its whole worker family's with each [D3017],
/// has an agent working, which delete stops. What else goes isn't listed: a branch with work that never
/// landed is kept [D181], and delete's own guards still refuse. One already deleted has nothing to check.
fn check_delete(data: &Path, args: &[String]) -> io::Result<Value> {
    let mut ids: Vec<String> = vec![];
    for id in args.iter().filter(|a| !a.starts_with("--")) {
        match core::load(data, id) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            spec => spec?,
        };
        let family = workers::below(data, id).into_iter().map(|r| r.wid);
        for id in [id.clone()].into_iter().chain(family) {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
    }
    let all = procs::all();
    let at_work = core::at_once(&ids, |s| workers::at_work(data, s, &all));
    let running: Vec<&String> = ids
        .iter()
        .zip(at_work)
        .filter(|(_, w)| *w)
        .map(|(s, _)| s)
        .collect();
    Ok(json!({"ok": true, "running": running}))
}

/// What archive's confirm says first [D1197]: which of `ids` has an agent working, stopped by it, and
/// what each folder they free together loses (`archive <id>… --check`).
fn check(data: &Path, ids: &[String]) -> Value {
    let ids: Vec<String> = (ids.iter().filter(|a| !a.starts_with("--")).cloned()).collect();
    let all = procs::all();
    let at_work = core::at_once(&ids, |s| workers::at_work(data, s, &all));
    let running: Vec<&String> = ids
        .iter()
        .zip(at_work)
        .filter(|(_, w)| *w)
        .map(|(s, _)| s)
        .collect();
    // Their finished workers' folders go too.
    let mut gone = ids.clone();
    let mut named = vec![];
    for w in ids.iter().flat_map(|id| freed::finished(data, id, &all)) {
        if !gone.contains(&w) {
            gone.push(w.clone());
            named.push(w);
        }
    }
    let lost = core::worktrees::lost::losses(data, &gone, false);
    // Archive gets `named` back: only their losses were asked about.
    json!({"ok": true, "running": running, "lost": lost, "named": named})
}

/// Those an archive takes with their chat: ones that exist, not archived, with no archive,
/// restore or delete recorded, so a delete left unfinished keeps its record [D35].
fn unarchived(dir: &Path) -> bool {
    dir.join("session.json").exists() && matches!(session::lifecycle(dir), (None, Value::Null))
}

/// One session's archive, its first half: what a rewind or Replace all cut short settles first,
/// then core marks it archived, all it waits for. `freed::finish` does the rest off the caller's
/// way after Undo's grace: the night ends, its host stops, its work is kept and folder freed, its
/// tab groups go [D32]. `with`: a chat's worker going with it.
fn archive(
    data: &Path,
    id: &str,
    spec: &core::Spec,
    with: bool,
    named: Option<Vec<String>>,
    guard: Guard,
) -> io::Result<()> {
    let _family = workers::family_lock(data, id)?;
    freed::name(data, id, named)?;
    crate::agent::new::settle(data, id)?;
    crate::rewind::settled(data, spec)
        .and_then(|()| core::git::recover::settled(data, id))
        .and_then(|()| session::begin_archive(spec, with, guard))
}

/// Nothing is ended before its host is reached or proven gone, so one that runs but can't be
/// reached leaves all as it was. A Stop that left something running is answered too: its host
/// exits only once nothing of its own runs, else the release fails, its terminals untouched.
fn stop(data: &Path, id: &str, by: &str) -> io::Result<()> {
    let unowned = match owner::call(data, id, json!({"op": "stop", "by": by})) {
        Ok(_) => None,
        Err(e) => Some(owner::unowned(data, id, &e)?),
    };
    // First: the host waits for whoever still holds its agent's output.
    core::background::end_left(&core::session_dir(data, id))?;
    drop(unowned);
    owner::release(data, id)?;
    // Its terminals before its folder is checkpointed or removed: none writes into it then.
    crate::tabs::terminal::stop_all(data, id);
    Ok(())
}

/// One session's delete: its host stops, then core deletes it, recording its intent first. One
/// whose folder went meanwhile, by another delete, is done [D35].
pub(crate) fn delete(data: &Path, id: &str, drop: &Chosen, by: &str) -> io::Result<Value> {
    let dir = core::session_dir(data, id);
    match delete_one(data, id, drop, by) {
        Err(e) if e.kind() == io::ErrorKind::NotFound && !dir.join("session.json").exists() => {
            Ok(session::gone(&dir))
        }
        done => done,
    }
}

fn delete_one(data: &Path, id: &str, drop: &Chosen, by: &str) -> io::Result<Value> {
    let spec = core::load(data, id)?;
    // A rewind cut short finishes or rolls back first, or its unheard conversation leaks [D35].
    crate::rewind::settled(data, &spec)?;
    // A Replace all cut short too: its record goes with the folder.
    core::git::recover::settled(data, id)?;
    // Its notes are its project's: one still waiting to move keeps the session until it has [D916].
    crate::attach::note::settle(data);
    if crate::attach::note::holds(&spec.dir) {
        return Err(io::Error::other(
            "a note of this session waits for its chat to stop before it moves to the project; try again then",
        ));
    }
    // Marked first: its row goes at once, and a crash during the stop goes on at the next start.
    let begun = session::begin_delete(&spec.dir, drop)?;
    if let Err(e) = stop(data, id, by) {
        if begun {
            session::unbegin_delete(&spec.dir)?;
        }
        return Err(e);
    }
    let f = core::fold(&spec.dir, false)?;
    crate::attach::sweep_home(data);
    let lead = crate::workers::link(data, id).map(|l| l.parent);
    let reply = session::delete(&spec, &f.fold, drop);
    if let Some(lead) = lead.filter(|_| reply["ok"] == true) {
        crate::relay::mockup::deleted(data, &lead, id);
    }
    if reply["ok"] == true {
        crate::workers::prune_reviews(data);
    }
    Ok(reply)
}

/// Whether a session is busy, by core's one test [D172]. One that can't be read isn't: its
/// delete then says why.
pub(crate) fn busy(data: &Path, id: &str, all: &[procs::Proc]) -> bool {
    let dir = core::session_dir(data, id);
    // Waits out a turn start that passed its check before the marker (`session::fence`).
    let Ok(_fence) = core::worktrees::lock(&dir) else {
        return true;
    };
    working(data, id, all)
}

/// Whether a session is busy, taking no lock of its own: for a check under the checkout lock,
/// which a turn start holds until its turn is logged (`session::fence`).
pub(crate) fn working(data: &Path, id: &str, all: &[procs::Proc]) -> bool {
    let dir = core::session_dir(data, id);
    core::fold(&dir, true).is_ok_and(|f| {
        let live = fold::live(&f.fold, owner::state(data, id), &dir, all);
        session::busy(&f.fold, &live)
    })
}

/// How long Remove project's preview counts its worktrees' bytes: past it, the count so far stands,
/// said as "over", so the dialog opens at once on a big repository.
const SIZE_FOR: std::time::Duration = std::time::Duration::from_millis(300);

/// Bytes a folder takes on disk, its links not followed, and whether `by` cut the count short.
fn size(path: &Path, by: std::time::Instant) -> (u64, bool) {
    let mut stack = vec![path.to_path_buf()];
    let mut total = 0;
    while let Some(next) = stack.pop() {
        if std::time::Instant::now() > by {
            return (total, true);
        }
        let Ok(meta) = fs::symlink_metadata(&next) else {
            continue;
        };
        total += brigadier_core::os::disk_bytes(&next, &meta);
        if meta.is_dir() {
            stack.extend(
                fs::read_dir(&next)
                    .into_iter()
                    .flatten()
                    .flatten()
                    .map(|e| e.path()),
            );
        }
    }
    (total, false)
}

/// `projects remove <id> [--check]` (PROPOSED flag and replies) [D172, D179, D181]. `--check` is
/// the old dialog's preview: the sessions (and which are busy), their worktrees and size, merged
/// branches, and each branch with work that never landed. Without it, each session goes through
/// 1v's delete, which keeps a branch with such work; the record goes once none is left. Anything
/// left keeps the record (PROPOSED): a recorded delete retries at the next start, and Remove can
/// run again.
pub fn remove_project(data: &Path, args: &[String]) -> io::Result<Value> {
    let id = arg(args, 2)?;
    let project = projects::get(data, id)?;
    let ids = projects::sessions(data, id)?;
    let all = procs::all();
    // Its notes go with it, their side chats first; a working chat holds it as a session does [D920 D922].
    let notes = crate::attach::note::folder(data, Some(id));
    let chats = crate::attach::note::chats_in(&notes);
    let chats_busy = |all: &[procs::Proc]| -> Vec<&String> {
        chats.iter().filter(|c| busy(data, c, all)).collect()
    };
    if has(args, "--check") {
        // Each read is a few git processes: run side by side (16 at a time), the preview takes about
        // one session's time instead of their sum, so the dialog can open with it [D463].
        let all = &all;
        let by = std::time::Instant::now() + SIZE_FOR;
        let (facts, lost) = std::thread::scope(|t| {
            let lost = t.spawn(|| core::worktrees::lost::losses(data, &ids, true));
            let mut facts = vec![];
            for chunk in ids.chunks(16) {
                let each: Vec<_> = (chunk.iter())
                    .map(|s| {
                        t.spawn(move || -> io::Result<_> {
                            let dir = core::session_dir(data, s);
                            // A folder chat's claimed copies are all in its own folder [D494].
                            let has = core::worktrees::present(&dir)
                                || !core::folder::claims(&dir).is_empty();
                            let bytes = has.then(|| size(&core::worktrees::path(data, s), by));
                            let unlanded = core::worktrees::unlanded(&dir)?;
                            let merged =
                                unlanded.is_none() && core::worktrees::branch(&dir)?.is_some();
                            Ok((bytes, unlanded, merged, busy(data, s, all)))
                        })
                    })
                    .collect();
                facts.extend(each.into_iter().map(|h| h.join().expect("check thread")));
            }
            (facts, lost.join().expect("check thread"))
        });
        let (mut worktrees, mut bytes, mut over, mut merged, mut branches, mut working) =
            (0, 0, false, 0, vec![], vec![]);
        for (s, fact) in ids.iter().zip(facts) {
            let (size, unlanded, landed, busy) = fact?;
            if let Some((size, cut)) = size {
                worktrees += 1;
                bytes += size;
                over |= cut;
            }
            if let Some(branch) = unlanded {
                branches.push(json!({"id": s, "branch": branch}));
            }
            merged += landed as usize;
            if busy {
                working.push(s);
            }
        }
        // A working note chat holds it too, so the dialog says so as Remove would [D922].
        working.extend(chats_busy(all));
        let count = (fs::read_dir(&notes).into_iter().flatten().flatten())
            .filter(|e| e.path().extension().is_some_and(|x| x == "md"))
            .count();
        return Ok(
            json!({"ok": true, "sessions": ids, "working": working, "notes": count,
            "worktrees": worktrees, "bytes": bytes, "over": over, "merged": merged, "branches": branches,
            "removing": project.removing, "lost": lost}),
        );
    }
    // Settling needs a host, which is refused once the project is marked as being removed.
    for s in &ids {
        core::load(data, s)
            .and_then(|spec| crate::rewind::settled(data, &spec))
            .map_err(|e| io::Error::other(format!("{s}: {e}")))?;
    }
    // New work in it is refused from here on; busy is checked again under that [D172].
    projects::set_removing(data, id, true)?;
    let all = procs::all();
    let working = ids.iter().filter(|s| busy(data, s, &all)).count() + chats_busy(&all).len();
    if working > 0 {
        projects::set_removing(data, id, false)?;
        return Err(io::Error::other(format!(
            "{working} of its sessions {} working. Stop {} or let {} finish first.",
            if working == 1 { "is" } else { "are" },
            if working == 1 { "it" } else { "them" },
            if working == 1 { "it" } else { "them" },
        )));
    }
    // Each delete stops a host and commits and takes away a worktree, a few hundred ms: run side by
    // side, 16 at a time, as --check's reads [D463]. Sessions that share a folder or claim one hand
    // it on between them [D1080], so those go one by one once the rest are done.
    let alone = |s: &String| {
        core::load(data, s).is_ok_and(|spec| {
            Path::new(&spec.cwd) == core::worktrees::path(data, s)
                && core::share::others(data, &spec).is_empty()
                && core::folder::claims(&spec.dir).is_empty()
        })
    };
    let (apart, after): (Vec<&String>, Vec<&String>) = ids.iter().partition(|s| alone(s));
    let one = |s: &String| delete(data, s, &Chosen::All(false), "remove");
    let mut done = vec![];
    std::thread::scope(|t| {
        for chunk in apart.chunks(16) {
            let each: Vec<_> = (chunk.iter())
                .map(|&s| (s, t.spawn(move || one(s))))
                .collect();
            done.extend(
                each.into_iter()
                    .map(|(s, h)| (s, h.join().expect("remove thread"))),
            );
        }
    });
    done.extend(after.into_iter().map(|s| (s, one(s))));
    let (mut kept, mut left) = (vec![], vec![]);
    for (s, reply) in done {
        match reply {
            Ok(reply) => {
                kept.extend(
                    reply["kept_branches"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .cloned(),
                );
                left.extend(reply["left"].as_array().into_iter().flatten().cloned());
            }
            // Nothing recorded yet, so nothing retries on its own.
            Err(e) => left.push(format!("{s}: {e}. Run Remove again.").into()),
        }
    }
    if left.is_empty()
        && let Err(e) = crate::attach::note::drop_chats(data, &notes)
    {
        left.push(format!("a note's chat: {e}. Run Remove again.").into());
    }
    if left.is_empty() {
        // The CLIs' own trust entries go back first; a failed one keeps its record and the
        // project, so Remove again retries it [D35, D166].
        match core::trust::restore(data, id).and_then(|()| projects::remove(data, id)) {
            Ok(()) => {
                // Each adapter's own empty per-project folders (Claude's memory, its project
                // folder), by the main checkout's path, not any session's worktree [D212].
                let spec = core::Spec {
                    cwd: project.folder.clone(),
                    ..Default::default()
                };
                for a in core::adapters::all() {
                    for dir in a.shared(&spec) {
                        let _ = fs::remove_dir(&dir);
                    }
                }
                return Ok(json!({"ok": true, "repo": project.folder, "kept_branches": kept}));
            }
            Err(e) => left.push(e.to_string().into()),
        }
    }
    projects::set_removing(data, id, false)?;
    Ok(json!({"ok": false, "repo": project.folder, "kept_branches": kept, "left": left}))
}
