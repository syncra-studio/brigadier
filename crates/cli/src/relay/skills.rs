//! What `brigadier skill` lists [D60, D407]: the library's skills on for the caller's project, then
//! each agent's own `/` list as Brigadier keeps it for the project (Claude's bundled skills and
//! Codex's plugin skills among them), by name once, each with the agents it runs on (`on`). Another
//! agent's built-in commands are its own: a caller sees and runs only its own agent's [D160].

use brigadier_core::library::Hidden;
use brigadier_core::{self as core, adapters};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// Never run for an agent: they sign out, change the user's settings or consents, or bill a
/// cloud review [D60].
pub(crate) const NEVER: [&str; 4] = ["ultrareview", "logout", "config", "design-consent"];

/// Each item: its name, description, the agents it runs on (`on`), and each one's kind and file
/// (`by`); `path`, the first file, for `brigadier skill <name>`; `yours`, the user's own, first.
pub(crate) fn all(data: &Path, me: &str) -> (Vec<Value>, Hidden) {
    let spec = core::load(data, me).ok();
    // The agent running the caller, a switch it waits for not yet; none for a terminal outside
    // any session, which sees every agent's.
    let mine = (spec.as_ref()).and_then(|s| {
        let f = core::fold(&s.dir, true).ok()?.fold;
        Some(if f.backend.is_empty() {
            s.backend.clone()
        } else {
            f.backend
        })
    });
    let project = spec
        .as_ref()
        .and_then(|s| core::library::scope(s).map(String::from));
    let cwd = (spec.as_ref()).map_or_else(PathBuf::new, |s| core::standing::rules::home(s).0);
    // An untrusted project's folder is never read [D166].
    let folder = Some(cwd.as_path())
        .filter(|_| !spec.as_ref().is_some_and(|s| core::projects::held(data, s)));
    let plugins = adapters::user_hooks();
    // What a chat's text can name, from its own folder and accounts, before what each agent listed.
    let reads = (spec.as_ref()).map_or_else(Vec::new, core::library::skills);
    let hidden = core::library::hidden(data, project.as_deref());
    // shortcut: the test agent is no agent to run a skill on; drop this if it ever needs one.
    let agents = adapters::all().into_iter().filter(|a| a.name() != "fake");
    // A library skill runs on any of them, its file given to the child (`skill::first`).
    let mut all: Vec<Value> = (core::library::on_for(data, project.as_deref()).into_iter())
        .filter(|i| i["kind"] == "skill")
        .map(|i| {
            let read = reads.iter().find(|k| k["name"] == i["name"]);
            let path = read.map_or_else(
                || json!(Path::new(i["path"].as_str().unwrap_or("")).join("SKILL.md")),
                |k| k["path"].clone(),
            );
            let by: serde_json::Map<String, Value> = (agents.clone())
                .map(|a| (a.name().into(), json!({"kind": "skill", "path": path})))
                .collect();
            json!({"name": i["name"], "path": path, "on": by.keys().collect::<Vec<_>>(), "by": by, "yours": true})
        })
        .collect();
    let library = all.len();
    for a in agents {
        // The project's kept `/` list, else the agent's own for the caller's folder.
        let listed = match &project {
            Some(p) => {
                let args = ["commands", "@home", "--backend", a.name(), "--project", p];
                let reply = crate::commands::run(data, &args.map(String::from));
                reply.map(|mut r| r["commands"].take()).unwrap_or_default()
            }
            None => json!(a.fixed_commands(folder, None)),
        };
        let own = reads.iter().filter(|k| k["agent"] == a.name()).cloned();
        let listed = listed.as_array().cloned().unwrap_or_default();
        let mut listed: Vec<Value> = own.chain(listed).collect();
        core::library::unique(&mut listed);
        if mine.as_deref().is_some_and(|m| m != a.name()) {
            listed = a.lent(listed);
        }
        for mut k in listed {
            let name = k["name"].as_str().unwrap_or("");
            // Another agent's row of the list runs there: it's that agent's own.
            if k["instant"] == true
                || k["from"].is_string()
                || !matches!(k["kind"].as_str(), Some("skill" | "command"))
                || hidden.has(&k)
                || (!plugins && k["kind"] == "skill" && name.contains(':'))
                || NEVER.contains(&name)
                || all[..library].iter().any(|x| x["name"] == name)
            {
                continue;
            }
            // A kept list names a file of the checkout by its path there.
            if let Some(p) = k["path"].as_str().filter(|p| Path::new(p).is_relative()) {
                k["path"] = cwd.join(p).display().to_string().into();
            }
            let own = json!({"kind": k["kind"], "path": k["path"]});
            match all.iter_mut().find(|x| x["name"] == k["name"]) {
                Some(x) => {
                    if let Some(on) = x["on"].as_array_mut() {
                        on.push(a.name().into());
                    }
                    x["by"][a.name()] = own;
                    if x["path"].is_null() {
                        x["path"] = k["path"].take();
                    }
                }
                None => {
                    k["on"] = json!([a.name()]);
                    k["by"] = json!({ a.name(): own });
                    all.push(k);
                }
            }
        }
    }
    (all, hidden)
}
