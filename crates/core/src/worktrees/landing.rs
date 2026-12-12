//! Land's part of a session's record [D1028, D1049]: its last landing into the base, which goes
//! wherever the record goes [D1082], and whether the branch still holds work that never landed.

use super::{GIT_SECS, command, git, has_branch, live, read, setup, write};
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
    let held = |base: String| git(repo, &["merge-base", "--is-ancestor", commit, &base]).is_ok();
    if !same || !base_ref(repo, base).is_some_and(held) {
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
    let repo = Path::new(&owned.repo);
    let Some(branch) = owned.branch.clone().filter(|b| has_branch(repo, b)) else {
        // One archive freed whose base no longer holds it, reset since: delete asks [D181].
        return Ok(owned.freed.as_ref().and_then(|f| f.unmerged(&owned)));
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
    let dirty = live(&owned).is_some_and(|p| status(p).map_or(true, |s| !s.is_empty()));
    let at = format!("refs/heads/{branch}");
    Ok((dirty || !in_base(repo, &owned.base, &at, owned.landing.as_ref())).then_some(branch))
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
    Ok(in_base(repo, &owned.base, &at, owned.landing.as_ref()))
}

fn oid(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// What a record's `base` names, in full, as git reads a short name as a tag first: one named in
/// full already, a branch, an archived session's that went as its own base holds it, a remote's,
/// one named past `refs/`, or a commit.
fn base_ref(repo: &Path, base: &str) -> Option<String> {
    (base.starts_with("refs/").then_some(""))
        .into_iter()
        .chain(["refs/heads/", super::freed::REFS, "refs/remotes/", "refs/"])
        .map(|at| format!("{at}{base}"))
        .find(|r| git(repo, &["rev-parse", "--verify", "--quiet", r]).is_ok())
        .or_else(|| oid(base).then(|| base.into()))
}

/// The ref `at` (a branch's, or a freed one's) is in `base`, or in the upstream its branch follows
/// (a PR merged there while the local branch is behind), by ancestry, a landing that still holds,
/// or the base holding all its changes.
pub(super) fn in_base(repo: &Path, base: &str, at: &str, landing: Option<&Landing>) -> bool {
    let local = format!("refs/heads/{base}");
    let up = git(repo, &["for-each-ref", "--format=%(upstream)", &local]).ok();
    (base_ref(repo, base).into_iter())
        .chain(up.filter(|u| !u.is_empty()))
        .any(|base| in_ref(repo, &base, at, landing))
}

fn in_ref(repo: &Path, base: &str, at: &str, landing: Option<&Landing>) -> bool {
    git(repo, &["merge-base", "--is-ancestor", at, base]).is_ok()
        || landing.is_some_and(|l| {
            git(repo, &["rev-parse", at]).is_ok_and(|tip| landed(repo, base, &tip, l))
        })
        || holds(repo, base, at)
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
/// can't answer. A merge driver of the repository's own (`merge=ours`) could drop the branch's side
/// without a conflict, so none is used: attributes are read from the empty tree, none from the
/// user's file, and one in `info/attributes`, which neither leaves out, naming a merge is no answer.
fn same_tree(
    repo: &Path,
    common: &Path,
    format: &str,
    [base, tip, tree]: [&str; 3],
) -> Option<bool> {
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
    merge.args(["merge-tree", "--write-tree", base, tip]);
    let out = setup::run(&mut merge, GIT_SECS).ok()?;
    match out.status.code() {
        Some(0) => Some(String::from_utf8_lossy(&out.stdout).lines().next() == Some(tree)),
        Some(1) => Some(false),
        _ => None,
    }
}
