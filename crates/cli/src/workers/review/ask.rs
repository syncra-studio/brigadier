//! A review's start: by the switch when a worker's job ends, or at once when the user asks, their
//! lead (`--reviewing <id>`) or the worker itself (`--reviewing session`) [D48, D53]. One review,
//! one fix pass.

use super::*;

/// Starts the review of what `wid` made since its last one, or decides none is needed; `asked`:
/// why it was asked for before its job ended, past the size floor. None: its result waits for the review.
pub(super) fn begin(
    data: &Path,
    l: &mut Link,
    wid: &str,
    turn: &str,
    how: &'static str,
    f: &Fold,
    asked: Option<&str>,
) -> Option<&'static str> {
    let r = l.review.clone();
    let past = past(&r);
    // A record from before kept no `reviewed`: its last decision's head stands for it.
    let (reviewed, reviewed_at) = match r.get("reviewed") {
        Some(v) => (v.clone(), r["reviewed_at"].clone()),
        None => (r["head"].clone(), r["at"].clone()),
    };
    // An ask, a post-early-review follow, or a 0-findings review (no fix pass): diff from what
    // the reviewer actually saw, so commits made while it worked aren't blinded by `head` [D48].
    let (since, from) = match asked.is_some()
        || r["early"] == true
        || (r["state"] == "done" && r["verdict"] == "nothing")
    {
        true => (reviewed.clone(), reviewed_at.clone()),
        false => (r["head"].clone(), r["at"].clone()),
    };
    l.review = json!({"state": "running", "turn": turn, "past": past,
        "since": since, "head": r["head"],
        "asked": from, "at": r["at"], "line": null, "reviewed": reviewed,
        "reviewed_at": reviewed_at, "rejected": r["rejected"], "early": asked.is_some(),
        "again": if asked.is_some() { r["again"].clone() } else { Value::Null },
        "earlier": if r["early"] == true { r["line"].clone() } else { Value::Null }});
    let _ = save(data, wid, l);
    let (spans, out) = task::new_work(data, wid, &l.review, f);
    if spans.is_empty() && out.is_empty() {
        // Nothing new of its own: as it was.
        l.review = r;
        let _ = save(data, wid, l);
        return Some(how);
    }
    // What this job added decides; the review then covers all since the last one.
    // Its author's own ask passes the size floor [D48].
    let need = match asked {
        Some(who) => Need::Review(who.into()),
        None => task::needs(data, wid, &spans, f, &out),
    };
    match need {
        Need::Review(why) => {
            l.review["why"] = why.into();
            widen(data, l, wid);
        }
        // After an early review's fix pass, too little for another: that review's line stands,
        // and auto-merge sees these below-floor commits were decided rather than unreviewed.
        Need::Skip(_) if r["early"] == true => {
            (l.review, l.review["early"]) = (r, false.into());
            if l.review["verdict"] == "nothing" {
                l.review["verdict"] = "skipped".into();
            }
            let _ = save(data, wid, l);
            return Some(how);
        }
        Need::Skip(why) => {
            skip(data, l, wid, turn, &why);
            return Some(how);
        }
        Need::Look(size) => return glance::start(data, l, wid, &size, &spans),
    }
    match next(data, l, wid) {
        Ok(by) => l.review["by"] = by.into(),
        Err(why) => off(data, l, wid, &why),
    }
    already(data, l, wid);
    let _ = save(data, wid, l);
    // Sent the batch of a review it joined: held for that fix turn as for its own.
    (!matches!(l.review["state"].as_str(), Some("running" | "sent"))).then_some(how)
}

/// `brigadier start --reviewing session` from a worker, or `--reviewing <id>` from its lead when
/// the user asks: its review now, of its work so far, by the switch's own path [D48, D53].
/// `anew`: the user's ask to review it again, all its work, by a fresh reviewer.
pub(crate) fn early(data: &Path, wid: &str, anew: bool, who: &str) -> Value {
    // A finished worker's checkout may have been freed: back first, so its commits are read.
    let _ = crate::workers::bring_back(data, wid);
    let Ok(_one) = lock(data) else {
        return refuse("Its review couldn't be reserved: try again.");
    };
    let (Some(mut l), Ok(f)) = (
        link(data, wid),
        core::fold(&core::session_dir(data, wid), true),
    ) else {
        return refuse("That worker's record couldn't be read.");
    };
    let f = f.fold;
    // The turn it works in, else its last one: what its result is of.
    let last = result::reported(&l, &f).last().cloned().unwrap_or_default();
    let turn = f.turn.as_ref().map_or(last, |t| t.id.clone());
    let r = l.review.clone();
    // Asked again while one runs, or after one this turn: that review [native-harness §reviews].
    let by = r["by"].as_str().unwrap_or("its reviewer");
    match r["state"].as_str() {
        // Let pass, not run or only looked at is no review: asked for, it runs.
        None | Some("off" | "skipped" | "glancing") => {}
        Some("done") if anew || again(&l, &r, &turn, &f) => {}
        Some("done") => {
            let line = r["line"].as_str().unwrap_or("reviewed");
            return json!({"ok": true, "text": format!("Already reviewed in this turn: {line}. One review, one fix pass.")});
        }
        _ => {
            return json!({"ok": true, "by": by, "text": format!("Its review is under way ({by}): its findings go to the worker that made the work, then its one fix pass.")});
        }
    }
    // Again: all its work, by a reviewer of its own, never joined to the last one's [D168].
    if anew {
        (l.review["reviewed"], l.review["reviewed_at"]) = (Value::Null, Value::Null);
        l.review["again"] = true.into();
    }
    // Its job's result went already: the review's end is told its lead on its own [D53].
    let late = result::path_of(data, &l.parent, wid, &turn).exists();
    begin(data, &mut l, wid, &turn, "finished", &f, Some(who));
    let text = match l.review["state"].as_str() {
        Some("running") => {
            if late {
                (l.review["late"], l.review["ended"]) = (true.into(), task::heads(data, wid).0);
                let _ = save(data, wid, &l);
            }
            "Its review started. Its findings come to the worker that made the work as one message, then its one fix pass; its lead hears once, after that.".to_string()
        }
        Some("sent") => {
            if late {
                (l.review["late"], l.review["ended"]) = (true.into(), task::heads(data, wid).0);
                let _ = save(data, wid, &l);
            }
            "This change was already reviewed; its findings were sent to the worker for its fix pass.".to_string()
        }
        Some("done") => l.review["line"]
            .as_str()
            .unwrap_or("This change was already reviewed.")
            .to_string(),
        Some("off") => l.review["line"]
            .as_str()
            .unwrap_or("Its review didn't run.")
            .to_string(),
        _ => "Nothing new since its last review: nothing to review.".to_string(),
    };
    json!({"ok": true, "text": text})
}

/// An early review over, of a job that has ended: what it committed after the snapshot reviewed,
/// before its fix pass, is decided as at any job's end; the fix pass's own commits never start
/// one. Ended while its review ran is `ended`; none, its later work is all since [D48].
pub(super) fn follow(
    data: &Path,
    l: &mut Link,
    wid: &str,
    turn: &str,
    how: &'static str,
    f: &Fold,
) -> Option<&'static str> {
    let r = l.review.clone();
    let after = |s: &task::Span| {
        let to = r["ended"][s.repo.as_str()].as_str().unwrap_or(&s.base);
        git(&s.at, &["rev-list", &format!("{}..{to}", s.base)]).is_some_and(|c| !c.is_empty())
    };
    // Edits no commit holds can't be told from the fix pass's: any since counts [D54].
    let since = r["reviewed_at"].as_u64().unwrap_or(0);
    let more = !r["ended"].is_object()
        || task::spans(data, wid, &r["reviewed"]).iter().any(after)
        || !task::outside(data, wid, f, since).is_empty();
    // Reviews off starts none by itself: the later work counts as decided, as below the size floor.
    let off = more && !routing::review_on(data);
    if off && r["verdict"] == "nothing" {
        l.review["verdict"] = "skipped".into();
    }
    if !more || off {
        (l.review["early"], l.review["ended"]) = (false.into(), Value::Null);
        let _ = save(data, wid, l);
        return Some(how);
    }
    begin(data, l, wid, turn, how, f, None)
}

/// A `start --reviewing` that goes the switch's way: a worker's own `session` [D48], or one of
/// its workers the user asks the lead for, whose findings go to that worker [D53]. None for any
/// other start: a lead's session review keeps its own path, a worker's other start is refused.
pub(crate) fn asked(
    data: &Path,
    me: &str,
    flags: &dyn Fn(&str) -> Option<String>,
) -> Option<Value> {
    let of = flags("--reviewing")?;
    // A lead's own session review takes an agent or model of another company, which its plan
    // checks; the switch's reviews pick their own.
    let own = of == "session" && link(data, me).is_none();
    let bad = ["--job", "--agent", "--model", "--effort", "--retry"]
        .into_iter()
        .filter(|f| !own || !matches!(*f, "--agent" | "--model"))
        .find(|f| flags(f).is_some());
    if let Some(f) = bad {
        return Some(refuse(&format!(
            "--reviewing takes no {f}: reviews run on the Review job, on another company's model."
        )));
    }
    if link(data, me).is_some() {
        // Its own ask goes with the switch; in a turn of the user's own, theirs through it runs
        // either way, as through its lead below [D48, D53].
        return (of == "session").then(|| {
            let direct = core::fold(&core::session_dir(data, me), true)
                .is_ok_and(|f| result::told::asking(&f.fold));
            if !direct && !routing::review_on(data) {
                return refuse(
                    "Reviews are off in Settings › Routing: one runs only when the user asks you for it.",
                );
            }
            let who = match direct {
                true => "the user asked for one",
                false => "its author asked for one",
            };
            early(data, me, flags("--again").is_some(), who)
        });
    }
    (of != "session").then(|| match link(data, &of).filter(|w| w.parent == me) {
        Some(_) => early(
            data,
            &of,
            flags("--again").is_some(),
            "the user asked for one",
        ),
        None => refuse("--reviewing takes one of your own workers, by its id, or `session`."),
    })
}
