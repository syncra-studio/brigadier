//! What a session's agent says of its Overnight, with `brigadier overnight …`: its words and done
//! list before the night, and in it what it decided, what is proven and what isn't. Rust keeps the
//! list: nothing here starts a night, ends one, or changes the list once it runs.

use crate::agent::refuse;
use crate::workers;
use brigadier_core::overnight::{
    Decision, Invariant, Item, Left, Overnight, Proof, Report, change, load,
};
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

pub(crate) const HELP: &str = include_str!("help.txt");

const FLAGS: [&str; 16] = [
    "--item",
    "--may",
    "--why",
    "--other",
    "--by",
    "--proof",
    "--fixed",
    "--rejected",
    "--next",
    "--fact",
    "--url",
    "--try",
    "--invariant",
    "--check",
    "--proves-broken",
    "--json",
];

pub(crate) fn run(data: &Path, me: &str, args: &[String]) -> Value {
    if args.len() < 2 || args.iter().any(|a| a == "--help") {
        return json!({"ok": true, "text": HELP});
    }
    let (act, mut said, mut flags, mut accept_downgrade, mut as_json) =
        (args[1].as_str(), None, vec![], false, false);
    let mut rest = args[2..].iter().map(String::as_str);
    while let Some(a) = rest.next() {
        match a {
            "--json" => as_json = true,
            "--accept-downgrade" => accept_downgrade = true,
            a if FLAGS.contains(&a) => match rest.next().map(str::trim) {
                Some(v) if !v.is_empty() => flags.push((a, v)),
                _ => return refuse(&format!("{a} needs a value.")),
            },
            a if said.is_none() && !a.starts_with("--") => said = Some(a.trim()),
            a => {
                return refuse(&format!(
                    "`{a}` isn't an option. `brigadier help overnight` shows them."
                ));
            }
        }
    }
    let call = Call {
        said: said.unwrap_or(""),
        flags,
        accept_downgrade,
    };
    let dir = core::session_dir(data, me);
    if workers::link(data, me).is_some() {
        return refuse("Overnight is your lead's: report to it as you do.");
    }
    if matches!(act, "on" | "off" | "start") {
        return refuse("Only the user turns Overnight on or off and starts the night.");
    }
    if !load(&dir).on() {
        return refuse("Overnight is off: only the user turns it on.");
    }
    if act == "receipt" {
        let o = load(&dir);
        let r = super::receipt::compute(data, me, &o, false, None);
        if as_json {
            return json!({"ok": true, "receipt": r});
        }
        let verdict = r["verdict"].as_str().unwrap_or("needs_work");
        let blockers: Vec<&str> = r["blockers"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        let warnings: Vec<&str> = r["warnings"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        let mut out = format!("Receipt verdict: {verdict}");
        if !blockers.is_empty() {
            out.push_str(&format!("\nBlockers:\n- {}", blockers.join("\n- ")));
        }
        if !warnings.is_empty() {
            out.push_str(&format!("\nWarnings:\n- {}", warnings.join("\n- ")));
        }
        return json!({"ok": true, "text": out, "receipt": r});
    }
    let done = match act {
        "ready" => ready(&dir, &call),
        "decided" => decided(&dir, &call),
        "proven" => proven(data, me, &dir, &call),
        "left" => left(&dir, &call),
        "invariant" => invariant_cmd(data, me, &dir, &call),
        "report" => report(data, me, &dir, &call),
        _ => Err(no(
            "Not an Overnight command. `brigadier help overnight` lists them.",
        )),
    };
    crate::queue::wake::now();
    match done {
        Ok(text) => json!({"ok": true, "text": text, "overnight": load(&dir).row()}),
        Err(e) => refuse(&e.to_string()),
    }
}

struct Call<'a> {
    said: &'a str,
    flags: Vec<(&'a str, &'a str)>,
    accept_downgrade: bool,
}

impl Call<'_> {
    fn all(&self, name: &str) -> Vec<String> {
        (self.flags.iter())
            .filter(|(k, _)| *k == name)
            .map(|(_, v)| v.to_string())
            .collect()
    }
    fn one(&self, name: &str) -> Option<String> {
        self.all(name).pop()
    }
    fn need(&self, name: &str) -> io::Result<String> {
        self.one(name)
            .ok_or_else(|| no(&format!("{name} is needed.")))
    }
    fn words(&self, what: &str) -> io::Result<String> {
        match self.said {
            "" => Err(no(&format!("Say {what}, in quotes."))),
            said => Ok(said.into()),
        }
    }
}

fn no(why: &str) -> io::Error {
    io::Error::other(why)
}

fn in_night(o: &Overnight) -> io::Result<()> {
    match o.night() {
        true => Ok(()),
        false => Err(no("The night hasn't started: the user starts it.")),
    }
}

/// The done list, whole. A night the user started before one was in takes it once.
fn ready(dir: &Path, call: &Call) -> io::Result<String> {
    let (words, items) = (call.words("what you do alone")?, call.all("--item"));
    if items.is_empty() {
        return Err(no(
            "Give every part of the done list its own --item \"done when …\".",
        ));
    }
    change(dir, |o| {
        if o.night() && !o.items.is_empty() {
            return Err(no(
                "The done list was fixed when the night started. Prove a part, or leave it with why.",
            ));
        }
        (o.words, o.may, o.told) = (words, call.all("--may"), true);
        if let Some(stmt) = call.one("--invariant") {
            o.invariant = Some(Invariant {
                statement: stmt,
                ..Invariant::default()
            });
        }
        o.items = (items.into_iter())
            .map(|title| Item {
                title,
                ..Item::default()
            })
            .collect();
        if o.night() {
            return Ok("Kept. The night runs: go on.".into());
        }
        o.state = "ready".into();
        Ok("Kept, and shown to the user with Start night. End your turn with one line on what the night covers: only they start it, and they may press it before you finish, so don't say it waits or tell them to press anything. If they change the job, run it again with the whole list.".into())
    })
}

fn decided(dir: &Path, call: &Call) -> io::Result<String> {
    let d = Decision {
        title: call.words("what you decided")?,
        why: call.need("--why")?,
        other: call.need("--other")?,
    };
    // Its log note names the turn it was made in and the log's frame then, so a rewind past that
    // turn drops it, and a fork takes it with that turn, whenever it's logged [§8].
    let folded = core::fold(dir, true)?;
    let (turn, seq) = (folded.fold.turn.as_ref().map(|t| t.id.clone()), folded.seq);
    change(dir, |o| {
        in_night(o)?;
        let id = format!(
            "decided:{}:{}",
            turn.as_deref().unwrap_or(""),
            o.decided.len()
        );
        let decided = json!({"title": d.title, "why": d.why, "other": d.other});
        (o.notes).push(json!({"id": id, "decided": decided, "turn": turn, "seq": seq}));
        o.decided.push(d);
        Ok("Logged for the morning.".into())
    })
}

/// The part `call` names by its number, not yet closed by a proof.
fn part<'a>(o: &'a mut Overnight, call: &Call) -> io::Result<&'a mut Item> {
    in_night(o)?;
    let all = o.items.len();
    let at = (call.said.parse::<usize>().ok()).filter(|n| (1..=all).contains(n));
    let Some(at) = at else {
        return Err(no(&format!("Name the part by its number, 1 to {all}.")));
    };
    match &o.items[at - 1].proof {
        Some(_) => Err(no("That part is proven already.")),
        None => Ok(&mut o.items[at - 1]),
    }
}

fn proven(data: &Path, me: &str, dir: &Path, call: &Call) -> io::Result<String> {
    let (by, mut text) = (call.need("--by")?, call.need("--proof")?);
    let seen = reviewer(data, me, &by)?;
    let same = seen.heads == workers::at(data, me);
    // Each review of the part counts as one of its rounds; from its first, the newest one's
    // findings each fixed or rejected with a reason prove it with exceptions [D18].
    let (rounds, newest) = change(dir, |o| {
        let item = part(o, call)?;
        if !item.rounds.contains(&by) {
            item.rounds.push(by.clone());
        }
        Ok((item.rounds.len(), item.rounds.last() == Some(&by)))
    })?;
    let who = match seen.findings {
        0 if same => format!("Reviewed by {} · found nothing", seen.name),
        0 => return Err(no(OTHER)),
        n => {
            if !newest {
                return Err(no(
                    "A newer review of this part came after that one: answer its findings instead.",
                ));
            }
            let cwd = core::load(data, me)?.cwd;
            let (fixed, rejected) = (call.all("--fixed"), call.all("--rejected"));
            let list = answered(&cwd, &seen.heads, n, &fixed, &rejected)?;
            if fixed.is_empty() && !same {
                return Err(no(OTHER));
            }
            text = format!("{}\nExceptions:\n{list}", text.trim_end());
            format!(
                "Reviewed by {} · proven with exceptions in review round {rounds}: {} fixed after its review, {} rejected",
                seen.name,
                fixed.len(),
                rejected.len()
            )
        }
    };
    change(dir, |o| {
        let item = part(o, call)?;
        (item.proof, item.left) = (Some(Proof { by: who, text }), None);
        o.tries.open = 0;
        Ok(rest(o))
    })
}

const OTHER: &str =
    "That reviewer saw another commit than your branch is at now: have what it is now reviewed.";

/// Each of a review's `n` findings answered once, by its number: fixed in a commit on the branch
/// after what the review saw, or rejected with a reason. The exceptions, one line each.
fn answered(
    cwd: &str,
    seen: &Value,
    n: u64,
    fixed: &[String],
    rejected: &[String],
) -> io::Result<String> {
    let on = |a: &str, b: &str| workers::git(cwd, &["merge-base", "--is-ancestor", a, b]).is_some();
    // shortcut: commits are looked for in the session's own checkout only; upgrade for a review of several repos.
    let heads: Vec<&str> = (seen.as_object().into_iter().flatten())
        .filter_map(|(_, h)| h.as_str())
        .collect();
    let mut by = std::collections::BTreeMap::new();
    let all = (fixed.iter().map(|v| ("fixed", v))).chain(rejected.iter().map(|v| ("rejected", v)));
    for (how, v) in all {
        let (k, rest) = v.split_once(':').unwrap_or(("", ""));
        let (k, rest) = (k.trim().parse::<u64>().ok(), rest.trim());
        let Some(k) = k.filter(|k| (1..=n).contains(k) && !rest.is_empty()) else {
            return Err(no(&format!(
                "--{how} takes \"<n>: …\", n a finding's number, 1 to {n}, in the order the reviewer gave them."
            )));
        };
        let line = match how {
            "fixed" => {
                let sha = rest.split_whitespace().next().unwrap_or("");
                let after = heads.iter().all(|h| on(h, "HEAD") && !on(sha, h));
                if !on(sha, "HEAD") || !after {
                    return Err(no(&format!(
                        "Finding {k}'s commit {sha} isn't on your branch after what that reviewer saw."
                    )));
                }
                format!("- finding {k} fixed after its review: {rest}")
            }
            _ => format!("- finding {k} rejected: {rest}"),
        };
        if by.insert(k, line).is_some() {
            return Err(no(&format!(
                "Finding {k} is answered twice: give each one --fixed or --rejected, once."
            )));
        }
    }
    let missing: Vec<String> = (1..=n)
        .filter(|k| !by.contains_key(k))
        .map(|k| k.to_string())
        .collect();
    if !missing.is_empty() {
        return Err(no(&format!(
            "Not answered: finding {}. Give each finding --fixed \"<n>: <commit>\" or --rejected \"<n>: <why>\".",
            missing.join(", ")
        )));
    }
    Ok(by.into_values().collect::<Vec<_>>().join("\n"))
}

/// What a reviewer saw: its name, its count of findings and the commits it began at.
struct Seen {
    name: String,
    findings: u64,
    heads: Value,
}

/// Who proves a part: a reviewer of this session's, on another agent and company than the author's as Rust
/// picked it, finished, with its count of findings.
fn reviewer(data: &Path, me: &str, by: &str) -> io::Result<Seen> {
    let l = workers::link(data, by).filter(|l| !l.review.is_null() && l.review["plan"].is_null());
    let Some(l) = l.filter(|_| workers::below(data, me).iter().any(|r| r.wid == by)) else {
        return Err(no(
            "--by takes a reviewer of yours: `brigadier start --reviewing session \"<what to prove, by running it>\"`.",
        ));
    };
    if workers::over(data, me, by) && l.last["how"] != "finished" {
        return Err(no("That reviewer ended without finishing: start another."));
    }
    if l.last["how"] != "finished" || workers::owes(data, by) {
        return Err(no(
            "That reviewer hasn't finished. Its result comes to you by itself.",
        ));
    }
    // Its count as the switch's record of the worker it reviewed keeps it, else as its outcome note.
    let of = l.review["of"].as_str().unwrap_or("");
    let said = if l.review["switch"] == true {
        (workers::link(data, of).filter(|a| a.review["by"] == by))
            .and_then(|a| a.review["findings"].as_u64())
    } else {
        let into = if of == "session" { by } else { of };
        let mine = format!("{by}.");
        (workers::outcomes(data, into).into_iter().rev())
            .find(|n| {
                n["phase"] == "review" && n["id"].as_str().is_some_and(|i| i.starts_with(&mine))
            })
            .and_then(|n| n["findings"].as_u64())
    };
    let Some(findings) = said else {
        return Err(no(
            "That reviewer didn't say how many problems it found: have it reviewed again.",
        ));
    };
    let ran = |k: &str| l.ran[k].as_str().unwrap_or("").to_string();
    let name = [ran("name"), ran("model"), ran("agent")]
        .into_iter()
        .find(|n| !n.is_empty());
    Ok(Seen {
        name: name.unwrap_or_else(|| by.into()),
        findings,
        heads: l.review["heads"].clone(),
    })
}

fn left(dir: &Path, call: &Call) -> io::Result<String> {
    let left = Left {
        why: call.need("--why")?,
        next: call.one("--next"),
    };
    change(dir, |o| {
        let item = part(o, call)?;
        // Left already, only its words change: nothing moved.
        if item.left.replace(left).is_none() {
            o.tries.open = 0;
        }
        Ok(rest(o))
    })
}

fn rest(o: &Overnight) -> String {
    match o.open() {
        open if open.is_empty() => {
            "Kept. Every part is proven or left: run `brigadier overnight report`.".into()
        }
        open => format!("Kept. Still open: {}", open.join("; ")),
    }
}

fn invariant_cmd(data: &Path, me: &str, dir: &Path, call: &Call) -> io::Result<String> {
    let stmt = match call.said {
        "" => load(dir)
            .invariant
            .map(|i| i.statement)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| no("Say what must not break, in quotes."))?,
        s => s.to_string(),
    };
    let check_cmd = call.need("--check")?;
    let broken_cmd = call.need("--proves-broken")?;
    super::invariant::run(data, me, dir, stmt, check_cmd, broken_cmd)
}

fn report(data: &Path, me: &str, dir: &Path, call: &Call) -> io::Result<String> {
    let report = Report {
        summary: call.words("how it went")?,
        facts: call.all("--fact"),
        url: call.one("--url"),
        try_first: call.all("--try"),
    };
    let mut probe = load(dir);
    in_night(&probe)?;
    if probe.items.is_empty() {
        return Err(no(
            "There's no done list: run `brigadier overnight ready` first.",
        ));
    }
    let open = probe.open();
    if !open.is_empty() {
        return Err(no(&format!(
            "Not done: {}. Prove each, or leave it with why.",
            open.join("; ")
        )));
    }
    probe.report = Some(report.clone());
    let receipt = super::receipt::compute(data, me, &probe, false, None);
    let gate = super::receipt::report_gate_blockers(&receipt);
    if !gate.is_empty() && !call.accept_downgrade {
        return Err(no(&format!(
            "Receipt check refused report (verdict would be Needs work):\n- {}\nFix and re-verify before reporting, or re-run with --accept-downgrade to report honestly as Needs work.",
            gate.join("\n- ")
        )));
    }
    let verdict = receipt["verdict"].as_str().unwrap_or("needs_work");
    change(dir, |o| {
        in_night(o)?;
        o.report = Some(report);
        Ok(format!(
            "Kept (sealed verdict: {verdict}). The night ends as your turn does: end it now, with nothing left running."
        ))
    })
}
