//! A review's delivery [D18, D38]: its verifier's start after the discovery pass, and under the
//! lock each reviewer's end: the switch's findings to its author, a verifier's one batch to all
//! who asked.

use super::*;

/// Starts `find`'s verifier, a sibling on the same Review job: its id, or why it can't.
pub(super) fn verifier(data: &Path, l: &Link, find: &str) -> Result<String, String> {
    let (of, plan) = (
        l.review["of"].as_str().unwrap_or("session"),
        &l.review["plan"],
    );
    let switch = l.review["switch"] == true;
    let flags = |k: &str| match k {
        "--reviewing" => Some(of.to_string()),
        VERIFY => Some(find.to_string()),
        SWITCH if switch => Some("1".into()),
        plan::PLAN => plan.as_str().map(String::from),
        _ => None,
    };
    let reply = crate::workers::make::start(data, &l.parent, "", &flags);
    match reply["id"].as_str().filter(|_| reply["ok"] == true) {
        Some(id) => Ok(id.to_string()),
        None => Err(reply["error"]
            .as_str()
            .unwrap_or("its start failed")
            .to_string()),
    }
}

/// Under the lock, after a reviewer's result: its note; under the switch, its findings to its
/// worker as one peer message, which starts the fix turn, the next reviewer after one that failed
/// or met its limit, or the worker whose result goes now.
pub(super) fn act(data: &Path, l: &Link, wid: &str, turn: &str, how: &str) -> Vec<String> {
    if l.review["stage"] == "verify" {
        return verified(data, l, wid, turn, how);
    }
    let of = l.review["of"].as_str().unwrap_or("");
    let said = (how == "finished")
        .then(|| last_of_turn(data, wid, turn))
        .flatten();
    let findings = said.as_deref().and_then(|t| count(t, "findings:"));
    if l.review["plan"].is_string() {
        // Its batch where its verifier made one, as a restart finds it.
        let job = job::of(data, l).filter(|j| j["batch"].is_string());
        let said = job
            .as_ref()
            .and_then(|j| j["batch"].as_str().map(String::from))
            .or(said);
        let findings = l.review["findings"]
            .as_u64()
            .filter(|_| job.is_some())
            .or(findings);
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
    let model = l
        .ran
        .get("name")
        .filter(|n| n.is_string())
        .unwrap_or(&l.ran["model"])
        .clone();
    let name = model.as_str().unwrap_or("another model").to_string();
    // A discovery pass whose verifier couldn't start: its candidates as they are, said so.
    let framed = match l.review["unverified"].as_str() {
        Some(v) => format!(
            "Above are the findings {name}, a reviewer, made reviewing your work; no verifier checked them ({v})."
        ),
        None => format!("Above are the findings {name}, a reviewer, made reviewing your work."),
    };
    let reviewer = json!({"agent": l.ran["agent"], "model": l.ran["model"]});
    (a.review["model"], a.review["reviewer"]) = (model, reviewer);
    let tried = json!({"by": wid, "agent": l.ran["agent"], "model": l.ran["model"], "name": name, "how": how});
    to_author(
        data, &mut a, of, wid, how, why, findings, said, &framed, tried,
    )
    .into_iter()
    .collect()
}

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
        // Stopped or out of context, it ran: its review didn't finish (proposed) [NH-A11].
        (Some(why), ..) => {
            off(data, a, of, &why);
            a.review["line"] = format!("Review didn't finish: {why}").into();
        }
        (None, Some(0), _) => {
            a.review["state"] = "done".into();
            (a.review["head"], a.review["at"]) = task::heads(data, of);
            a.review["line"] = reviewed(&a.review, None, None).into();
            note(data, of, &a.review, [Some(0), None, None], None);
        }
        (None, _, None) => off(data, a, of, "the reviewer ended without a message"),
        (None, _, Some(said)) => {
            let text = format!(
                "{}\n\n{framed} Fix the valid ones, commit, and merge as before; for each one you reject, give its id and the reason. Don't reply to it: your last message goes to your parent.{} End it with one line: `Fixed: N, rejected: M`.",
                cut(said, 15 << 10),
                crate::relay::mockup::triage_line(a)
            );
            // Saved first: a send a restart cuts short is found by the reviewer's record.
            a.review["state"] = "sending".into();
            let _ = save(data, of, a);
            let sent = crate::peers::send(data, by, &json!({"id": of}), &text, None, &|| true);
            match sent["mid"].as_str().filter(|_| sent["ok"] == true) {
                // Its fix turn reports in place of the turn it held [D3006].
                Some(mid) => {
                    (a.report, a.review["state"]) = (vec![mid.to_string()], "sent".into());
                    a.review["fix"] = mid.into();
                    let _ = save(data, of, a);
                    return None;
                }
                None => {
                    let e = sent["error"].as_str().unwrap_or("it wasn't taken");
                    off(data, a, of, &format!("its findings couldn't be sent: {e}"));
                }
            }
        }
    }
    let _ = save(data, of, a);
    Some(of.to_string())
}

/// A verifier's end, under the lock: Rust's one batch from its answer, to every one who asked for
/// this change's review, once each [D18, D38]; its discovery reviewer's result is written with it.
/// The workers whose results go now.
fn verified(data: &Path, l: &Link, wid: &str, turn: &str, how: &str) -> Vec<String> {
    let said = (how == "finished")
        .then(|| last_of_turn(data, wid, turn))
        .flatten();
    let (find, key) = (l.review["found"].as_str(), l.review["key"].as_str());
    checked(data, l, find.unwrap_or(""), key.unwrap_or(""), said, how)
}

/// The batch from `said`, the answer of `l`: the verifier, or the discovery reviewer itself when
/// it found nothing, which leaves a verifier nothing to check [D43].
pub(super) fn checked(
    data: &Path,
    l: &Link,
    find: &str,
    key: &str,
    said: Option<String>,
    how: &str,
) -> Vec<String> {
    let Some(mut f) = link(data, find) else {
        return vec![];
    };
    let held = f.review["held"].as_str().unwrap_or("").to_string();
    let name = |x: &Link| {
        let n = x.ran["name"].as_str().or(x.ran["model"].as_str());
        n.unwrap_or("another model").to_string()
    };
    let checked_by = match l.review["stage"] == "verify" {
        true => name(l),
        false => "no verifier, as it found nothing to check".into(),
    };
    let found_by = name(&f);
    let candidates = last_of_turn(data, find, &held).unwrap_or_default();
    let (text, kept, seen, receipt, line_why) = match said {
        Some(said) => {
            let own = core::session_dir(data, find).join("worktree");
            let b = verify::batch(key, &f.review, &own, &said);
            (b.text, b.kept, b.seen, b.receipt, None)
        }
        // Unverified is never clean: its candidates stay in the receipt, said so.
        None => {
            let why = format!("its verifier {}", word(how));
            let receipt = format!(
                "Its unverified candidates:\n{}\n",
                cut(candidates, 8 << 10).trim()
            );
            (String::new(), None, 0, receipt, Some(why))
        }
    };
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
    let of = if range.is_empty() {
        String::new()
    } else {
        format!(" of {range}")
    };
    // Its own CLI's review where it ran one, else Brigadier's brief [D47, D60].
    let own = if f.review["cmd"].is_object() {
        "'s own review"
    } else {
        ""
    };
    let named = match f.review["plan"].is_string() {
        true => "",
        false => "; each names the commit it came from",
    };
    let framed = format!(
        "Above are the verified findings of the review{of}: found by {found_by}{own}, each checked by {checked_by}{named}."
    );
    let mut job = job::load(data, key).unwrap_or_else(|| json!({"key": key}));
    let batch = match (kept, &line_why) {
        (Some(0), _) if l.review["stage"] != "verify" => {
            format!("The review{of} by {found_by} found nothing to fix.\n")
        }
        (Some(0), _) => format!(
            "The review{of} by {found_by}, checked by {checked_by}, found nothing to fix.\n{receipt}"
        ),
        (Some(_), _) => format!("{text}\n\n{framed}\n{receipt}"),
        (None, Some(why)) => format!("The review{of} didn't finish: {why}.\n{receipt}"),
        // Its verifier answered out of its form: its answer as it is, uncounted.
        (None, None) => format!(
            "{text}\n\n{framed} Its verifier's answer wasn't in its usual form, so it's given as it is.\n{receipt}"
        ),
    };
    job["kept"] = json!(kept);
    (job["batch"], job["line"]) = (
        batch.clone().into(),
        match &line_why {
            Some(why) => format!("Review didn't finish: {why}"),
            None => match kept {
                Some(k) => format!("{k} verified of {seen} candidates"),
                None => "verified, its count not given".into(),
            },
        }
        .into(),
    );
    (f.review["receipt"], f.review["findings"]) = (receipt.clone().into(), json!(kept));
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
                    format!("{found_by}, checked by {checked_by}").into(),
                    json!({"agent": f.ran["agent"], "model": f.ran["model"]}),
                );
                a.review["receipt"] = receipt.clone().into();
                let tried = json!({"by": find, "agent": l.ran["agent"], "model": l.ran["model"], "name": checked_by, "how": how});
                let why = line_why
                    .clone()
                    .map(|w| w.replace("its verifier", "the verifier"));
                let said = (kept != Some(0) && !text.is_empty()).then(|| text.clone());
                goes.extend(to_author(
                    data,
                    &mut a,
                    to,
                    find,
                    if why.is_some() { "stopped" } else { "finished" },
                    why,
                    kept,
                    said,
                    &framed,
                    tried,
                ));
            }
            "plan" => {
                let said = Some(if kept.is_some_and(|k| k > 0) {
                    format!("{text}\n\n{receipt}")
                } else {
                    batch.clone()
                });
                plan::reviewed(
                    data,
                    &f,
                    if line_why.is_some() {
                        "stopped"
                    } else {
                        "finished"
                    },
                    said,
                    kept,
                );
            }
            _ => {
                let also = match switch {
                    true => {
                        "\nThe worker that made them has them too and fixes them in its own fix turn; its result comes to you after it."
                    }
                    false => {
                        "\nTriage: send each valid one to the worker that made it (`brigadier send <id> \"…\"`), and note each rejected one by its id with its reason. One review, one fix pass; never ask for it again."
                    }
                };
                let body = format!("{batch}{}", if kept != Some(0) { also } else { "" });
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
        job::mark_sent(&mut job, to);
    }
    job::store(data, &job);
    found_result(data, &f, find, kept, line_why.as_deref());
    goes
}

/// A discovery reviewer's own result, which waited for its batch: its asker's, or a quiet one;
/// once, so a restart between the batch and it writes it then.
pub(super) fn found_result(
    data: &Path,
    f: &Link,
    find: &str,
    kept: Option<u64>,
    why: Option<&str>,
) {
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
    let Some(job) = link(data, &by).and_then(|f| job::of(data, &f)) else {
        return;
    };
    let (Some(batch), Some(line)) = (job["batch"].as_str(), job["line"].as_str()) else {
        return;
    };
    let kept = job["kept"].as_u64();
    if kept != Some(0) && !line.starts_with("Review didn't") {
        let framed = format!(
            "Above are the verified findings of {by}'s review of this same change, which another request started."
        );
        let tried = json!({"by": by, "how": "finished"});
        let said = Some(batch.to_string());
        to_author(
            data, l, wid, &by, "finished", None, kept, said, &framed, tried,
        );
        return;
    }
    l.review["state"] = "done".into();
    (l.review["head"], l.review["at"]) = task::heads(data, wid);
    l.review["line"] =
        format!("Not reviewed again: {by} reviewed this same change already ({line})").into();
}

/// A discovery reviewer's verified batch, its result in place of its raw candidates [D38].
pub(crate) fn batch(l: &Link) -> Option<String> {
    l.review["batch"].as_str().map(String::from)
}

/// A review Brigadier itself started: the switch's, a plan's, a verifier; its result is a review's.
pub(crate) fn ours(l: &Link) -> bool {
    l.review["switch"] == true || l.review["plan"].is_string() || l.review["stage"] == "verify"
}
