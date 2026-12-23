//! What an archive takes beyond the worktree: build output, throwaway files, and branches their base
//! holds. One routine and one set of guards for the archive, the daemon's start and Free up space.
//! Best effort: what won't go waits for the daemon's next start, or delete.

use super::{ARCHIVED, SETUP, clear, hand, lifecycle, shared_claim};
use crate::worktrees::{
    self,
    lost::{self, Guard},
};
use crate::{Spec, adapters, check_id, data_of, projects, share};
use brigadier_frames::procs;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::{fs, io};

/// The project's include rules, which a restore copies by into each of its worktrees.
pub(crate) fn picks(data: &Path, spec: &Spec) -> Vec<String> {
    (spec.project.as_deref())
        .and_then(|id| projects::get(data, id).ok())
        .map(|p| p.include)
        .unwrap_or_default()
}

/// Whether `guard` lets a worktree of `spec`'s be freed.
pub(crate) fn guarded(spec: &Spec, guard: Guard) -> impl Fn(&Path) -> bool {
    let picks = picks(&data_of(spec), spec);
    move |rec| lost::may_go(rec, &picks, guard)
}

/// The folders a delete takes that its agents work in, besides what is shared: its own folder and
/// `tmp`, and what each CLI keeps for it elsewhere.
pub(crate) fn takes(spec: &Spec) -> Vec<PathBuf> {
    let cwd = PathBuf::from(&spec.cwd);
    let mut all = vec![crate::background::tmp(&spec.dir)];
    all.extend(cwd.starts_with(&spec.dir).then_some(cwd));
    if let Ok(f) = crate::fold(&spec.dir, true) {
        for (backend, account, id) in &f.fold.convs {
            let a = adapters::get(backend).filter(|_| check_id(id).is_ok());
            let spec = crate::account::as_cleanup(spec, &f.fold, backend, account);
            all.extend(a.into_iter().flat_map(|a| a.external(&spec, id)));
        }
    }
    all
}

/// Its worktrees in place, its own and its claims', by record: those no other session needs.
pub fn own(data: &Path, spec: &Spec) -> Vec<PathBuf> {
    let others = share::others(data, spec);
    let alone = others.iter().all(|o| o.dir.join(ARCHIVED).exists());
    let claims = crate::folder::claims(&spec.dir).into_iter();
    let claims = claims
        .map(|(_, rec)| rec)
        .filter(|r| !shared_claim(data, spec, r));
    (alone.then(|| spec.dir.clone()).into_iter().chain(claims))
        .filter(|rec| worktrees::present(rec))
        .collect()
}

/// Whether nothing is lost if all its worktrees go: each holds only what is made again or git has,
/// its work merged. One another needs, or git can't answer for, stays.
pub fn may_take(data: &Path, spec: &Spec) -> bool {
    let may = guarded(spec, Guard::Lossless);
    matches!(worktrees::unlanded(&spec.dir), Ok(None)) && own(data, spec).iter().all(|rec| may(rec))
}

/// Whether an archived session still has a worktree, a branch or throwaway files.
pub fn left(data: &Path, spec: &Spec) -> bool {
    let claims = crate::folder::claims(&spec.dir).into_iter();
    crate::background::tmp(&spec.dir).exists()
        || !own(data, spec).is_empty()
        || (claims.map(|(_, rec)| rec).chain([spec.dir.clone()]))
            .any(|rec| !matches!(worktrees::branch(&rec), Ok(None)))
}

/// Marks a worktree a finished worker gave up: its next message, terminal or review brings it back.
pub const FREED: &str = "freed-done";

/// Frees a finished worker's or scheduled run's worktree when that loses nothing and commits nothing
/// for it: its work merged, its folder as git has it, no session but it in there. Its branch is
/// tucked away, best effort (a run's with no commit of its own goes outright), and comes back with
/// the folder; the record stays. Whether it went. The caller holds `lock`.
pub fn free_finished(data: &Path, spec: &Spec) -> io::Result<bool> {
    if !freeable(data, spec) {
        return Ok(false);
    }
    fs::write(spec.dir.join(FREED), b"")?;
    match worktrees::free(&spec.dir) {
        Ok(()) => {
            if let Err(e) = worktrees::shed(&spec.dir, spec.opts.contains_key("schedule")) {
                eprintln!("{}: {e}", spec.dir.display());
            }
            Ok(true)
        }
        Err(e) => {
            let _ = fs::remove_file(spec.dir.join(FREED));
            Err(e)
        }
    }
}

/// Whether `free_finished` may free it, or a new worker take it [D15]: its work merged, its folder
/// as git has it, no session but it in there.
pub fn freeable(data: &Path, spec: &Spec) -> bool {
    let clean = (worktrees::command(Path::new(&spec.cwd)))
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args(["status", "--porcelain", "--untracked-files=all"])
        .output()
        .is_ok_and(|o| o.status.success() && o.stdout.is_empty());
    clean && own(data, spec) == [spec.dir.clone()] && may_take(data, spec)
}

/// Takes them. The caller holds `lock`; `freed`: whose record held its folder, if it went.
pub(super) fn drop(spec: &Spec, freed: Option<&Path>) {
    let dir = &spec.dir;
    // Of what a guard kept.
    let gone = built(&data_of(spec), spec).and_then(|all| match all.is_empty() {
        true => Ok(()),
        false => unbuild(spec, &all),
    });
    if let Err(e) = gone.and_then(|()| unbuilt(dir)) {
        eprintln!("{}: {e}", dir.display());
    }
    for copy in copies(dir) {
        match drop_copy(dir, &copy) {
            Ok(kept) if kept.is_empty() => {}
            Ok(kept) => eprintln!("{}: kept {}", copy.display(), kept.join(", ")),
            Err(e) => eprintln!("{}: {e}", copy.display()),
        }
    }
    // A repository in there may hold work of its own.
    if !lost::repo_inside(&crate::background::tmp(dir), &[]) {
        let _ = crate::background::drop_temp(dir);
    }
    if let Ok(f) = crate::fold(dir, true) {
        for (backend, account, id) in &f.fold.convs {
            let Some(a) = adapters::get(backend).filter(|_| check_id(id).is_ok()) else {
                continue;
            };
            for path in a.scratch(
                &crate::account::as_cleanup(spec, &f.fold, backend, account),
                id,
            ) {
                if lost::repo_inside(&path, &[]) {
                    continue;
                }
                let _ = crate::os::remove_tree(&path);
                // The project's, once empty.
                let _ = path.parent().map(fs::remove_dir);
            }
        }
    }
    let mut shed = |rec: &Path| {
        if let Err(e) = worktrees::shed(rec, false) {
            eprintln!("{}: {e}", rec.display());
        }
    };
    freed.into_iter().for_each(&mut shed);
    for (_, rec) in crate::folder::claims(dir) {
        if let Ok(_one) = worktrees::lock(&rec) {
            shed(&rec);
        }
    }
}

/// The data folders of the test copies `brigadier preview` ran for the session at `dir`: a start
/// leaves its lock beside each.
pub fn copies(dir: &Path) -> Vec<PathBuf> {
    let at = crate::background::tmp(dir).join("previews");
    (fs::read_dir(at).into_iter().flatten().flatten())
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "data"))
        .filter(|p| p.with_extension("lock").exists())
        .collect()
}

/// Deletes `copy`, the data folder of a test copy the session at `dir` ran. What still runs on it
/// ends first; its sessions' worktrees go as a delete takes them, unregistered from their
/// repository. Branches with work that never landed stay [D35]: those. Work git can't save keeps it.
pub fn drop_copy(dir: &Path, copy: &Path) -> io::Result<Vec<String>> {
    let real = match brigadier_frames::canonical(copy) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
        real => real?,
    };
    // Never through a link out of the session's own `tmp`.
    let previews = brigadier_frames::canonical(dir)?
        .join("tmp")
        .join("previews");
    if !(real.parent()).is_some_and(|up| crate::os::same_path(up, &previews)) {
        return Err(io::Error::other(format!(
            "{} isn't in its session's tmp, so it stays",
            real.display()
        )));
    }
    end_copy(&real)?;
    let sessions: Vec<PathBuf> = (fs::read_dir(real.join("sessions")).into_iter())
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .map(|e| e.path())
        .collect();
    let (mut kept, mut left, mut recs) = (vec![], vec![], vec![]);
    for session in &sessions {
        for inner in copies(session) {
            match drop_copy(session, &inner) {
                Ok(more) => kept.extend(more),
                Err(e) => left.push(e.to_string()),
            }
        }
        let claims = crate::folder::claims(session).into_iter().map(|(_, r)| r);
        for rec in claims.chain([session.clone()]) {
            // A copy seeded from another data folder names that one's worktrees: not ours to take.
            if worktrees::folder(&rec).is_some_and(|f| crate::os::path_starts_with(&f, &real)) {
                let branch = worktrees::branch(&rec).ok().flatten();
                recs.push((worktrees::base(&rec), branch, rec));
            }
        }
    }
    // Each before the one whose branch it started from, which says whether its work landed.
    while !recs.is_empty() {
        let based = |b: &Option<String>| b.is_some() && recs.iter().any(|(base, ..)| base == b);
        let next = recs.iter().position(|(_, b, _)| !based(b)).unwrap_or(0);
        let (_, _, rec) = recs.swap_remove(next);
        match worktrees::lock(&rec).and_then(|_one| worktrees::delete(&rec, false)) {
            Ok(branch) => kept.extend(branch),
            Err(e) => left.push(format!("{}: {e}", rec.display())),
        }
    }
    if !left.is_empty() {
        return Err(io::Error::other(left.join("; ")));
    }
    // Those its agents made themselves.
    sessions
        .iter()
        .for_each(|s| worktrees::prune::unregister_under(s));
    for adapter in crate::adapters::all() {
        adapter.uninstall(&real)?;
    }
    crate::os::remove_tree(&real).map(|()| kept)
}

/// Ends what still runs on a test copy's data folder, its hosts and their agents, but never the
/// caller or what it runs under.
fn end_copy(copy: &Path) -> io::Result<()> {
    for round in 0.. {
        let all = procs::all();
        let mut callers = vec![std::process::id() as i32];
        while let Some(p) = (all.iter()).find(|p| p.pid == callers[callers.len() - 1])
            && !callers.contains(&p.ppid)
        {
            callers.push(p.ppid);
        }
        let tree: Vec<(i32, u64)> = (all.iter())
            .filter(|p| !p.zombie && !callers.contains(&p.pid) && crate::fold::in_copy(p, copy))
            .flat_map(|p| [*p].into_iter().chain(procs::descendants(&all, p.pid)))
            .map(|p| (p.pid, p.start_us))
            .collect();
        match tree.first() {
            None => break,
            Some((pid, _)) if round == 3 => {
                return Err(io::Error::other(format!("process {pid} didn't stop")));
            }
            Some(_) => crate::fold::end(&tree, std::time::Duration::from_secs(3)),
        }
    }
    Ok(())
}

/// The same for one archived before: its branch may have gone in since, or what worked from it gone;
/// and any worktree still in place that no unarchived session shares, its work kept on its branch,
/// what git ignores gone with it.
pub fn tidy(spec: &Spec) -> io::Result<()> {
    let (_locks, others, holder_dir, _held) =
        hand::lock_with_holder(spec, worktrees::lock(&spec.dir)?)?;
    if !matches!(lifecycle(&spec.dir), (Some(_), Value::Null)) {
        return Ok(());
    }
    let data = data_of(spec);
    for rec in own(&data, spec) {
        // The session's own is locked already.
        let _claim = (rec != spec.dir)
            .then(|| worktrees::lock(&rec))
            .transpose()?;
        worktrees::free(&rec)?;
    }
    let gone = others.iter().all(|o| lifecycle(&o.dir).0.is_some());
    drop(spec, gone.then_some(holder_dir).as_deref());
    Ok(())
}

/// What its worktrees would lose as a finished worker's: the build output that makes itself again.
pub fn built(data: &Path, spec: &Spec) -> io::Result<Vec<PathBuf>> {
    built_in(data, spec, &own(data, spec))
}

/// A reviewer's worktree starts with its author's build output on one source snapshot
/// (`lost::reuse_built`), locking both sessions in deterministic canonical order so concurrent
/// calls cannot AB/BA or self-deadlock [D30].
pub fn reuse_built(data: &Path, from: &Spec, to: &Spec) -> io::Result<usize> {
    if crate::os::same_path(&from.dir, &to.dir) {
        return Ok(0);
    }
    let _locks = hand::lock_pair(&from.dir, &to.dir)?;
    if !to.dir.join("session.json").exists() {
        return Ok(0);
    }
    lost::reuse_built(&from.dir, &to.dir, &picks(data, to))
}

/// The same of the worktrees in `recs`, shared ones too.
pub fn built_in(data: &Path, spec: &Spec, recs: &[PathBuf]) -> io::Result<Vec<PathBuf>> {
    let picks = picks(data, spec);
    let mut all = vec![];
    for rec in recs {
        all.extend(lost::rebuilt(rec, &picks)?);
    }
    Ok(all)
}

/// Where that waits for its removal: an archive or a delete takes it too. Never through a link the
/// agent put in its place, which would take the removal out of the session.
fn trash(dir: &Path) -> io::Result<PathBuf> {
    let tmp = crate::background::tmp(dir);
    let to = tmp.join(".built");
    match tmp.is_symlink() || to.is_symlink() {
        true => Err(io::Error::other(format!("{} is a link", tmp.display()))),
        false => Ok(to),
    }
}

/// Takes it out of the way, so its removal holds nothing up, and has setup run again before the next
/// turn. The caller holds `lock`.
pub fn unbuild(spec: &Spec, built: &[PathBuf]) -> io::Result<()> {
    for name in SETUP {
        clear(&spec.dir, name)?;
    }
    let to = trash(&spec.dir)?;
    fs::create_dir_all(&to)?;
    let named = super::now_ms();
    for (i, path) in built.iter().enumerate() {
        crate::os::trash::rename_with_retry(path, &to.join(format!("{named}-{i}")))?;
    }
    Ok(())
}

/// Removes what it took out, one cut short too.
pub fn unbuilt(dir: &Path) -> io::Result<()> {
    let t = trash(dir)?;
    if let Some(data) = dir.parent().and_then(Path::parent) {
        return crate::os::trash_aside(data, &t);
    }
    match crate::os::remove_tree(&t) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}
