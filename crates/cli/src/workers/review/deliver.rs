//! A review's delivery [D18]: under the lock each reviewer's end. A finished one's answer is its
//! review's one batch, to all who asked: at most five findings to the author for its one fix turn,
//! or "no findings", a normal end [D13], or "incomplete", which is never clean.

use super::*;

/// Under the lock, after a reviewer's result: its note; under the switch, its findings to its
/// worker as one peer message, which starts the fix turn, the next reviewer after one that failed
/// or met its limit, or the worker whose result goes now.
pub(super) fn act(data: &Path, l: &Link, wid: &str, turn: &str, how: &str) -> Vec<String> {
    let of = l.review["of"].as_str().unwrap_or("");
    let said = (how == "finished")
        .then(|| last_of_turn(data, wid, turn))
        .flatten();
    let findings = said.as_deref().and_then(|t| count(t, "findings:"));
    if l.review["plan"].is_string() {
        // Its batch where one was made, as a restart finds it.
        let job = job::of(data, l).filter(|j| j["batch"].is_string());
        let said = job
            .as_ref()
            .and_then(|j| j["batch"].as_str().map(String::from))
            .or(said);
        let findings = job.as_ref().and_then(|j| j["kept"].as_u64()).or(findings);
        plan::reviewed(data, l, how, said, findings);
        return vec![];
    }
    let why = (how != "finished").then(|| format!("the reviewer {}", word(how)));
    if l.review["switch"] != true {
        own(data, l, wid, turn, findings, why.as_deref());
        return vec![];
    }
    let Some(mut a) =
        link(data, of).filter(|a| a.review["by"] == wid && a.review["state"] == "running")
    else {
        return vec![];
    };
    let model = name(l);
    (a.review["model"], a.review["reviewer"]) = (
        model.clone().into(),
        json!({"agent": l.ran["agent"], "model": l.ran["model"]}),
    );
    a.review["spent"] = l.review["spent"].clone();
    let framed = format!("Above are the findings {model}, a reviewer, made reviewing your work.");
    let tried = json!({"by": wid, "agent": l.ran["agent"], "model": l.ran["model"], "name": model, "how": how});
    to_author(
        data, &mut a, of, wid, how, why, findings, said, &framed, tried,
    )
    .into_iter()
    .collect()
}

/// A reviewer's name as its row shows it: its routing name, else its model.
pub(super) fn name(x: &Link) -> String {
    let n = x.ran["name"].as_str().or(x.ran["model"].as_str());
    n.unwrap_or("another model").to_string()
}

/// What the author is asked to do with a batch [D13; w05 §4.3, no second reviewer (D12)]: check
/// each before changing code, fix what holds, answer each by id: fixed, rejected (false) or
/// accepted (real, left on purpose); one fix turn.
const TRIAGE: &str = "Before you change anything, check each one yourself: open its line and follow its evidence. Fix the ones that hold with the smallest change, then commit on your branch as before; Brigadier merges it once you finish. Don't change code for one that doesn't hold, and don't add guards \"just in case\". For each one, write one line in your last message: `Fixed <id>`, or `Rejected <id>: <the line or fact that shows it's wrong>`, or `Accepted <id>: <why it stays as is>` for a real problem you leave on purpose. A rejected or accepted one isn't raised again unless its code changes. Don't reply to the reviewer: your last message is kept with the review, and your parent gets a one-line status. End it with one line: `Fixed: N, rejected: M, accepted: K`.";

/// The switch's review of worker `of` (its record `a`) by reviewer `by` ended `how`: the next
/// reviewer after one that failed, its findings as one message that starts its fix turn, or its
/// result goes now (its id).
#[allow(clippy::too_many_arguments)]
pub(super) fn to_author(
    data: &Path,
    a: &mut Link,
    of: &str,
    by: &str,
    how: &str,
    why: Option<String>,
    findings: Option<u64>,
    said: Option<String>,
    framed: &str,
    tried: Value,
) -> Option<String> {
    a.review["findings"] = json!(findings);
    match (why, findings, said) {
        (Some(_), ..) if matches!(how, "failed" | "limit" | "refused") => {
            let mut all = a.review["tried"].as_array().cloned().unwrap_or_default();
            all.push(tried);
            a.review["tried"] = all.into();
            match next(data, a, of) {
                Ok(by) => {
                    a.review["by"] = by.into();
                    let _ = save(data, of, a);
                    return None;
                }
                Err(why) => off(data, a, of, &why),
            }
        }
        // Stopped or out of context, it ran: its review is incomplete [NH-A11].
        (Some(why), ..) => off(data, a, of, &why),
        (None, Some(0), _) => {
            (a.review["state"], a.review["verdict"]) = ("done".into(), "nothing".into());
            reviewed_at(data, a, of);
            a.review["line"] = status(&a.review, None, None).into();
            note(data, of, &a.review, [Some(0), None, None, None], None);
        }
        (None, _, None) => off(data, a, of, "the reviewer ended without a message"),
        (None, _, Some(said)) => {
            a.review["verdict"] = "findings".into();
            let text = format!("{}\n\n{framed} {TRIAGE}", cut(said, 15 << 10));
            // Saved first: a send a restart cuts short is found by the reviewer's record.
            a.review["state"] = "sending".into();
            let _ = save(data, of, a);
            let sent = crate::peers::send(data, by, &json!({"id": of}), &text, None, &|| true);
            match sent["mid"].as_str().filter(|_| sent["ok"] == true) {
                // Its fix turn reports in place of the turn it held [D3006].
                Some(mid) => {
                    let held = a.review["turn"].as_str().map(String::from);
                    a.review["state"] = "sent".into();
                    a.review["fix"] = mid.into();
                    let _ = stale::save_review(data, of, a, held.as_deref(), Some(mid));
                    result::recheck(of);
                    return None;
                }
                None => {
                    let e = sent["error"].as_str().unwrap_or("it wasn't taken");
                    off(data, a, of, &format!("its findings couldn't be sent: {e}"));
                }
            }
        }
    }
    // Asked after its result went: no result carries its end, so its lead hears it here [D53].
    if a.review["late"] == true {
        let line = a.review["line"]
            .as_str()
            .unwrap_or("its review ended")
            .to_string();
        let body = format!("The review the user asked for of {of}'s work: {line}.");
        crate::peers::send(data, by, &json!({"id": a.parent}), &body, None, &|| true);
        a.review["late"] = Value::Null;
    }
    let _ = save(data, of, a);
    Some(of.to_string())
}

/// Its worktrees' heads now, as where its last decision and its last whole review ended: the next
/// review covers only what came after.
/// An asked-for review that ended unfinished: its record says incomplete, with its time.
pub(super) fn unfinished(data: &Path, l: &mut Link, wid: &str, how: &str) {
    let key = l.review["key"].as_str().filter(|_| how != "finished");
    let Some(key) = key.filter(|_| l.review["switch"] != true).map(String::from) else {
        return;
    };
    let why = format!("the reviewer {}", word(how));
    job::ended(data, &key, &why, &l.review["spent"]);
    let spent = line::spent(&l.review["spent"]);
    l.review["line"] = format!("Review incomplete: {why}{spent}").into();
    let _ = save(data, wid, l);
}

/// The switch's reviewer `l` ending after its author gave the review up (stopped while it ran):
/// incomplete stays, now with its time and usage on its author's row, its job's record and its
/// own row. True where so: it delivers nothing.
pub(super) fn gave_up(data: &Path, l: &mut Link, wid: &str) -> bool {
    let of = l.review["of"].as_str().unwrap_or("").to_string();
    let off = |a: &Link| a.review["by"] == wid && a.review["state"] == "off";
    let Some(mut a) = link(data, &of).filter(|a| l.review["switch"] == true && off(a)) else {
        return false;
    };
    // Its why, as `off` wrote it before any time was known.
    let was = a.review["line"].as_str().unwrap_or("").to_string();
    let why = was
        .strip_prefix("Review incomplete: ")
        .unwrap_or("it was stopped");
    a.review["spent"] = l.review["spent"].clone();
    a.review["line"] = format!(
        "Review incomplete: {why}{}",
        line::spent(&a.review["spent"])
    )
    .into();
    let _ = save(data, &of, &a);
    if let Some(mut j) = job::of(data, l).filter(|j| j["verdict"] == "incomplete") {
        j["spent"] = l.review["spent"].clone();
        job::store(data, &j);
    }
    l.review["line"] = a.review["line"].clone();
    let _ = save(data, wid, l);
    true
}

pub(super) fn reviewed_at(data: &Path, a: &mut Link, of: &str) {
    (a.review["head"], a.review["at"]) = task::heads(data, of);
    // What its reviewer was given, never the heads now: a commit made while it worked, or an
    // edit since it began, is the next review's [D48].
    let by = link(data, a.review["by"].as_str().unwrap_or(""));
    let seen = by.filter(|r| r.review["heads"].is_object());
    let (heads, at) = match seen {
        Some(r) => (r.review["heads"].clone(), r.at.into()),
        None => (a.review["head"].clone(), a.review["at"].clone()),
    };
    // Merged in: a repository this review had nothing of keeps its earlier mark.
    let mut was = a.review["reviewed"]
        .as_object()
        .cloned()
        .unwrap_or_default();
    was.extend(heads.as_object().cloned().unwrap_or_default());
    (a.review["reviewed"], a.review["reviewed_at"]) = (Value::Object(was), at);
}

/// The checks a reviewer said it ran, from its `Checks:` line; none where it gave none.
fn checks(said: &str) -> Option<String> {
    said.lines().rev().find_map(|l| {
        let t = l.trim().trim_start_matches(['*', '`', '-', ' ']);
        let rest = t
            .get(..7)
            .filter(|h| h.eq_ignore_ascii_case("checks:"))
            .map(|_| &t[7..])?;
        let rest = rest
            .trim()
            .trim_matches(['*', '`', ' '])
            .trim_end_matches('.');
        (!rest.is_empty()).then(|| rest.to_string())
    })
}

/// A finished reviewer's answer, under the lock: Rust's one batch from it, to every one who asked
/// for this change's review, once each [D18]; its own result is written with it. The workers whose
/// results go now.
pub(super) fn checked(data: &Path, find: &str, key: &str, said: Option<String>) -> Vec<String> {
    let Some(mut f) = link(data, find) else {
        return vec![];
    };
    let by = name(&f);
    let own = core::worktrees::folder(&core::session_dir(data, find))
        .unwrap_or_else(|| core::worktrees::path(data, find));
    let b = said
        .as_deref()
        .map(|s| findings::batch(key, &f.review, &own, s));
    let range = (f.review["spans"].as_array().into_iter().flatten())
        .filter_map(|s| {
            Some(format!(
                "{}..{}",
                s["base"].as_str()?.get(..9)?,
                s["head"].as_str()?.get(..9)?
            ))
        })
        .collect::<Vec<_>>()
        .join(", ");
    let of = match range.is_empty() {
        true => String::new(),
        false => format!(" of {range}"),
    };
    let ran = said.as_deref().and_then(checks);
    let again = match b.as_ref().map_or(0, |b| b.repeated) {
        0 => String::new(),
        1 => " One finding its author rejected before, about code unchanged since, was left out."
            .into(),
        n => format!(
            " {n} findings its author rejected before, about code unchanged since, were left out."
        ),
    };
    // Findings, nothing worth the author's time, or incomplete: never read as clean.
    let (verdict, why) = match &b {
        Some(b) if b.kept == Some(0) => ("nothing", None),
        Some(b) if b.kept.is_some() && !b.text.is_empty() => ("findings", None),
        // Not in its form: nothing counted, capped or placed reaches anyone as findings.
        Some(b) if !b.text.is_empty() => (
            "incomplete",
            Some(
                "the reviewer's answer wasn't in the asked form, so none of it was counted"
                    .to_string(),
            ),
        ),
        _ => (
            "incomplete",
            Some("the reviewer ended without findings or its count".to_string()),
        ),
    };
    let kept = b.as_ref().and_then(|b| b.kept);
    let text = b.as_ref().map_or(String::new(), |b| b.text.clone());
    let framed = format!(
        "Above are the findings of {by}'s review{of}: at most five, most severe first, each naming the commit its line came from.{again}"
    );
    let gone = line::dropped(b.as_ref().map_or(0, |b| b.dropped.len() as u64));
    let batch = match (verdict, &why) {
        ("nothing", _) => format!(
            "The review{of} by {by} has no findings; the checks it ran: {}{gone}.{again}\n",
            ran.as_deref().unwrap_or("none")
        ),
        (_, Some(why)) => {
            format!("The review{of} by {by} is incomplete: {why}. It isn't a clean review.\n")
        }
        _ => format!("{text}\n\n{framed}{}", gone.replacen("; ", " ", 1)),
    };
    let mut job = job::load(data, key).unwrap_or_else(|| json!({"key": key}));
    (job["kept"], job["found"]) = (json!(kept), json!(b.as_ref().map(|b| b.found)));
    (job["verdict"], job["checks"], job["spent"]) =
        (verdict.into(), json!(ran), f.review["spent"].clone());
    job["findings"] = b.as_ref().map_or(json!([]), |b| json!(b.list));
    // Dropped unread, never sent: kept for `brigadier read` [D13].
    let dropped = b.as_ref().map_or(vec![], |b| b.dropped.clone());
    (job["dropped"], f.review["dropped"]) = (json!(dropped), json!(dropped.len()));
    job["by"] = find.into();
    (job["batch"], job["line"]) = (
        batch.clone().into(),
        (match &why {
            Some(why) => format!("Review incomplete: {why}"),
            None if verdict == "nothing" => "no findings".into(),
            None => match kept.unwrap_or(0) {
                1 => "1 finding".into(),
                k => format!("{k} findings"),
            },
        }
        .to_string()
            + &gone)
            .into(),
    );
    f.review["findings"] = json!(kept);
    // Its own row's line: its verdict and count, with its time and cost where known.
    let mine = job["line"].as_str().unwrap_or("");
    let mine = match why.is_some() {
        true => mine.to_string(),
        false => format!("Review: {mine}"),
    };
    f.review["line"] = format!("{mine}{}", line::spent(&f.review["spent"])).into();
    let _ = save(data, find, &f);
    let mut goes = vec![];
    let switch = (job["consumers"].as_array().into_iter().flatten()).any(|c| c["how"] == "switch");
    let consumers = job["consumers"].as_array().cloned().unwrap_or_default();
    for c in consumers.iter().filter(|c| c["sent"] != true) {
        let to = c["to"].as_str().unwrap_or("");
        match c["how"].as_str().unwrap_or("") {
            "switch" => {
                let Some(mut a) = link(data, to)
                    .filter(|a| a.review["by"] == find && a.review["state"] == "running")
                else {
                    continue;
                };
                (a.review["model"], a.review["reviewer"]) = (
                    by.clone().into(),
                    json!({"agent": f.ran["agent"], "model": f.ran["model"]}),
                );
                (a.review["spent"], a.review["checks"]) = (f.review["spent"].clone(), json!(ran));
                a.review["range"] = range.clone().into();
                a.review["dropped"] = json!(dropped.len());
                let tried = json!({"by": find, "agent": f.ran["agent"], "model": f.ran["model"], "name": by, "how": "finished"});
                let said = (verdict == "findings").then(|| text.clone());
                goes.extend(to_author(
                    data,
                    &mut a,
                    to,
                    find,
                    if why.is_some() { "stopped" } else { "finished" },
                    why.clone(),
                    kept,
                    said,
                    &framed,
                    tried,
                ));
            }
            "plan" => {
                let said = Some(match kept.is_some_and(|k| k > 0) {
                    true => text.clone(),
                    false => batch.clone(),
                });
                let how = if why.is_some() { "stopped" } else { "finished" };
                plan::reviewed(data, &f, how, said, kept);
            }
            _ => {
                let also = match switch {
                    true => {
                        "\nThe worker that made them has them too and fixes them in its own fix turn; its result comes to you after it."
                    }
                    false if f.review["of"] == "session" => {
                        "\nThey are about your own work: check each before changing anything, fix the ones that hold, and answer each by id: `Fixed <id>`, `Rejected <id>: <why it's wrong>` or `Accepted <id>: <why it stays>`. One review, one fix pass; never ask for it again."
                    }
                    false => {
                        "\nTriage: send each valid one to the worker that made it (`brigadier send <id> \"…\"`), and note each rejected one by its id with its reason. One review, one fix pass; never ask for it again."
                    }
                };
                let body = format!("{batch}{}", if verdict == "findings" { also } else { "" });
                // The asker's own reviewer: its result carries it; anyone else's, a message.
                let own_result =
                    to == f.parent && f.review["switch"] != true && f.review["plan"].is_null();
                if own_result {
                    f.review["batch"] = body.into();
                    let _ = save(data, find, &f);
                } else {
                    // Under a message's size; one not taken stays owed, never marked sent. One a
                    // restart cut short after it was written goes on by itself, never again.
                    let body = cut(body, 15 << 10);
                    if !crate::peers::wrote(data, find, to, &body) {
                        let sent = crate::peers::send(
                            data,
                            find,
                            &json!({"id": to}),
                            &body,
                            None,
                            &|| true,
                        );
                        if sent["ok"] != true {
                            continue;
                        }
                    }
                }
            }
        }
        // Stored at once, so a restart mid-loop never sends one again.
        job::mark_sent(&mut job, to);
        job::store(data, &job);
    }
    job::store(data, &job);
    found_result(data, &f, find, kept, why.as_deref());
    goes
}

/// A reviewer's own result, which waited for its batch: its asker's, or a quiet one; once, so a
/// restart between the batch and it writes it then.
fn found_result(data: &Path, f: &Link, find: &str, kept: Option<u64>, why: Option<&str>) {
    let held = f.review["held"].as_str().unwrap_or("");
    if !result::path_of(data, &f.parent, find, held).exists() {
        let _ = result::write_as(data, f, find, held, "finished", None, Of::default());
        if f.review["switch"] != true && f.review["plan"].is_null() {
            own(data, f, find, held, kept, why);
        }
    }
}

/// Its change was reviewed already, as another trigger asked [D18]: that review's batch, never a
/// second reviewer. With findings it starts its fix turn as its own review's would; without, its
/// result goes on, saying so.
pub(super) fn already(data: &Path, l: &mut Link, wid: &str) {
    let by = l.review["by"].as_str().unwrap_or("").to_string();
    let Some(rev) = link(data, &by) else { return };
    let Some(job) = job::of(data, &rev) else {
        return;
    };
    let (Some(batch), Some(line)) = (job["batch"].as_str(), job["line"].as_str()) else {
        return;
    };
    if job["verdict"] == "incomplete" {
        return;
    }
    let kept = job["kept"].as_u64();
    if kept != Some(0) {
        let model = name(&rev);
        (l.review["model"], l.review["reviewer"], l.review["spent"]) = (
            model.into(),
            json!({"agent": rev.ran["agent"], "model": rev.ran["model"]}),
            job["spent"].clone(),
        );
        let framed = format!(
            "Above are the findings of {by}'s review of this same change, which another request started."
        );
        let tried = json!({"by": by, "how": "finished"});
        to_author(
            data,
            l,
            wid,
            &by,
            "finished",
            None,
            kept,
            Some(batch.to_string()),
            &framed,
            tried,
        );
        return;
    }
    (l.review["state"], l.review["verdict"]) = ("done".into(), "nothing".into());
    reviewed_at(data, l, wid);
    l.review["line"] =
        format!("Not reviewed again: {by} reviewed this same change already ({line})").into();
}

/// An agent-asked reviewer's batch, its result in place of its raw answer.
pub(crate) fn batch(l: &Link) -> Option<String> {
    l.review["batch"].as_str().map(String::from)
}

/// A review Brigadier itself started: the switch's or a plan's; its result is a review's.
pub(crate) fn ours(l: &Link) -> bool {
    l.review["switch"] == true || l.review["plan"].is_string()
}

/// What a review took: its time from its reviewer's start to its end, and the tokens and cost its
/// CLI reported, summed from its log; a value its CLI didn't report stays null [plan D74].
pub(super) fn spent(data: &Path, wid: &str, l: &Link, turn: &str) -> Value {
    let dir = core::session_dir(data, wid);
    let f = core::fold(&dir, true).ok().map(|f| f.fold);
    let end = (f.as_ref().and_then(|f| f.end(turn)))
        .map(|e| e.at)
        .filter(|at| *at > 0 && *at != u64::MAX)
        .unwrap_or_else(brigadier_frames::log::now_ms);
    let ms = (l.at > 0 && end >= l.at).then(|| end - l.at);
    let mut tokens = serde_json::Map::new();
    let (mut cost, mut last) = (None::<f64>, 0f64);
    let _ = core::read(&dir, |i| {
        if i["kind"] != "usage" {
            return;
        }
        for (k, v) in i["usage"].as_object().into_iter().flatten() {
            if let Some(n) = v.as_u64().filter(|_| k.ends_with("tokens")) {
                let had = tokens.get(k).and_then(Value::as_u64).unwrap_or(0);
                tokens.insert(k.clone(), (had + n).into());
            }
        }
        // A CLI's cost is its process's running total, which a resumed process may carry on.
        if let Some(t) = i["usage"]["cost_usd"].as_f64() {
            let d = if t >= last { t - last } else { t };
            (cost, last) = (Some(cost.unwrap_or(0.0) + d), t);
        }
    });
    let tokens = (!tokens.is_empty()).then_some(Value::Object(tokens));
    json!({"ms": ms, "tokens": tokens, "cost_usd": cost})
}
