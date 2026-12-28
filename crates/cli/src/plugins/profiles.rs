//! Native MCP connection details for Settings › Plugins: which provider profile has each server.

use super::{folders_of, str};
use brigadier_core::{self as core, Run, Spec, adapters, library, projects::Project};
use serde_json::{Value, json};
use std::collections::BTreeMap;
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
        Some(key) => format!("{} plugin", key.split('@').next().unwrap_or(key)),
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

/// Each library server's native connections, by its key: the agent, profile, source file and
/// host that configure it, never a secret. `plugins sync` brings every profile's into the library.
pub(super) fn settings(
    data: &Path,
    projects: &[Project],
    items: &[Value],
) -> BTreeMap<String, Vec<Value>> {
    let removed = library::removed(data);
    let mut details = BTreeMap::<String, Vec<Value>>::new();
    let folders: Vec<_> = projects
        .iter()
        .filter(|p| p.trusted == Some(true))
        .flat_map(|p| folders_of(p).into_iter().map(move |folder| (&p.id, folder)))
        .collect();

    for agent in crate::setup::available() {
        for (id, name, spec) in of(data, agent) {
            let profile = label(&id, &name);
            let home = agent.mcp_profile(&spec, None);
            let local = folders.iter().flat_map(|(project, folder)| {
                agent
                    .mcp_profile(&spec, Some(folder))
                    .into_iter()
                    .filter(|s| !home.contains(s))
                    .map(move |s| (project.as_str(), s))
            });
            for (place, server) in local.chain(home.iter().cloned().map(|s| ("", s))) {
                let name = named(&server);
                if name.is_empty() || removed.contains(&format!("server:{name}")) {
                    continue;
                }
                let Some(item) = (items.iter()).find(|i| i["kind"] == "server" && same(&server, i))
                else {
                    continue;
                };
                let status = match server["enabled"] == false {
                    true => "off",
                    false => "unknown",
                };
                let connection = json!({"agent": agent.label(), "profile": profile,
                    "source": source(&server), "host": server["url"].as_str().and_then(library::host),
                    "provider": agent.name(), "account": id, "name": str(&server["name"]),
                    "place": place, "status": status});
                let connections = details.entry(str(&item["key"]).to_string()).or_default();
                if !connections.contains(&connection) {
                    connections.push(connection);
                }
            }
        }
    }
    details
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
    let own = agent.mcp_profile(run, Some(Path::new(&run.cwd)));
    // Those Settings › Plugins holds off, everywhere or for this project, show off as the agent has them.
    let off = library::own_off(data, project, &own);
    let items = (library::on_for(data, project).into_iter()).filter(|i| i["kind"] == "server");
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
            "host": s["url"].as_str().and_then(library::host), "on": s["enabled"] != false && !off.iter().any(|o| o == name)}),
        );
    }
    all
}
