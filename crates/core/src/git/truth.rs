//! Checkout facts, including a missing session worktree [D1187]. No branch moves on a read; a
//! recorded branch that's gone is replaced in the record by the one checked out (`worktrees::adopt::heal`).

use super::{Checkout, Target, checkout, folder, read, sync};
use crate::{load, share, worktrees};
use serde_json::{Value, json};
use std::io;
use std::path::Path;
use std::sync::atomic::AtomicBool;

/// Facts survive a missing worktree; a missing folder of the user's is an ordinary read error.
pub fn state(data: &Path, target: &Target, stop: &AtomicBool) -> io::Result<Value> {
    let mut active = true;
    let holder = match target {
        Target::Session(id) => {
            crate::check_id(id)?;
            let spec = load(data, id)?;
            active = crate::session::closed(&spec.dir).is_none();
            share::holder(data, &spec).map(|s| s.dir)
        }
        Target::Repo(id, repo) => Some(crate::folder::record_of(data, id, repo)?),
        Target::Project(_) => None,
    };
    let lands = holder
        .as_ref()
        .map(|dir| worktrees::lands(dir))
        .transpose()?
        .flatten();
    let path = folder(data, target)?;
    let missing = match std::fs::symlink_metadata(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound && lands.is_some() => true,
        Err(e) => return Err(e),
        Ok(_) => false,
    };
    let mut truth = json!({"missing": missing, "restorable": false, "branch": null,
        "head": null, "detached": null, "recordedBranch": lands.as_ref().and_then(|l| l.branch.as_ref()),
        "mismatch": false, "recordedExists": false, "base": null});
    if missing {
        truth["freed"] = (holder.as_ref())
            .is_some_and(|d| d.join(crate::session::FREED).exists())
            .into();
        // A finished worker's branch, tucked away with its folder, comes back with it.
        let branch = lands.as_ref().is_some_and(|l| l.branch.is_some()) || truth["freed"] == true;
        truth["restorable"] = (active && branch).into();
        return Ok(truth);
    }
    let checkout = checkout(data, target)?;
    let _shared = super::lock(&checkout, false, stop)?;
    let branch = read(
        &checkout.root,
        &["symbolic-ref", "--quiet", "--short", "HEAD"],
        stop,
    )
    .ok()
    .map(|out| String::from_utf8_lossy(&out).trim().to_string())
    .filter(|s| !s.is_empty());
    let head = read(
        &checkout.root,
        &["rev-parse", "-q", "--verify", "HEAD"],
        stop,
    )
    .ok()
    .map(|out| String::from_utf8_lossy(&out).trim().to_string())
    .filter(|s| !s.is_empty());
    truth["branch"] = branch.clone().into();
    truth["head"] = head.clone().into();
    if branch.is_none() && head.is_some() {
        truth["detached"] = String::from_utf8_lossy(&read(
            &checkout.root,
            &["rev-parse", "--short", "HEAD"],
            stop,
        )?)
        .trim()
        .into();
    }
    drop(_shared);
    let mut mismatch = truth["branch"].is_string()
        && truth["recordedBranch"].is_string()
        && truth["branch"] != truth["recordedBranch"];
    // A recorded branch gone from the repository gives way to the one it's on: a record, no branch move.
    if mismatch
        && matches!(target, Target::Session(_))
        && let Some(dir) = &holder
        && worktrees::adopt::heal(dir)?
    {
        truth["recordedBranch"] = truth["branch"].clone();
        mismatch = false;
    }
    truth["mismatch"] = mismatch.into();
    // Switch back shows only while the recorded branch is there.
    truth["recordedExists"] = (mismatch
        && (holder.as_ref()).is_some_and(|d| worktrees::branch(d).is_ok_and(|b| b.is_some())))
    .into();
    if let Some(lands) = lands {
        truth["base"] = base(&checkout, &lands.base, stop)?;
    }
    Ok(truth)
}

/// The base's own upstream, behind count and its remote's last successful fetch [D1193].
pub fn base(checkout: &Checkout, name: &str, stop: &AtomicBool) -> io::Result<Value> {
    let out = read(
        &checkout.root,
        &[
            "for-each-ref",
            "--format=%(refname)%00%(upstream:short)%00%(upstream:remotename)",
            &format!("refs/heads/{name}"),
            &format!("refs/remotes/{name}"),
        ],
        stop,
    )?;
    let text = String::from_utf8_lossy(&out);
    let mut upstream = None;
    let mut remote = None;
    let mut behind = None;
    for line in text.lines() {
        let parts: Vec<_> = line.split('\0').collect();
        let [full, up, from] = parts.as_slice() else {
            continue;
        };
        if *full == format!("refs/heads/{name}") && !up.is_empty() {
            upstream = Some((*up).to_string());
            remote = Some((*from).to_string()).filter(|r| r != ".");
            let count = read(
                &checkout.root,
                &["rev-list", "--count", &format!("{name}..{up}")],
                stop,
            )
            .ok();
            behind = count.and_then(|out| String::from_utf8_lossy(&out).trim().parse::<u64>().ok());
        } else if *full == format!("refs/remotes/{name}") {
            upstream = Some(name.to_string());
            let remotes = read(&checkout.root, &["remote"], stop)?;
            remote = String::from_utf8_lossy(&remotes)
                .lines()
                .filter(|r| name.starts_with(&format!("{r}/")))
                .max_by_key(|r| r.len())
                .map(String::from);
            let count = read(
                &checkout.root,
                &["rev-list", "--count", &format!("HEAD..refs/remotes/{name}")],
                stop,
            )
            .ok();
            behind = count.and_then(|out| String::from_utf8_lossy(&out).trim().parse::<u64>().ok());
        }
    }
    let at = remote.and_then(|r| sync::fetched_at(checkout, &r));
    Ok(json!({"name": name, "upstream": upstream, "behind": behind, "fetchedAtMs": at}))
}

/// Detects in-progress merge, rebase, cherry-pick, or revert state from `git_dir` marker files.
pub(super) fn op_state(git_dir: &Path) -> (Value, Value) {
    let first = |p: std::path::PathBuf| {
        std::fs::read_to_string(p)
            .ok()
            .and_then(|s| s.lines().next().map(|l| l.trim().to_string()))
            .filter(|s| !s.is_empty())
    };
    let short = |s: String| s.chars().take(7).collect::<String>();
    let rebasing = [git_dir.join("rebase-merge"), git_dir.join("rebase-apply")]
        .into_iter()
        .find(|d| d.is_dir())
        .map(|d| {
            let branch = first(d.join("head-name"))
                .map(|b| b.strip_prefix("refs/heads/").unwrap_or(&b).to_string())
                .unwrap_or_default();
            let onto = first(d.join("onto")).map(short).unwrap_or_default();
            let step = first(d.join("msgnum")).or_else(|| first(d.join("next")));
            let end = first(d.join("end")).or_else(|| first(d.join("last")));
            let message = match (step, end) {
                (Some(s), Some(e)) => format!("Rebasing ({s}/{e})"),
                _ => "Rebasing".into(),
            };
            json!({"branch": branch, "onto": onto, "message": message})
        })
        .unwrap_or(Value::Null);
    let merging = [
        ("MERGE_HEAD", "Merging"),
        ("CHERRY_PICK_HEAD", "Cherry-picking"),
        ("REVERT_HEAD", "Reverting"),
    ]
    .into_iter()
    .find_map(|(file, label)| {
        let incoming = short(first(git_dir.join(file))?);
        let message = first(git_dir.join("MERGE_MSG")).unwrap_or_else(|| label.into());
        Some(json!({"incoming": incoming, "message": message}))
    })
    .unwrap_or(Value::Null);
    (merging, rebasing)
}
