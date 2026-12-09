//! A library server Brigadier holds no sign-in for, reached through whichever agent CLI holds one
//! on one of its accounts [D27]: each installed agent with a reach, on each account in Settings ›
//! Accounts' order, checked at once under one deadline; a direct call before a helper turn, then
//! that order [D37]. None: one line naming where to sign in, within the deadline [D25].

use brigadier_core::Spec;
use brigadier_core::adapters::{self, Adapter, reach::Hold};
use serde_json::Value;
use std::path::Path;
use std::time::{Duration, Instant};

/// The most every check together takes, only a hung CLI's bound: each answers when its checks
/// are done. A status check measured 1.2 to 3.1 s on a clean home, 2.5 to 4.5 s on a real one
/// with its plugins under load, which a 4 s bound failed.
const CHECK: Duration = Duration::from_secs(10);

/// The agent and account that holds it, and the server's name in that CLI.
pub(crate) struct Way {
    pub agent: &'static dyn Adapter,
    pub account: String,
    pub spec: Spec,
    pub name: String,
    /// The account's name in Settings › Accounts, "" the computer's own login.
    pub shown: String,
}

/// Its way, or the one line that says why there's none.
pub(crate) fn pick(data: &Path, cwd: &str, server: &Value) -> Result<Way, String> {
    let until = Instant::now() + CHECK;
    let v = crate::accounts::load(data);
    let each: Vec<(&'static dyn Adapter, String, String, Spec)> = (crate::accounts::agents())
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
        true => format!(
            "{label} isn't signed in on any of your agents. Open Settings › Plugins › {label} to sign in."
        ),
        false => format!(
            "{label}'s sign-in couldn't be checked in time ({}), and no other agent of yours is signed in to it. Try again, or open Settings › Plugins › {label}.",
            unknown.join("; ")
        ),
    })
}

/// Its state for `mcp list` and the `/` menu: "ready through …", or the reason there's none.
pub(crate) fn state(data: &Path, cwd: &str, server: &Value) -> String {
    match pick(data, cwd, server) {
        Ok(w) => format!("ready through {}", through(&w)),
        Err(line) => line,
    }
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
    match pick(data, "", server) {
        Ok(w) => serde_json::json!({"through": through(&w)}),
        Err(line) => serde_json::json!({"line": line, "steps": steps(server)}),
    }
}

/// Each installed agent's own sign-in step for it, for Settings › Plugins [D38].
pub(crate) fn steps(server: &Value) -> Vec<String> {
    let label = crate::plugins::label(server);
    (adapters::all().into_iter())
        .filter(|a| a.exe().is_some())
        .filter_map(|a| a.reach()?.step(&label))
        .collect()
}
