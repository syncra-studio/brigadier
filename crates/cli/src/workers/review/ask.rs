//! A review's start: by the switch when a worker's job ends, or at once when the worker asks with
//! `brigadier start --reviewing session` [D48]; its closing "Review: wanted" line still asks at
//! the end [D54]. One review, one fix pass.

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
    // An ask, or the decision after an early review's fix pass: all since the last review, what a
    // skip let pass and a commit made while its reviewer worked too [D48, D53].
    let (since, from) = match asked.is_some() || r["early"] == true {
        true => (reviewed.clone(), reviewed_at.clone()),
        false => (r["head"].clone(), r["at"].clone()),
    };
    l.review = json!({"state": "running", "turn": turn, "past": past,
        "since": since, "head": r["head"],
        "asked": from, "at": r["at"], "line": null, "reviewed": reviewed,
        "reviewed_at": reviewed_at, "rejected": r["rejected"], "early": asked.is_some(),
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
        None => task::needs(data, wid, turn, &spans, f, &out),
    };
    match need {
        Need::Review(why) => {
            l.review["why"] = why.into();
            widen(data, l, wid);
        }
        // After an early review's fix pass, too little for another: that review's line stands.
        Need::Skip(_) if r["early"] == true => {
            (l.review, l.review["early"]) = (r, false.into());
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
pub(crate) fn early(data: &Path, wid: &str, anew: bool, who: &str) -> Value {
    if !routing::review_on(data) {
        return refuse("Reviews are off in Settings › Routing: none runs.");
    }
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
    let last =
        (f.direct.iter().rev().filter(|d| d["steer"] != true)).find_map(|d| d["cid"].as_str());
    let turn = (f.turn.as_ref())
        .map_or(last.unwrap_or(""), |t| &t.id)
        .to_string();
    let r = l.review.clone();
    let open = matches!(r["state"].as_str(), None | Some("done" | "off" | "skipped"));
    if !open || !(anew || again(&l, &r, &turn)) {
        return refuse(
            "Its work is being reviewed, or was in this turn: one review, one fix pass.",
        );
    }
    begin(data, &mut l, wid, &turn, "finished", &f, Some(who));
    let text = match l.review["state"].as_str() {
        Some("running") => "Its review started. Its findings come to the worker that made the work as one message, then its one fix pass; its lead hears once, after that.".to_string(),
        Some("off") => l.review["line"].as_str().unwrap_or("Its review didn't run.").to_string(),
        _ => "Nothing new since its last review: nothing to review.".to_string(),
    };
    json!({"ok": true, "text": text})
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
    if link(data, me).is_some() {
        return (of == "session").then(|| early(data, me, false, "its author asked for one"));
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
