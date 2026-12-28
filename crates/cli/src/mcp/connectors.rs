//! Servers a chat reaches through an agent CLI's own sign-in, in `brigadier mcp` [D60, D27]: an
//! account's connectors its CLI holds by itself (its web account's), a server only an agent can load
//! (legacy SSE, a `${VAR}` it expands), and a library server Brigadier holds no sign-in for, which
//! goes through whichever agent holds one (`through.rs`) [D37]. Each `tools` or `call` is that
//! CLI's direct call (Codex's apps), else a cheap helper child on that account (claude.ai's
//! connectors), which has that server's tools and ToolSearch alone, started as a skill run is.

use super::through;
use brigadier_core::adapters::{self, Adapter};
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::path::Path;
use std::time::{Duration, Instant};

/// A login a chat could go on to: its agent and account ("" the computer's login) [D225].
pub(super) type On<'a> = Option<(&'a str, &'a str)>;

/// What an agent is told while the user keeps the connectors of their agent accounts off.
const OFF: &str = "Connectors from the user's agent accounts are off. If the task needs one: `brigadier offer connectors --why \"…\"`.";

/// The connectors `listed` found, as servers.
#[derive(Default)]
pub(super) struct Listed {
    pub servers: Vec<Value>,
    /// Why some may be missing, a line each: off, still loading, signed out, a failed read.
    pub notes: Vec<String>,
    /// The agents whose connectors aren't known now, by name.
    pub unread: Vec<&'static str>,
}

/// The most a direct call waits for its server's answer.
const CALL: Duration = Duration::from_secs(60);

/// The agents whose CLI runs a helper turn for a call.
pub(super) fn helpers() -> impl Iterator<Item = &'static dyn Adapter> {
    reaching().filter(|a| a.reach().is_some_and(|r| r.helper().is_some()))
}

/// The agents whose CLI reaches a server or connector for a call, by a helper turn or directly.
fn reaching() -> impl Iterator<Item = &'static dyn Adapter> {
    (adapters::all().into_iter()).filter(|a| a.reach().is_some())
}

/// The caller as it runs, its live agent and account, which its saved spec doesn't hold, or as it
/// would on `on`; then each agent that reaches one on the account a call runs on there
/// (`routing::account_for`, as it's pinned to).
pub(super) fn runs(data: &Path, spec: Option<&core::Spec>, on: On) -> Vec<core::Run> {
    let f = spec.and_then(|s| Some((s, core::fold(&s.dir, true).ok()?.fold)));
    let Some((s, mut f)) = f else {
        return vec![];
    };
    if let Some((agent, account)) = on {
        (f.picked, f.backend) = (None, agent.into());
        let _ = match account {
            "" => f.accounts.remove(agent),
            a => f.accounts.insert(agent.into(), a.into()),
        };
    }
    let agent = crate::models::next_agent(s, &f).to_string();
    let mut run = core::as_run(s, &f, &agent, None);
    run.backend = agent;
    let mut all = vec![run];
    for a in reaching() {
        let id = crate::routing::account_for(data, s, &f, a.name());
        let mut child = core::as_run(s, &f, a.name(), Some(&id));
        child.backend = a.name().into();
        all.push(child);
    }
    all
}

/// The servers and connectors session `me` would reach on `agent`'s login `account` and not on its
/// own (`gained`), and the reverse (`lost`), by name [D225].
pub fn changes(data: &Path, me: &str, agent: &str, account: &str) -> Value {
    let (now, _, here) = super::servers(data, me, None);
    let (then, _, there) = super::servers(data, me, Some((agent, account)));
    // Connectors not read on either login are no change to tell of.
    let unread = [here.unread, there.unread].concat();
    let names = |all: Vec<Value>| -> std::collections::BTreeSet<String> {
        (all.iter())
            .filter(|s| {
                !unread
                    .iter()
                    .any(|a| s["account"] == true && s["via"] == *a)
            })
            .filter_map(|s| s["name"].as_str().map(String::from))
            .collect()
    };
    let (now, then) = (names(now), names(then));
    json!({"gained": then.difference(&now).collect::<Vec<_>>(), "lost": now.difference(&then).collect::<Vec<_>>()})
}

/// Agent `a`'s servers as the account it runs on here has them: an added one's config as it
/// would load it.
pub(super) fn own(runs: &[core::Run], a: &dyn Adapter, folder: &Path) -> Vec<Value> {
    let on = |s: &&core::Run| s.backend == a.name() && s.account.is_some();
    match runs.iter().find(on) {
        Some(s) => a.mcp_profile(s, Some(folder)),
        None => a.mcp_servers(folder),
    }
}

/// The connectors each agent's CLI holds by itself on the account a call runs on; none, and no CLI
/// asked, while the user keeps them off.
pub(super) fn listed(data: &Path, me: &str, on: On) -> Listed {
    let mut all = Listed::default();
    if !adapters::account_connectors(data) {
        all.notes.push(OFF.into());
        return all;
    }
    let spec = core::load(data, me).ok();
    let runs = runs(data, spec.as_ref(), on);
    for a in reaching() {
        let run = runs.iter().skip(1).find(|r| r.backend == a.name());
        // Not a login Remove took, whose own config this reads with no account [#1056].
        if run.is_none_or(|r| r.account.is_none()) && core::account::login_off(data, a.name()) {
            continue;
        }
        let by = a.label();
        let held = a.reach().map(|r| r.connectors(run)).unwrap_or_default();
        for name in held.names {
            all.servers.push(json!({"name": name, "agent": by, "via": a.name(), "command": format!("its connector, called through {by}"), "connector": true, "account": true}));
        }
        all.notes.extend(held.note);
        if held.unread {
            all.unread.push(a.name());
        }
    }
    all
}

/// `mcp tools <server> [<tool>]` and `mcp call <server> <tool> ['<json>']` for a server reached
/// through an agent's sign-in; None for any other server or command.
pub fn run(
    data: &Path,
    me: &str,
    args: &[String],
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Option<Value> {
    let words: Vec<&str> = (args.iter().skip(1).map(String::as_str))
        .filter(|a| *a != "--json")
        .collect();
    let (s, tool, rest) = match words.as_slice() {
        ["tools", s, only @ ..] if only.len() <= 1 => (*s, only.first().copied(), None),
        ["call", s, tool, rest @ ..] if rest.len() <= 1 => (*s, Some(*tool), Some(rest.first())),
        _ => return None,
    };
    let (all, cwd, _) = super::servers(data, me, None);
    let server = super::named(&all, s).filter(|c| c["connector"] == true)?;
    let args = match rest {
        None => json!({}),
        Some(given) => {
            let given = given.map_or(Ok(json!({})), |a| serde_json::from_str::<Value>(a));
            let Some(given) = given.ok().filter(Value::is_object) else {
                return Some(
                    json!({"ok": false, "error": "Its arguments are one JSON object, in single quotes: '{\"key\": \"value\"}'."}),
                );
            };
            given
        }
    };
    let kept = picked(data, me, server);
    let (agent, account, name) = match server["through"] == true {
        true if kept.is_some() => kept?,
        true => {
            let way = match through::pick(data, &cwd.display().to_string(), server) {
                Ok(w) => w,
                Err(line) => {
                    let error = format!("{line} {}", through::asks(server));
                    return Some(json!({"ok": false, "error": error}));
                }
            };
            // Its caller stopped while the sign-ins were checked: nothing starts for it.
            if !here() {
                return Some(json!({"ok": false, "error": "Stopped before this call started."}));
            }
            if way.agent.reach().is_some_and(|r| r.helper().is_none()) {
                let by = through::through(&way);
                let given = rest.map(|_| &args);
                return Some(direct(way.agent, &way.spec, &way.name, tool, given, s, &by));
            }
            let pick = json!({"agent": way.agent.name(), "account": way.account, "name": way.name});
            let _ = std::fs::write(pick_file(data, me, server), pick.to_string());
            (way.agent.name(), Some(way.account), way.name)
        }
        false => {
            let (via, name) = (
                adapters::get(server["via"].as_str()?)?,
                server["name"].as_str()?,
            );
            // An account's own app its CLI calls directly, on the account `listed` read it from.
            if via.reach().is_some_and(|r| r.helper().is_none()) {
                let spec = core::load(data, me).ok();
                let runs = runs(data, spec.as_ref(), None);
                let run = runs.into_iter().skip(1).find(|r| r.backend == via.name());
                let given = rest.map(|_| &args);
                let run = run.unwrap_or_else(|| core::Run::own_login(&core::Spec::default()));
                return Some(direct(via, &run, name, tool, given, s, via.label()));
            }
            (via.name(), None, name.into())
        }
    };
    let ask = match (tool, rest) {
        (Some(t), None) => format!(
            "Reply with the name, description and input schema of the {name} connector's tool {t}, nothing else. Search for it first if your tools defer it."
        ),
        (None, _) => format!(
            "List every tool of the {name} connector, one per line: its name exactly as your tool list has it, less only the server's own prefix (`mcp__<server>__` or `<server>.`), two spaces, and its description's first sentence. Nothing else."
        ),
        (Some(t), Some(_)) => format!(
            "A new call, apart from any before it, even one the same: call the {name} connector's tool {t} now, once, with exactly these arguments: {args}"
        ),
    };
    let call = rest.is_some();
    let mut v =
        crate::workers::skill::connector(data, me, agent, account, (&name, call), &ask, rows, here);
    let label = crate::plugins::label(server);
    // An account's own connector is signed in to in its agent, a library one on its page [D72].
    let via =
        (server["via"].as_str()).and_then(|v| crate::accounts::agents().find(|a| a.name() == v));
    let fix = via.map_or(
        format!("`brigadier offer mcp \"{label}\" --why \"…\"` asks the user to sign in"),
        |a| format!("the user checks its sign-in in {}", a.label()),
    );
    let tool = tool.unwrap_or("");
    let row = v.as_object_mut().and_then(|o| o.remove("row"));
    let out = match (v["stopped"].as_u64(), row) {
        (Some(secs), _) => json!({"ok": false, "error": format!(
            "{label} didn't answer within {secs} s, so the call was stopped. Try again; if it stays so, {fix}."
        )}),
        // The call's answer is its tool's own output, never the helper's words about it.
        (_, Some(r)) if r["progress"] == "done" => {
            json!({"ok": true, "text": crate::agent::cap(r["output"].as_str().unwrap_or(""))})
        }
        (_, Some(r)) => json!({"ok": false, "error": format!(
            "{label}'s {tool} failed: {}", r["output"].as_str().unwrap_or("")
        )}),
        // One with no such call had no tool to call (its server didn't connect) and may have
        // made an answer up.
        (_, None) if call && v["ok"] == true => json!({"ok": false, "error": format!(
            "{label} didn't run {tool}: its connector didn't connect for the agent. Try again; if it stays so, {fix}."
        )}),
        _ => v,
    };
    // A call that didn't go well checks the sign-in again next time.
    if out["ok"] != true {
        let _ = std::fs::remove_file(pick_file(data, me, server));
    }
    Some(out)
}

/// `agent`'s direct call of `name` on `spec`'s account, no model turn; `s` as the caller named it,
/// reached through `by`.
fn direct(
    agent: &dyn Adapter,
    spec: &core::Run,
    name: &str,
    tool: Option<&str>,
    args: Option<&Value>,
    s: &str,
    by: &str,
) -> Value {
    let Some(r) = agent.reach() else {
        return json!({"ok": false, "error": format!("{s}: {} has no direct call.", agent.label())});
    };
    match r.call(spec, name, tool, args, Instant::now() + CALL) {
        Ok(t) => json!({"ok": true, "text": crate::agent::cap(&t)}),
        Err(e) => json!({"ok": false, "error": format!("{s} through {by}: {e}")}),
    }
}

/// Where a chat keeps the agent, account and name its last check picked for `server`.
fn pick_file(data: &Path, me: &str, server: &Value) -> std::path::PathBuf {
    let name: String = (server["name"].as_str().unwrap_or("").chars())
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    core::session_dir(data, me).join(format!("connector-{name}.pick"))
}

/// The last check's pick, while its helper is alive: no check again [D62]. One gone stale (a
/// sign-out since) ends in the call's own failure line, which drops it.
fn picked(data: &Path, me: &str, server: &Value) -> Option<(&'static str, Option<String>, String)> {
    let p: Value =
        serde_json::from_slice(&std::fs::read(pick_file(data, me, server)).ok()?).ok()?;
    let agent = adapters::get(p["agent"].as_str()?)?.name();
    let (account, name) = (p["account"].as_str()?, p["name"].as_str()?);
    crate::workers::skill::kept(data, me, agent, account, name)
        .then(|| (agent, Some(account.into()), name.into()))
}

/// The agent the chat's last check picked for `server`, while its helper lives: the / menu's
/// "Through ‹agent›", never a check of its own [D58].
pub(crate) fn picked_by(data: &Path, me: &str, server: &Value) -> Option<&'static str> {
    picked(data, me, server).and_then(|(agent, ..)| Some(adapters::get(agent)?.label()))
}
