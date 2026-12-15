//! `fork <id> --check <cid>`: what the Fork menu offers on an answer, `--latest` on its latest; `fork <id> <new-id> --at <cid>
//! [--where worktree|here|chat] [--fingerprint F] [--to B --model M [--effort E] [--fast]]`: the
//! fork, on agent B's model M (on its fast tier with `--fast`) when picked [D1081], settled and fenced on the answer's source
//! [D1063, D1089]. Run again under the same ids, it finishes or rolls back what its record proves.

use crate::{USAGE, arg, flag, has, owner, rewind, title};
use brigadier_core::fork::{self, Ask};
use brigadier_core::{self as core, check_id};
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::Path;

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    run_named(data, args, None)
}

pub(crate) fn run_named(data: &Path, args: &[String], name: Option<&str>) -> io::Result<Value> {
    let spec = core::load(data, arg(args, 1)?)?;
    if let Some(at) = flag(args, "--check") {
        check_id(at)?;
        let s = fork::source(data, &spec, at)?;
        return Ok(fork::offer(data, &spec, &s, at));
    }
    // `fork <id> --latest`: the same check on its latest answer, named in `at` [D3105].
    if has(args, "--latest") {
        let Some(at) = fork::latest(&spec) else {
            return Ok(
                json!({"ok": false, "error": "none", "message": "No answer to fork from yet."}),
            );
        };
        let mut offer = fork::offer(data, &spec, &fork::source(data, &spec, &at)?, &at);
        offer["at"] = at.into();
        return Ok(offer);
    }
    let new = arg(args, 2)?;
    let at = flag(args, "--at").ok_or_else(|| io::Error::other(USAGE))?;
    check_id(new)?;
    check_id(at)?;
    let mut s = fork::source(data, &spec, at)?;
    // The fork's start is checked against the rules, as every launch is [D376].
    s.src.rules = Some(crate::routing::launch);
    // A fork cut short, this one's earlier try too, finishes or rolls back first [D54].
    rewind::settled(data, &s.src)?;
    // A night's decision still waiting for the next pass is logged first, so the copy has it in
    // place; one that can't be yet stays waiting, as it would without the fork [§8].
    let _ = crate::overnight::settle(data, &s.src.id);
    if fork::record(&core::session_dir(data, new)).is_some() {
        return Ok(json!({"ok": true, "session": new}));
    }
    let named = fs::read_to_string(s.src.dir.join("title")).ok();
    let named = named.filter(|t| !t.is_empty()).unwrap_or_else(|| {
        let mut first = String::new();
        let _ = core::read(&s.src.dir, |item| {
            if first.is_empty() && item["kind"] == "input" && item["origin"] == "user" {
                let sent = [core::message::sent(&s.src.dir)];
                first = title::of(item["text"].as_str().unwrap_or(""), &item["parts"], &sent);
            }
        });
        first
    });
    let call_in = |id: &str, req: Value| {
        owner::ensure(data, &core::load(data, id)?)?;
        owner::call(data, id, req)
    };
    let offer_agent = fork::offer(data, &spec, &s, at)["agent"]
        .as_str()
        .map(String::from);
    let to_account = flag(args, "--to")
        .filter(|b| offer_agent.as_deref() != Some(*b))
        .filter(|b| core::adapters::get(b).is_some_and(|a| a.accounts().is_some()))
        .map(|b| -> io::Result<String> {
            if let Some(id) = flag(args, "--account") {
                return Ok(id.to_string());
            }
            let probe = core::Spec {
                backend: b.into(),
                cwd: s.src.cwd.clone(),
                model: flag(args, "--model").map(String::from),
                effort: flag(args, "--effort").map(String::from),
                ..Default::default()
            };
            crate::accounts::placed(data, probe, "chat")
                .map(|(placed, _)| placed.starts_on.unwrap_or_default())
                .map_err(io::Error::other)
        })
        .transpose()?;
    let ask = Ask {
        fork: new,
        title: &name.map_or_else(|| format!("Fork of {named}"), String::from),
        at,
        place: flag(args, "--where"),
        fingerprint: flag(args, "--fingerprint"),
        to: match (flag(args, "--to"), flag(args, "--model")) {
            (Some(b), Some(m)) => Some((b, m, flag(args, "--effort"), has(args, "--fast"))),
            (None, None) => None,
            _ => return Err(io::Error::other(USAGE)),
        },
        account: to_account.as_deref(),
    };
    fork::fork(data, &spec, &s, &ask, &call_in)
}
