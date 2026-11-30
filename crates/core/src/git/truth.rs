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
        truth["restorable"] = (active && lands.as_ref().is_some_and(|l| l.branch.is_some())).into();
        return Ok(truth);
    }
    let checkout = checkout(data, target)?;
    let now = super::status(&checkout, stop)?;
    truth["branch"] = now.head["branch"].clone();
    truth["head"] = now.head["head"].clone();
    if now.head["branch"].is_null() && !now.head["head"].is_null() {
        truth["detached"] = String::from_utf8(read(
            &checkout.root,
            &["rev-parse", "--short", "HEAD"],
            stop,
        )?)
        .map_err(io::Error::other)?
        .trim()
        .into();
    }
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
        }
    }
    let at = remote.and_then(|r| sync::fetched_at(checkout, &r));
    Ok(json!({"name": name, "upstream": upstream, "behind": behind, "fetchedAtMs": at}))
}
