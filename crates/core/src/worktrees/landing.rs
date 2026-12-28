//! Land's part of a session's record [D1028, D1049]: its last landing into the base, which goes
//! wherever the record goes [D1082], and whether the branch still holds work that never landed.

use super::{GIT_SECS, Owned, command, git, has_branch, live, read, write};
use brigadier_frames::system;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// A landing into the base [D1028, D1049]: the session's HEAD it landed and the commit that
/// landed it, so a squashed branch counts as landed while that commit is in the base and the
/// session hasn't changed since.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Landing {
    pub head: String,
    pub commit: String,
    pub style: String,
    pub at_ms: u64,
}

/// What Land reads of a session's record: its main checkout, base, branch and last landing.
pub struct Lands {
    pub repo: PathBuf,
    pub base: String,
    pub base_commit: String,
    pub branch: Option<String>,
    pub landing: Option<Landing>,
}

/// The session's record as Land reads it; none without a worktree.
pub fn lands(dir: &Path) -> io::Result<Option<Lands>> {
    Ok(read(dir)?.map(|o| Lands {
        repo: PathBuf::from(o.repo),
        base: o.base,
        base_commit: o.base_commit,
        branch: o.branch,
        landing: o.landing,
    }))
}

/// A host-verified merge is recorded only while the recorded branch, base and clean HEAD agree.
/// The caller holds the session's `lock`, then the checkout lock, in that order; the ordinary
/// landing/delete guards recheck it later.
pub fn external_landing(
    dir: &Path,
    branch: &str,
    base: &str,
    head: &str,
    commit: &str,
) -> io::Result<()> {
    if !oid(head) || !oid(commit) {
        return Ok(());
    }
    let Some(mut owned) = read(dir)? else {
        return Ok(());
    };
    if owned.branch.as_deref() != Some(branch) || owned.base != base {
        return Ok(());
    }
    let Some(path) = owned.path.as_deref().map(Path::new) else {
        return Ok(());
    };
    let same = super::branch::at(path)? == branch
        && git(path, &["rev-parse", "HEAD"])? == head
        && git(path, &["status", "--porcelain", "--untracked-files=all"])?.is_empty();
    let repo = Path::new(&owned.repo);
    let held = |base: &str| git(repo, &["merge-base", "--is-ancestor", commit, base]).is_ok();
    if !same || !base_refs(repo, base).iter().any(|b| held(b)) {
        return Ok(());
    }
    if owned
        .landing
        .as_ref()
        .is_some_and(|l| l.head == head && l.commit == commit)
    {
        return Ok(());
    }
    owned.landing = Some(Landing {
        head: head.into(),
        commit: commit.into(),
        style: "host".into(),
        at_ms: brigadier_frames::log::now_ms(),
    });
    write(dir, &owned)
}

/// Whether `landing` still holds: its commit is in the base, and the branch is still at the HEAD
/// it landed. Anything git can't answer counts as not landed, so delete asks [D181, D1049].
pub fn landed(repo: &Path, base: &str, tip: &str, landing: &Landing) -> bool {
    tip == landing.head
        && git(
            repo,
            &["merge-base", "--is-ancestor", &landing.commit, base],
        )
        .is_ok()
}

/// The session's branch when it holds work its base doesn't, uncommitted changes included: the
/// delete confirm names it [D181]. A check git can't answer counts as unlanded, so it asks. A
/// folder chat's claimed repos' too, each as `<repo> <branch>` [D494].
pub fn unlanded(dir: &Path) -> io::Result<Option<String>> {
    let mut all: Vec<String> = own_unlanded(dir)?.into_iter().collect();
    for (name, rec) in crate::folder::claims(dir) {
        all.extend(own_unlanded(&rec)?.map(|b| format!("{name} {b}")));
    }
    Ok((!all.is_empty()).then(|| all.join(", ")))
}

/// The same of one record: the session's own, or a claim's.
pub fn own_unlanded(dir: &Path) -> io::Result<Option<String>> {
    let Some(owned) = read(dir)? else {
        return Ok(None);
    };
    let mut all: Vec<String> = on_unlanded(&owned).into_iter().collect();
    all.extend(super::adopt::unlanded(&owned));
    Ok((!all.is_empty()).then(|| all.join(", ")))
}

fn on_unlanded(owned: &Owned) -> Option<String> {
    let repo = Path::new(&owned.repo);
    let Some(branch) = owned.branch.clone().filter(|b| has_branch(repo, b)) else {
        // One archive freed whose base no longer holds it, reset since: delete asks [D181].
        return owned.freed.as_ref().and_then(|f| f.unmerged(owned));
    };
    // What the checkpoint would take.
    let status = |p: &Path| {
        let held = super::inner::held(p)?;
        let args = ["status", "--porcelain", "--untracked-files=all", "--"].into_iter();
        git(
            p,
            &args
                .chain(held.iter().map(String::as_str))
                .collect::<Vec<_>>(),
        )
    };
    let dirty = live(owned).is_some_and(|p| status(p).map_or(true, |s| !s.is_empty()));
    let at = format!("refs/heads/{branch}");
    (dirty
        || !in_base(
            repo,
            &owned.base,
            &owned.base_commit,
            &at,
            owned.landing.as_ref(),
        ))
    .then_some(branch)
}

/// Whether the session's commits are all in its base, its uncommitted files aside: "Merged into
/// ‹base›" [D97]. True without a branch; a check git can't answer counts as not merged. A folder
/// chat's claimed repos must all be merged too [D494].
pub fn merged(dir: &Path) -> io::Result<bool> {
    for (_, rec) in crate::folder::claims(dir) {
        if !own_merged(&rec)? {
            return Ok(false);
        }
    }
    own_merged(dir)
}

fn own_merged(dir: &Path) -> io::Result<bool> {
    let Some(owned) = read(dir)? else {
        return Ok(true);
    };
    let repo = Path::new(&owned.repo);
    let Some(b) = owned.branch.clone().filter(|b| has_branch(repo, b)) else {
        // One an archive tucked away, merged or not.
        return Ok(owned
            .freed
            .as_ref()
            .is_none_or(|f| f.unmerged(&owned).is_none()));
    };
    let at = format!("refs/heads/{b}");
    Ok(in_base(
        repo,
        &owned.base,
        &owned.base_commit,
        &at,
        owned.landing.as_ref(),
    ))
}

pub(super) fn oid(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn push_unique(refs: &mut Vec<String>, r: String) {
    if !refs.contains(&r) {
        refs.push(r);
    }
}

/// Adds the upstream of local branch `full` (e.g. `refs/heads/main` -> `refs/remotes/origin/main`),
/// so commits merged on the remote count even before local `base` is pulled.
fn add_upstream(repo: &Path, full: &str, refs: &mut Vec<String>) {
    let Some(short) = full.strip_prefix("refs/heads/") else {
        return;
    };
    let up = git(
        repo,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            "--symbolic-full-name",
            &format!("{full}@{{upstream}}"),
        ],
    )
    .ok()
    .filter(|r| !r.is_empty());
    if let Some(up) = up {
        push_unique(refs, up);
    } else {
        let origin = format!("refs/remotes/origin/{short}");
        if git(repo, &["rev-parse", "--verify", "--quiet", &origin]).is_ok() {
            push_unique(refs, origin);
        }
    }
}

/// Every ref that represents `base`: the resolved ref itself (`refs/heads/`, freed, remote,
/// `refs/`, or OID), plus its upstream tracking branch when `base` is a local branch.
pub(super) fn base_refs(repo: &Path, base: &str) -> Vec<String> {
    let mut refs = vec![];
    let found = (base.starts_with("refs/").then_some(""))
        .into_iter()
        .chain(["refs/heads/", super::freed::REFS, "refs/remotes/", "refs/"])
        .map(|at| format!("{at}{base}"))
        .find(|r| git(repo, &["rev-parse", "--verify", "--quiet", r]).is_ok())
        .or_else(|| oid(base).then(|| base.into()));
    if let Some(r) = found {
        add_upstream(repo, &r, &mut refs);
        refs.insert(0, r);
    }
    refs
}

/// Fallback when a recorded `base` branch (e.g. a deleted lead branch) no longer exists: the
/// repository's default remote branch and the main checkout's current branch (with its upstream).
fn default_base_refs(repo: &Path) -> Vec<String> {
    let mut refs = vec![];
    if let Ok(remote_head) = git(
        repo,
        &["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"],
    ) {
        if let Some(short) = remote_head.strip_prefix("refs/remotes/origin/") {
            let local = format!("refs/heads/{short}");
            if git(repo, &["rev-parse", "--verify", "--quiet", &local]).is_ok() {
                push_unique(&mut refs, local);
            }
        }
        if git(repo, &["rev-parse", "--verify", "--quiet", &remote_head]).is_ok() {
            push_unique(&mut refs, remote_head);
        }
    }
    if let Ok(head) = git(repo, &["symbolic-ref", "--quiet", "HEAD"])
        && git(repo, &["rev-parse", "--verify", "--quiet", &head]).is_ok()
    {
        push_unique(&mut refs, head.clone());
        add_upstream(repo, &head, &mut refs);
    }
    refs
}

/// The base commit holding `at` (a branch's, or a freed one's), when `at` has no commits past
/// `base_commit` or is in `base` (or its upstream, or the default branch when `base` is gone)
/// by ancestry, a landing that still holds, or the base holding all its changes.
pub(super) fn in_base_at(
    repo: &Path,
    base: &str,
    base_commit: &str,
    at: &str,
    landing: Option<&Landing>,
) -> Option<String> {
    // Zero commits made on this branch beyond where it started.
    if oid(base_commit) && git(repo, &["merge-base", "--is-ancestor", at, base_commit]).is_ok() {
        return Some(base_commit.to_string());
    }
    let mut refs = base_refs(repo, base);
    if refs.is_empty() {
        refs = default_base_refs(repo);
    }
    let tip = landing.and_then(|_| git(repo, &["rev-parse", at]).ok());
    for b in refs {
        let held = git(repo, &["merge-base", "--is-ancestor", at, &b]).is_ok()
            || landing.is_some_and(|l| tip.as_deref().is_some_and(|t| landed(repo, &b, t, l)))
            || holds(repo, &b, at);
        if held {
            return Some(git(repo, &["rev-parse", &format!("{b}^{{commit}}")]).unwrap_or(b));
        }
    }
    None
}

/// The ref `at` (a branch's, or a freed one's) is in `base`, by ancestry, a landing that still
/// holds, or the base holding all its changes.
pub(super) fn in_base(
    repo: &Path,
    base: &str,
    base_commit: &str,
    at: &str,
    landing: Option<&Landing>,
) -> bool {
    in_base_at(repo, base, base_commit, at, landing).is_some()
}

/// Whether `base` already holds all of `at`'s changes, however they got there (a squash, rebase or
/// cherry-picks done outside Brigadier): merging it in changes nothing. Equal patches alone aren't
/// enough: a clean merge that still changes the base brings back work it lacks (one it reverted,
/// or a merge commit's own). A conflict, or anything git can't answer, counts as not held
/// [D181, D1049]. An answer is kept by both commits and the repository's shallow boundary.
fn holds(repo: &Path, base: &str, at: &str) -> bool {
    type Key = (String, String, String);
    static KEPT: Mutex<Option<HashMap<Key, bool>>> = Mutex::new(None);
    let (b, t) = (format!("{base}^{{commit}}"), format!("{at}^{{commit}}"));
    let tree = format!("{base}^{{tree}}");
    let args = [
        "rev-parse",
        "--git-common-dir",
        "--show-object-format",
        &b,
        &t,
        &tree,
    ];
    let Ok(ids) = git(repo, &args) else {
        return false;
    };
    let [common, format, b, t, tree] = ids.lines().collect::<Vec<_>>()[..] else {
        return false;
    };
    // A fetch that deepens or shallows history moves the merge base under the same commits.
    let shallow = std::fs::read_to_string(repo.join(common).join("shallow")).unwrap_or_default();
    let key = (b.to_string(), t.to_string(), shallow);
    let kept = || KEPT.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(&held) = kept().as_ref().and_then(|k| k.get(&key)) {
        return held;
    }
    // One git couldn't answer is asked again next time.
    let Some(held) = same_tree(repo, &repo.join(common), format, [b, t, tree]) else {
        return false;
    };
    let mut kept = kept();
    let kept = kept.get_or_insert_with(HashMap::new);
    if kept.len() >= 1024 {
        kept.clear();
    }
    kept.insert(key, held);
    held
}

/// Whether merging `tip` into `base` leaves the base's own tree; a conflict is no. None when git
/// can't answer.
fn same_tree(
    repo: &Path,
    common: &Path,
    format: &str,
    [base, tip, tree]: [&str; 3],
) -> Option<bool> {
    protected(repo, common, format, base, tip).map(|m| m.is_ok_and(|t| t == tree))
}

/// The merge of `tip` into `base` in `repo`, worked out in memory: its tree, or its conflicted
/// paths. None when git can't answer safely, as `protected`.
pub fn merge_tree(repo: &Path, base: &str, tip: &str) -> Option<Result<String, Vec<String>>> {
    let ids = git(
        repo,
        &["rev-parse", "--git-common-dir", "--show-object-format"],
    )
    .ok()?;
    let [common, format] = ids.lines().collect::<Vec<_>>()[..] else {
        return None;
    };
    protected(repo, &repo.join(common), format, base, tip)
}

/// The same, given `repo`'s common git folder and object format. A merge driver of the
/// repository's own (`merge=ours`) could drop the branch's side without a conflict, so none is
/// used: attributes are read from the empty tree, none from the user's file, and one in
/// `info/attributes`, which neither leaves out, naming a merge is no answer.
fn protected(
    repo: &Path,
    common: &Path,
    format: &str,
    base: &str,
    tip: &str,
) -> Option<Result<String, Vec<String>>> {
    let own = std::fs::read_to_string(common.join("info/attributes"));
    if own.is_ok_and(|a| a.contains("merge")) {
        return None;
    }
    let empty = match format {
        "sha256" => "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321",
        _ => "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
    };
    let mut merge = command(repo);
    // `--attr-source` is git 2.40's; an older one refuses it, which is no answer.
    merge.args([
        "-c",
        "core.attributesFile=/dev/null",
        // The driver of a path no attribute names; the user's may be `ours` too.
        "-c",
        "merge.default=text",
        &format!("--attr-source={empty}"),
    ]);
    merge.args(["merge-tree", "--write-tree", "--name-only", "--no-messages"]);
    merge.args([base, tip]);
    let out = system::run(&mut merge, GIT_SECS).ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut lines = text.lines().filter(|l| !l.is_empty());
    let tree = lines.next()?.to_string();
    match out.status.code() {
        Some(0) => Some(Ok(tree)),
        Some(1) => {
            let paths: std::collections::BTreeSet<&str> = lines.collect();
            Some(Err(paths.into_iter().map(String::from).collect()))
        }
        _ => None,
    }
}
