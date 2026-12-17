//! Operations on a whole session: archive, restore and delete [D35, D180, D181, D198]. Each runs
//! under the session's worktree lock and records its intent first, so one cut short finishes or
//! rolls back at the daemon's next start; while one is recorded, or the session is archived, it
//! takes no new work.

use crate::fold::{Fold, Live, Owner};
use crate::{
    Spec, adapters, check_id, data_of, projects, share, sweep as kill_left, worktrees, write_atomic,
};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::fs::File;
use std::path::{Path, PathBuf};
use std::{fs, io};

mod back;
mod begun;
mod branches;
mod hand;
mod litter;
mod sweep;
pub use back::restore;
pub use begun::{begin_delete, stopping, unbegin_delete};
pub use branches::Chosen;
use hand::hand_on;
pub use litter::{
    FREED, built, built_in, free_finished, freeable, left, may_take, own, reuse_built, tidy,
    unbuild, unbuilt,
};
pub(crate) use litter::{guarded, picks, takes};
pub use sweep::{archiving, cut, finish, sweep};
pub use worktrees::lost::Guard;

/// The operation under way (`op`: archive, restore or delete), the delete's branch choice, and
/// what a delete couldn't remove.
const INTENT: &str = "lifecycle.json";
/// When the session was archived (ms).
const ARCHIVED: &str = "archived";
/// A chat's worker archived with it: the chat's restore brings back only these.
const WITH: &str = "archived-with";
/// Why the last archive's second half failed (`at`, `error`) or left workers (`warning`), for its toast [D32].
pub const FAILED: &str = "archive-failed.json";

/// What says a worktree's setup ran: without them it runs again before the next turn [D263].
const SETUP: [&str; 6] = crate::worktrees::SCRIPT_FILES;

fn intent(dir: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(dir.join(INTENT)).ok()?).ok()
}

fn record(dir: &Path, intent: &Value) -> io::Result<()> {
    write_atomic(&dir.join(INTENT), &serde_json::to_vec(intent)?)
}

fn clear(dir: &Path, name: &str) -> io::Result<()> {
    match fs::remove_file(dir.join(name)) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Whether it was archived with its chat, and is still.
pub fn went_with(dir: &Path) -> bool {
    dir.join(WITH).exists() && (dir.join(ARCHIVED).exists() || archiving(dir))
}

/// When it was archived, and the operation recorded on it: what its row shows.
pub fn lifecycle(dir: &Path) -> (Option<u64>, Value) {
    let archived = fs::read_to_string(dir.join(ARCHIVED))
        .ok()
        .and_then(|s| s.trim().parse().ok());
    (archived, intent(dir).unwrap_or(Value::Null))
}

/// Why the session takes no new work now (a start, send or recover), if it doesn't.
pub fn closed(dir: &Path) -> Option<&'static str> {
    let unsettled = crate::rewind::pending(dir).then_some("A rewind of this chat hasn't finished.");
    let forking = (dir.join(crate::fork::FORKING).exists()).then_some("This fork isn't made yet.");
    retired(dir).or(unsettled).or(forking)
}

/// Why it can't have a host at all. A rewind cut short needs one to finish.
pub fn retired(dir: &Path) -> Option<&'static str> {
    match intent(dir).as_ref().and_then(|i| i["op"].as_str()) {
        Some("archive") => Some("This chat is being archived."),
        Some("restore") => Some("This chat is being restored."),
        Some(_) => Some("This chat is being deleted."),
        None => dir
            .join(ARCHIVED)
            .exists()
            .then_some("This chat is archived. Restore it to continue."),
    }
}

/// Held by a turn's start from this check until its turn is logged, and by Remove project around
/// its busy check, so a send that raced the marker is either seen as busy or refused here [D172].
/// The second lock keeps a turn from starting in a folder while a restore, or one of our own
/// changes to a shared folder, writes there; any folder, as an "Existing worktree" session shares
/// even a worktree [D1089].
pub fn fence(data: &Path, spec: &Spec) -> io::Result<(File, Option<crate::rewind::CheckoutLocks>)> {
    let lock = worktrees::lock(&spec.dir)?;
    let removing = projects::removing(data, spec).then_some("This project is being removed.");
    let leaving = crate::account::leaving(&spec.dir).then_some("This account is being removed.");
    if let Some(why) = closed(&spec.dir).or(removing).or(leaving) {
        return Err(io::Error::other(why));
    }
    let shared = crate::rewind::checkout_locks(data, spec, false)?;
    Ok((lock, Some(shared)))
}

/// Archives the session [D180]: `stop` ends its host (a running turn too, proposed), then its
/// work is committed to its branch, which restore undoes, and the worktree freed; a session with
/// none is only marked.
/// `with`: a chat's worker going with it, so the chat's restore brings this back.
/// What `guard` keeps stays in its worktree, archived all the same.
pub fn archive(
    spec: &Spec,
    with: bool,
    guard: Guard,
    stop: impl FnOnce() -> io::Result<()>,
) -> io::Result<()> {
    begin_archive(spec, with, guard)?;
    finish(spec, None, stop)
}

/// An archive's first half [D32]: recorded, so it shows archived at once and takes no new turn;
/// `finish` stops its host, keeps its work and frees its folder after. A restore before that calls
/// it off with its host never stopped: archive's Undo.
pub fn begin_archive(spec: &Spec, with: bool, guard: Guard) -> io::Result<()> {
    let _one = worktrees::lock(&spec.dir)?;
    if spec.dir.join(ARCHIVED).exists() {
        return Ok(());
    }
    // One that failed part-way, its folder half gone, is tried again: a new `at` is the daemon's cue.
    if archiving(&spec.dir) {
        if spec.dir.join(FAILED).exists() {
            let at = json!({"op": "archive", "guard": guard, "at": now_ms()});
            record(&spec.dir, &at)?;
            clear(&spec.dir, FAILED)?;
        }
        return Ok(());
    }
    // Set or cleared first: one left by an archive that failed never counts once archived alone.
    match with {
        true => write_atomic(&spec.dir.join(WITH), b"")?,
        false => clear(&spec.dir, WITH)?,
    }
    clear(&spec.dir, FAILED)?;
    // `at`: its row shows it archived since; the daemon that ran then finishes it, else the next start.
    // `archived` itself is written once it's done, so no sharer or worker counts it gone before.
    record(
        &spec.dir,
        &json!({"op": "archive", "guard": guard, "at": now_ms()}),
    )
}

/// An archive that couldn't go on with nothing gone: the session is as it was.
fn unbegun(dir: &Path, e: io::Error) -> io::Result<()> {
    clear(dir, INTENT)?;
    Err(e)
}

/// The archive recorded, from its stop on.
fn stopped(spec: &Spec, one: File, stop: impl FnOnce() -> io::Result<()>) -> io::Result<()> {
    // A host that won't exit may still be working in the worktree: nothing goes, nothing is left to finish.
    stop().or_else(|e| unbegun(&spec.dir, e))?;
    finish_archive(spec, one)
}

/// The other sessions in this one's folder, and the checkout lock held while there are any, so
/// none starts a turn or changes hands meanwhile [D1080]. The caller holds its own `lock`.
fn sharers(spec: &Spec) -> io::Result<(Vec<Spec>, Option<File>)> {
    let data = data_of(spec);
    let others = share::others(&data, spec);
    let held = (!others.is_empty())
        .then(|| crate::rewind::checkout_lock_for(&data, Path::new(&spec.cwd), true))
        .transpose()?;
    Ok((others, held))
}

/// Whose record holds the folder's worktree: this session's own, else another user's.
fn holder(spec: &Spec, others: &[Spec]) -> PathBuf {
    (others.iter())
        .find(|o| !worktrees::made(&spec.dir) && worktrees::made(&o.dir))
        .map_or(spec.dir.clone(), |o| o.dir.clone())
}

/// A claim's copy another session works in ("Existing worktree"), archived or not [D1080].
fn shared_claim(data: &Path, spec: &Spec, rec: &Path) -> bool {
    worktrees::folder(rec).is_some_and(|f| !share::in_folder(data, &f, Some(&spec.id)).is_empty())
}

fn finish_archive(spec: &Spec, one: File) -> io::Result<()> {
    let dir = &spec.dir;
    let (_locks, others, holder_dir, _held) = hand::lock_with_holder(spec, one)?;
    if !archiving(dir) {
        return Ok(());
    }
    worktrees::drain_copy(dir);
    if !crate::os::same_path(&holder_dir, dir) {
        worktrees::drain_copy(&holder_dir);
    }
    // None: an archive cut short by an older build.
    let guard = intent(dir).and_then(|i| serde_json::from_value(i["guard"].clone()).ok());
    let may = guarded(spec, guard.unwrap_or(Guard::Named));
    let holder = (!others.iter().any(|o| !o.dir.join(ARCHIVED).exists()))
        .then_some(holder_dir)
        .filter(|rec| may(rec));
    let data = data_of(spec);
    let mut went = false;
    let claims = crate::folder::claims(dir);
    let ours = |rec: &Path| !shared_claim(&data, spec, rec) && may(rec);
    // Every claim's work kept first: one that can't be leaves all in place.
    let kept = || {
        (claims.iter().filter(|(_, rec)| ours(rec))).try_for_each(|(_, rec)| {
            let _one = worktrees::lock(rec)?;
            worktrees::checkpoint(rec)
        })
    };
    // Git a daemon killed mid-checkpoint left at work there ends first [D32].
    let settled = || {
        let mine = claims.iter().map(|(_, rec)| rec).filter(|rec| ours(rec));
        (holder.iter().chain(mine)).try_for_each(|rec| worktrees::checkpoint::index_settled(rec))
    };
    // A process the session didn't start keeps running where the folder was: the user confirmed it [D47].
    let freed = crate::background::end_left(dir)
        .and_then(|()| settled())
        .and_then(|()| kept())
        .and_then(|()| holder.as_deref().map_or(Ok(()), worktrees::free_anyway))
        .and_then(|()| {
            claims.iter().try_for_each(|(_, rec)| {
                let _one = worktrees::lock(rec)?;
                if !ours(rec) {
                    return Ok(());
                }
                let was = worktrees::present(rec);
                let freed = worktrees::free_anyway(rec);
                went |= was && !worktrees::present(rec);
                freed
            })
        });
    match freed {
        Ok(()) => {
            litter::drop(spec, holder.as_deref());
            write_atomic(&dir.join(ARCHIVED), now_ms().to_string().as_bytes())?;
            clear(dir, INTENT)
        }
        // Nothing went yet: the session stays as it was. Half gone: the next start finishes it.
        Err(e) if !went && holder.as_deref().is_none_or(worktrees::present) => unbegun(dir, e),
        Err(e) => Err(e),
    }
}

/// Whether the session is busy, whatever its mark: a live host with a turn not yet ended
/// (waiting on you or stalled too) or background work, or a host that can't be told [D172].
pub fn busy(f: &Fold, live: &Live) -> bool {
    match live.owner {
        Owner::Frozen => true,
        Owner::Alive => !f.turn.is_none() || live.jobs > 0,
        Owner::Dead => false,
    }
}

/// Removes the session folder and every recorded path outside it, the branches too that `chosen`
/// says, or that all landed. Anything left keeps the folder and its record, so the daemon's next
/// start tries again with the same choice; the reply says what stayed.
pub fn delete(spec: &Spec, f: &Fold, chosen: &Chosen) -> Value {
    let dir = &spec.dir;
    let fail = |left: Vec<String>, swept: usize| {
        let _ = record(
            dir,
            &json!({"op": "delete", "drop_branch": chosen, "left": left}),
        );
        json!({"ok": false, "swept": swept, "removed": [], "left": left, "kept_branches": []})
    };
    let one = match worktrees::lock(dir) {
        Ok(one) => one,
        Err(_) if !dir.join("session.json").exists() => return gone(dir),
        Err(e) => return fail(vec![format!("{}: {e}", dir.display())], 0),
    };
    // Another delete got here first: what's gone is done [D35].
    if !dir.join("session.json").exists() {
        return gone(dir);
    }
    // A rewind can start after the caller settled it; keep its record recoverable [D35].
    if crate::rewind::pending(dir) {
        return json!({"ok": false, "swept": 0, "removed": [],
            "left": ["A rewind of this chat hasn't finished."], "kept_branches": []});
    }
    let mut cut = intent(dir)
        .filter(|i| i["op"] == "delete")
        .unwrap_or_default();
    cut["op"] = "delete".into();
    cut["drop_branch"] = json!(chosen);
    cut["stopping"] = false.into(); // Its host is stopped by now.
    let one = match record(dir, &cut).and_then(|()| hand_on(spec, &mut cut, one)) {
        Ok(one) => one,
        Err(e) => return fail(vec![format!("{}: {e}", dir.display())], 0),
    };
    if !dir.join("session.json").exists() {
        return gone(dir);
    }
    let swept = kill_left(f, dir);
    let alive = crate::background::end(dir, f, None, || ()).unwrap_or_default();
    if let Some(p) = alive.first() {
        return fail(vec![format!("process {} didn't stop", p.pid)], swept);
    }
    // Preserve transcripts too when a checkpoint fails: delete must remain retryable [D35].
    let deleted = worktrees::delete(dir, chosen.takes("")).and_then(|branch| {
        let claims = crate::folder::delete(dir, chosen)?;
        Ok(branch.into_iter().chain(claims).collect::<Vec<_>>())
    });
    let kept_branches = match deleted {
        Ok(kept) => kept,
        Err(e) => {
            return fail(
                vec![
                    format!("worktree: {e}"),
                    format!("{}: kept to try again", dir.display()),
                ],
                swept,
            );
        }
    };
    let (mut removed, mut left) = (vec![], vec![]);
    // Newest first, as ids mostly sort by time: a CLI may refuse a conversation whose fork remains.
    for (backend, account, id) in f.convs.iter().rev() {
        let Some(a) = adapters::get(backend) else {
            continue;
        };
        // Each conversation is cleaned where it lives: its account's home [D35, D51].
        let spec = &crate::account::as_cleanup(spec, f, backend, account);
        // The id came from the CLI's output: never let an odd one widen what gets deleted.
        if check_id(id).is_err() {
            left.push(format!(
                "{backend}: unusual resume id {id:?}, nothing removed"
            ));
            continue;
        }
        // A failed forget keeps its files: they're how a retry knows there's still something to do.
        if let Err(e) = a.forget(spec, id) {
            left.push(format!("{backend}: {e}"));
            continue;
        }
        for path in a.external(spec, id) {
            let gone = if path.is_dir() {
                crate::os::remove_tree(&path)
            } else {
                fs::remove_file(&path)
            };
            match gone {
                Ok(()) => removed.push(path.display().to_string()),
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => {
                    left.push(format!("{}: {e}", path.display()));
                }
            }
        }
        // Shared folders go only once empty: other sessions may still have files in them.
        for path in a.shared(spec) {
            if fs::remove_dir(&path).is_ok() {
                removed.push(path.display().to_string());
            }
        }
    }
    left.extend(crate::writer::forget(spec, f));
    // Wait for any background build copy (`copy.lock`) or rewind repack (`repack.lock`) to finish
    // so neither holds Windows handles open nor resurrects directories during removal.
    worktrees::drain_copy(dir);
    drain_lock(&dir.join("repack.lock"));
    for (_, rec) in crate::folder::claims(dir) {
        drain_lock(&rec.join("repack.lock"));
    }
    // Unregister any agent-created git worktrees inside `tmp/` before deleting `tmp/`.
    worktrees::prune::unregister_under(&crate::background::tmp(dir));
    // After the CLIs' own deletes, which run with it.
    if let Err(e) = crate::background::drop_temp(dir) {
        left.push(format!("{}: {e}", crate::background::tmp(dir).display()));
    }
    // Anything left keeps the folder: its log holds the ids a later delete tries again with.
    if !left.is_empty() {
        left.push(format!("{}: kept to try again", dir.display()));
        let mut reply = fail(left, swept);
        reply["removed"] = removed.into();
        reply["kept_branches"] = kept_branches.into();
        return reply;
    }
    match remove(spec, one) {
        Ok(()) => {
            crate::kept::evict(dir);
            crate::fold::evict_history(dir);
            removed.push(dir.display().to_string());
        }
        Err(e) => left.push(format!("{}: {e}", dir.display())),
    }
    json!({"ok": left.is_empty(), "swept": swept, "removed": removed, "left": left,
        "kept_branches": kept_branches})
}

/// Acquires and immediately releases an existing auxiliary lock file (if present) so an in-flight
/// background task (`share_built`, `rewind` repack) finishes before `dir` is removed.
fn drain_lock(path: &Path) {
    if path.exists()
        && let Ok(file) = fs::OpenOptions::new().write(true).open(path)
    {
        let _ = file.lock();
    }
}

/// A delete of a session already deleted, one with no `session.json`: what a removal cut short
/// left goes too, known by its intent or archive mark, so a worker still being made keeps its
/// folder; one kept for a worktree another uses stays [D35, D1080].
pub fn gone(dir: &Path) -> Value {
    let cut = [INTENT, ARCHIVED].iter().any(|f| dir.join(f).exists());
    let left: Vec<String> = match (cut && !dir.join(worktrees::RETAINED).exists())
        .then(|| crate::os::remove_tree(dir))
    {
        Some(Err(e)) if e.kind() != io::ErrorKind::NotFound => {
            vec![format!("{}: {e}", dir.display())]
        }
        _ => vec![],
    };
    json!({"ok": left.is_empty(), "swept": 0, "removed": [], "left": left, "kept_branches": []})
}

/// The session's folder goes, its record and intent last, so a file that won't go leaves a session
/// that deletes again; one still holding a worktree another uses keeps only that [D35, D1080].
/// Takes ownership of `one` (`worktree.lock`) so it is closed BEFORE removing `dir` on Windows.
fn remove(spec: &Spec, one: File) -> io::Result<()> {
    let dir = &spec.dir;
    let data = data_of(spec);
    // The worktrees in there others work in.
    let root = worktrees::folder(dir).unwrap_or_else(|| worktrees::path(&data, &spec.id));
    let others = match dir.join(worktrees::RETAINED).exists() {
        true => share::within(&data, &root, &spec.id),
        false => vec![],
    };
    let retained = !others.is_empty();
    if retained {
        share::prune(&share::key(&root), &others)?;
    }
    // Its lock stays held while cleaning siblings: a second delete waits on it, then finds it gone.
    let keep = [
        "session.json",
        INTENT,
        "worktree.lock",
        "worktree",
        worktrees::WORK_ROOT,
        worktrees::RETAINED,
    ];
    let keep = &keep[..if retained { 6 } else { 3 }];
    for entry in fs::read_dir(dir)?.flatten() {
        if keep.iter().any(|k| entry.file_name() == *k) {
            continue;
        }
        match entry.file_type()?.is_dir() {
            true => crate::os::trash_aside(&data, &entry.path())?,
            false => fs::remove_file(entry.path())?,
        }
    }
    fs::remove_file(dir.join("session.json"))?;
    // Release `worktree.lock` BEFORE moving/deleting `dir`, or Windows fails with ERROR_DIR_NOT_EMPTY.
    drop(one);
    match retained {
        true => clear(dir, INTENT),
        false => crate::os::trash_aside(&data, dir),
    }
}

/// The folders a session's agent leaves what it makes in: its own `tmp`, the browser's, the
/// simulator's and the computer's shots, and its checkout.
pub fn artifact_roots(data: &Path, id: &str) -> Vec<PathBuf> {
    let dir = crate::session_dir(data, id);
    let mut roots = vec![crate::background::tmp(&dir)];
    roots.extend(["simulator", "browser", "computer"].map(|d| dir.join(d)));
    roots.extend(crate::git::files_of(data, &crate::git::Target::Session(id)).map(|c| c.root));
    roots
}

/// The folder of `artifact_roots`, canonical, that holds `path` where `owner`'s agent or one of
/// its workers, any depth, made it; none for any other file.
pub fn artifact_root(data: &Path, owner: &str, path: &Path) -> Option<PathBuf> {
    let canonical = |p: &Path| brigadier_frames::canonical(p).ok();
    let real = canonical(path)?;
    let by = real.strip_prefix(canonical(&data.join("sessions"))?).ok()?;
    let by = by.components().next()?.as_os_str().to_str()?;
    let mut at = by.to_string();
    for _ in 0..8 {
        if at == owner {
            return (artifact_roots(data, by).iter())
                .filter_map(|d| canonical(d))
                .find(|d| real.starts_with(d));
        }
        let link = fs::read(crate::session_dir(data, &at).join("worker.json")).ok()?;
        let link: Value = serde_json::from_slice(&link).ok()?;
        at = link["parent"]
            .as_str()
            .filter(|p| check_id(p).is_ok())?
            .into();
    }
    None
}
