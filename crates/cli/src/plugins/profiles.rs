//! Native MCP connection details for Add-ons: which provider profile has each server.

use super::str;
use brigadier_core::{self as core, Run, Spec, adapters, library};
use serde_json::{Value, json};
use std::path::Path;

fn label<'a>(id: &str, name: &'a str) -> &'a str {
    match (id.is_empty(), name.is_empty()) {
        (_, false) => name,
        (true, true) => "This computer's login",
        (false, true) => "Added account",
    }
}

fn source(server: &Value) -> Option<String> {
    let source = server["source"].as_str()?;
    Some(match source.strip_prefix("plugin ") {
        Some(key) => format!("{} plugin", library::plugin_name(key)),
        None => source.to_string(),
    })
}

fn named(server: &Value) -> String {
    library::key_name(str(&server["name"]))
}

fn same(server: &Value, item: &Value) -> bool {
    named(server) == named(item) || library::same(server, item)
}

/// An agent's profiles: the computer's login (id `""`), then each added account's, each as a
/// launch on it, with its name.
pub(super) fn of(data: &Path, agent: &dyn adapters::Adapter) -> Vec<(String, String, Run)> {
    let store = crate::accounts::load(data);
    let mut all = vec![];
    for (id, name) in crate::accounts::accounts_of(&store, agent.name()) {
        let account = match id.is_empty() {
            true => None,
            false => {
                let profile = agent.accounts();
                let Some(profile) =
                    profile.filter(|_| core::check_id(&id).is_ok() && !core::gone(data, &id))
                else {
                    continue;
                };
                Some((profile.var.to_string(), core::account_home(data, &id)))
            }
        };
        let mut run = Run::own_login(&Spec::default());
        run.account = account;
        all.push((id, name, run));
    }
    all
}

/// `/mcp`'s list for a chat on `agent` [#904]: each server its profile and folder hold, then the
/// library's on for its project, each with the connection the chat uses, as Plugins says one:
/// agent · profile, host · source (a URL by its host alone [D110, D112]).
pub fn servers(data: &Path, agent: &str, run: &Run, project: Option<&str>) -> Vec<Value> {
    let Some(agent) = adapters::get(agent) else {
        return vec![];
    };
    let mine = of(data, agent)
        .into_iter()
        .find(|(_, _, s)| s.account == run.account);
    let profile = mine.map_or_else(
        || label("", "").into(),
        |(id, name, _)| label(&id, &name).to_string(),
    );
    let removed = library::removed(data);
    let mut all: Vec<Value> = vec![];
    let mut own = agent.mcp_servers(run, &brigadier_core::projects::config_folder(data, project));
    // Those Add-ons holds off, everywhere, here or for this agent, show off as the agent has them;
    // of two of one name, the one on is it.
    let at = library::Place {
        project,
        agent: Some(agent.name()),
    };
    let off = super::off(data, at, agent, &own);
    own.sort_by_key(|s| off(s));
    let items = (library::on_for(data, at).into_iter()).filter(|i| i["kind"] == "server");
    let items = items.filter(|i| !own.iter().any(|s| same(s, i)));
    for (s, source) in (own.iter().map(|s| (s.clone(), source(s)))).chain(items.map(|i| (i, None)))
    {
        let name = str(&s["name"]);
        if name.is_empty()
            || removed.contains(&format!("server:{}", named(&s)))
            || all.iter().any(|a| a["name"] == name)
        {
            continue;
        }
        all.push(
            json!({"name": name, "agent": agent.label(), "profile": profile, "source": source,
            "host": s["url"].as_str().and_then(library::host), "on": s["enabled"] != false && !off(&s)}),
        );
    }
    all
}
