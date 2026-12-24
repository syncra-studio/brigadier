//! `brigadier source <id> review last` and `review-file last <before> <after> <path> [<from>]`:
//! Review's Last turn [D1000, D1035, D1192], or a finished night's with `night:<since>-<at>` for `last`,
//! a folder chat's in all its repos, or an earlier turn's with `turn:<first>[/<last>]`;
//! and the brief every review carries, risky files and the session's last test or build run
//! [D1188, D1213].

use super::arg;
use brigadier_core::folder;
use brigadier_core::git::{self, Target, branch, last, risk};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// A night's scope, from when it began to when it ended (ms).
fn night(scope: &str) -> Option<u64> {
    let (since, _) = scope.strip_prefix("night:")?.split_once('-')?;
    since.parse().ok()
}

/// One turn's scope, `turn:<first>[/<last>]`: the first and last of the turns its block took.
fn turn(scope: &str) -> Option<(&str, &str)> {
    let ids = scope.strip_prefix("turn:")?;
    Some(ids.split_once('/').unwrap_or((ids, ids)))
}

/// Whether another session works in this folder: what it changes is in the diff too [D1078]. The
/// agent that tries a night's result changes nothing.
fn shared(data: &Path, id: &str, checkout: &git::Checkout) -> bool {
    let works = |other: &String| other != id && !crate::overnight::tries(data, other);
    branch::sharing(data, checkout).iter().any(works)
}

/// A review with nothing to compare, and why; `plain`: its folder is in no git repository, so it
/// has no branch, base or pull request either.
pub(super) fn none(scope: &str, why: &str, plain: bool) -> Value {
    json!({"ok": true, "review": {"scope": scope, "base": null, "files": [], "insertions": 0,
                                  "deletions": 0, "none": why, "plain": plain}})
}

/// Last turn's two moves, a night's the same; None for every other.
pub(super) fn route(data: &Path, args: &[String]) -> io::Result<Option<Value>> {
    let (target, at) = super::git::target(args)?;
    let word = |i: usize| args.get(at + i).map(String::as_str);
    let scope = word(1).unwrap_or_default();
    let since = night(scope);
    let one = turn(scope);
    if (scope != "last" && since.is_none() && one.is_none())
        || !matches!(word(0), Some("review" | "review-file"))
    {
        return Ok(None);
    }
    let none = |why: &str| Ok(Some(none(scope, why, false)));
    let id = match target {
        Target::Session(id) => id,
        // A folder chat's night is of all its repos, whichever its card has picked.
        Target::Repo(id, _) if since.is_some() => id,
        // A claimed repo's turns aren't listed: Branch and Uncommitted show its work [D494].
        Target::Repo(..) => return none("noSnapshot"),
        Target::Project(_) => return none("noProject"),
    };
    let spec = brigadier_core::load(data, id)?;
    if spec.project.is_none() {
        let plain = git::checkout(data, &target).is_err_and(|e| git::not_repo(&e));
        return Ok(Some(self::none(scope, "noProject", plain)));
    }
    if let Some(since) = since.filter(|_| folder::chat(&spec)) {
        let nights = match last::night(&spec, None, scope, since) {
            Ok(nights) => nights,
            Err(why) => return none(why),
        };
        if word(0) == Some("review-file") {
            let from = word(5).filter(|w| *w != "-");
            let contents = last::night_file(&nights, arg(args, at + 4)?, from)?;
            return Ok(Some(json!({"ok": true, "contents": contents})));
        }
        let mut review = last::list(&nights)?;
        review["shared"] = (folder::claims(&spec.dir).iter())
            .filter_map(|(name, _)| git::checkout(data, &Target::Repo(id, name)).ok())
            .any(|c| shared(data, id, &c))
            .into();
        let f = brigadier_core::fold(&spec.dir, true)?.fold;
        let cwd =
            brigadier_frames::canonical(&spec.cwd).unwrap_or_else(|_| spec.cwd.clone().into());
        risk::brief(&mut review, f.runs.last.as_ref(), &cwd, &cwd);
        return Ok(Some(json!({"ok": true, "review": review})));
    }
    let checkout = match git::checkout(data, &target) {
        Err(e) if git::not_repo(&e) => return Ok(Some(self::none(scope, "notGit", true))),
        found => found?,
    };
    if word(0) == Some("review-file") {
        let trees = (arg(args, at + 2)?, arg(args, at + 3)?);
        let from = word(5).filter(|w| *w != "-");
        let contents = last::file(&spec, &checkout, trees, arg(args, at + 4)?, from)?;
        return Ok(Some(json!({"ok": true, "contents": contents})));
    }
    let f = brigadier_core::fold(&spec.dir, true)?.fold;
    let moments = match since {
        Some(since) => last::night(&spec, Some(&checkout), scope, since),
        None => match one {
            Some(ids) => last::turn(&spec, &f, &checkout, scope, ids),
            None => last::of(&spec, &f, &checkout),
        }
        .map(|turn| vec![turn]),
    };
    let mut review = match moments {
        Ok(parts) => last::list(&parts)?,
        // The folder now couldn't be captured at once: the app keeps what it drew and asks again.
        Err("busy") => return Ok(Some(json!({"ok": false, "busy": true, "error": "busy"}))),
        Err(why) => return none(why),
    };
    review["shared"] = shared(data, id, &checkout).into();
    brief(&spec, &f, &checkout, &mut review);
    Ok(Some(json!({"ok": true, "review": review})))
}

fn brief(
    spec: &brigadier_core::Spec,
    f: &brigadier_core::fold::Fold,
    checkout: &git::Checkout,
    review: &mut Value,
) {
    let cwd = brigadier_frames::canonical(&spec.cwd).unwrap_or_else(|_| spec.cwd.clone().into());
    risk::brief(review, f.runs.last.as_ref(), &checkout.root, &cwd);
    // Your own folder: the listed files the agent's edit steps confirm it changed, the open turn's
    // too; the rest are "Other changes", never called the user's [D1192, D1213].
    if !checkout.worktree {
        let open = f.turn.as_ref().map(|t| &t.edited);
        let agent: Vec<String> = (f.runs.agent.iter().chain(open.into_iter().flatten()))
            .filter_map(|p| {
                Some(
                    cwd.join(p)
                        .strip_prefix(&checkout.root)
                        .ok()?
                        .to_string_lossy()
                        .into_owned(),
                )
            })
            .filter(|p| {
                (review["files"].as_array().into_iter().flatten()).any(|f| f["path"] == p.as_str())
            })
            .collect();
        review["agent"] = agent.into();
    }
}

/// Every other scope's review gets the brief too: a session's with its last run, a project's
/// with its flags alone.
pub(super) fn briefed(data: &Path, args: &[String], mut reply: Value) -> Value {
    if !reply["review"].is_object() {
        return reply;
    }
    let Ok((target, at)) = super::git::target(args) else {
        return reply;
    };
    if args.get(at).map(String::as_str) != Some("review") {
        return reply;
    }
    let Ok(checkout) = git::checkout(data, &target) else {
        return reply;
    };
    let session = match target {
        Target::Session(id) => brigadier_core::load(data, id).ok(),
        Target::Project(_) | Target::Repo(..) => None,
    };
    let f = session
        .as_ref()
        .and_then(|s| brigadier_core::fold(&s.dir, true).ok());
    match (session, f) {
        (Some(spec), Some(f)) => brief(&spec, &f.fold, &checkout, &mut reply["review"]),
        _ => risk::brief(&mut reply["review"], None, &checkout.root, &checkout.root),
    }
    reply
}
