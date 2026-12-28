//! A library server Brigadier holds no sign-in for, reached through whichever agent CLI holds one
//! on one of its accounts [D27]: each installed agent with a reach, on each account in Settings ›
//! Accounts' order, checked at once under one deadline; a direct call before a helper turn, then
//! that order [D37]. None: one line naming where to sign in, within the deadline [D25].

use brigadier_core::Run;
use brigadier_core::adapters::{self, Adapter, reach::Hold, reach::SignIn};
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The most every check together takes, only a hung CLI's bound: each answers when its checks
/// are done. A status check measured 1.2 to 3.1 s on a clean home, 2.5 to 4.5 s on a real one
/// with its plugins under load, which a 4 s bound failed.
const CHECK: Duration = Duration::from_secs(10);
/// The most a sign-in's preparing takes: installing its plugin, or a CLI listing its own afresh.
const SIGN_IN: Duration = Duration::from_secs(150);
/// Each agent's last Cancel from the page, held while a sign-in starts its CLI or a Cancel stops
/// it: a sign-in cancelled while it prepared never starts its CLI.
static CANCELLED: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

/// The agent and account that holds it, and the server's name in that CLI.
pub(crate) struct Way {
    pub agent: &'static dyn Adapter,
    pub account: String,
    pub spec: Run,
    pub name: String,
    /// The account's name in Settings › Accounts, "" the computer's own login.
    pub shown: String,
}

/// Its way, or the one line that says why there's none.
pub(crate) fn pick(data: &Path, cwd: &str, server: &Value) -> Result<Way, String> {
    let until = Instant::now() + CHECK;
    let v = crate::accounts::load(data);
    let each: Vec<(&'static dyn Adapter, String, String, Run)> = (crate::accounts::agents())
        .filter(|a| a.reach().is_some() && a.exe().is_some())
        .flat_map(|a| {
            (crate::accounts::accounts_of(&v, a.name()).into_iter()).map(move |(id, shown)| {
                let mut spec = crate::accounts::on_account(a, data, &id, cwd);
                spec.backend = a.name().into();
                (a, id, shown, spec)
            })
        })
        .collect();
    let held: Vec<Hold> = std::thread::scope(|s| {
        let runs: Vec<_> = (each.iter())
            .map(|(a, _, _, spec)| s.spawn(move || a.reach().map(|r| r.holds(spec, server, until))))
            .collect();
        (runs.into_iter())
            .map(|r| r.join().ok().flatten().unwrap_or(Hold::Not))
            .collect()
    });
    let mut found: Vec<(Way, bool)> = vec![];
    let mut unknown = vec![];
    for ((agent, account, shown, spec), hold) in each.into_iter().zip(held) {
        match hold {
            Hold::Signed(name) => {
                let direct = agent.reach().is_some_and(|r| r.helper().is_none());
                found.push((
                    Way {
                        agent,
                        account,
                        spec,
                        name,
                        shown,
                    },
                    direct,
                ));
            }
            Hold::Unknown(why) => unknown.push(why),
            Hold::Not => {}
        }
    }
    // Stable: a direct call first, else Settings › Accounts' order.
    found.sort_by_key(|(_, direct)| !direct);
    if let Some((way, _)) = found.into_iter().next() {
        return Ok(way);
    }
    let label = crate::plugins::label(server);
    Err(match unknown.is_empty() {
        true => format!("{label} isn't signed in on any of your agents."),
        false => format!(
            "{label}'s sign-in couldn't be checked in time ({}), and no other agent of yours is signed in to it. Try again.",
            unknown.join("; ")
        ),
    })
}

/// Its state for `mcp list` and the `/` menu: "ready through …", or the reason there's none.
pub(crate) fn state(data: &Path, cwd: &str, server: &Value) -> String {
    match pick(data, cwd, server) {
        Ok(w) => format!("ready through {}", through(&w)),
        Err(line) => format!("{line} {}", asks(server)),
    }
}

/// How an agent gets it signed in.
pub(super) fn asks(server: &Value) -> String {
    let label = crate::plugins::label(server);
    format!("`brigadier offer mcp \"{label}\" --why \"…\"` asks the user to sign in.")
}

/// "‹agent› (Work)", or "‹agent› (this computer's login)".
pub(crate) fn through(w: &Way) -> String {
    let shown = match w.shown.as_str() {
        "" if w.account.is_empty() => "this computer's login",
        "" => "an added account",
        s => s,
    };
    format!("{} ({shown})", w.agent.label())
}

/// Settings › Plugins' state for one: through whom it's reached, else the line and each installed
/// agent's own sign-in step [D38, D58].
pub(crate) fn page(data: &Path, server: &Value) -> Value {
    // A sign-in's terminal that ended is closed here, as the page checks after it, its failure
    // kept to say [D35, D72].
    let mut failed = None;
    for a in adapters::all() {
        let run = crate::setup::run_state(data, &run_id(a), None);
        let bad = run["code"].as_i64().is_some_and(|c| c != 0) || !run["signal"].is_null();
        if run["running"] == false && bad {
            let why = run["reason"]
                .as_str()
                .unwrap_or("it ended before it finished");
            failed = Some(format!("{}'s sign-in didn't finish: {why}", a.label()));
        }
        let _ = crate::setup::still_running(data, &run_id(a));
    }
    match pick(data, "", server) {
        Ok(w) => serde_json::json!({"through": through(&w)}),
        Err(line) => serde_json::json!({"line": line, "steps": steps(server), "failed": failed}),
    }
}

/// Each agent's own sign-in step for it, and whether its CLI is here to run it from the page
/// [D38, D72].
pub(crate) fn steps(server: &Value) -> Vec<Value> {
    let label = crate::plugins::label(server);
    (adapters::all().into_iter())
        .filter_map(|a| {
            let step = a.reach()?.step(&label)?;
            Some(serde_json::json!({"agent": a.name(), "label": a.label(), "step": step, "here": a.exe().is_some()}))
        })
        .collect()
}

/// Starts `agent`'s own sign-in to it on its first account in Settings › Accounts: its CLI in a
/// setup terminal, or the page to open [D72]. The page checks again till it's reached.
pub(crate) fn sign_in(data: &Path, server: &Value, agent: &str) -> std::io::Result<Value> {
    let no = |why: String| std::io::Error::other(why);
    let started = Instant::now();
    let a = (crate::accounts::agents())
        .find(|a| a.name() == agent)
        .ok_or_else(|| no(format!("No agent named {agent}.")))?;
    let reach = a
        .reach()
        .ok_or_else(|| no(format!("{} can't sign in to it.", a.label())))?;
    let exe = a
        .exe()
        .ok_or_else(|| no(format!("{} isn't installed.", a.label())))?;
    let v = crate::accounts::load(data);
    // None with its login removed and no account added: not on that login [#1056].
    let (first, _) = (crate::accounts::accounts_of(&v, a.name())
        .into_iter()
        .next())
    .ok_or_else(|| no(crate::accounts::no_account(a, "sign-in")))?;
    let spec = crate::accounts::on_account(a, data, &first, "");
    // Its plugin is named as the catalog names the service, whatever the user called the server.
    let mut server = server.clone();
    if let Some(e) = crate::plugins::catalog::entry(&server) {
        server["name"] = e["id"].clone();
    }
    match reach
        .sign_in(&spec, &server, Instant::now() + SIGN_IN)
        .map_err(no)?
    {
        SignIn::Open(page) => Ok(serde_json::json!({"ok": true, "open": page})),
        SignIn::Run(args) => {
            let mut cancelled = CANCELLED.lock().unwrap_or_else(|e| e.into_inner());
            if (cancelled.get_or_insert_default().get(agent)).is_some_and(|&at| at > started) {
                return Ok(serde_json::json!({"ok": true}));
            }
            let id = run_id(a);
            // A click again starts afresh: one left waiting on a browser closed is stopped, as
            // the page's Cancel stops it.
            let _ = crate::setup::close(data, &id);
            let mut setup = Run::own_login(&crate::setup::setup_spec(a, &id, "sign-in"));
            setup.account = spec.account;
            let env = adapters::base_env(&setup, &exe, &a.keys());
            let argv = std::iter::once(exe.display().to_string())
                .chain(args)
                .collect();
            crate::setup::in_terminal(data, &setup, argv, env, None, None)
        }
    }
}

/// Stops `agent`'s sign-in started from the page: its CLI's terminal is closed, so a retry starts
/// afresh and the page's next check reports no failure.
pub(crate) fn cancel(data: &Path, agent: &str) -> std::io::Result<Value> {
    let a = (adapters::all().into_iter())
        .find(|a| a.name() == agent)
        .ok_or_else(|| std::io::Error::other(format!("No agent named {agent}.")))?;
    let mut cancelled = CANCELLED.lock().unwrap_or_else(|e| e.into_inner());
    cancelled
        .get_or_insert_default()
        .insert(agent.into(), Instant::now());
    crate::setup::close(data, &run_id(a))?;
    Ok(serde_json::json!({"ok": true}))
}

/// An agent's server sign-in's setup run, apart from its own sign-in's.
fn run_id(a: &dyn Adapter) -> String {
    format!("{}{}-server", brigadier_core::SETUP, a.name())
}
