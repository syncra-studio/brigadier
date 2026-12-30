//! The user's own rules for a tool server's tools, as the agent that calls one through `brigadier mcp
//! call` has them in its own settings: its adapter reads and judges them (`Adapter::tool_rule`), as
//! the agent itself sees only a shell command.

use crate::adapters::{self, Adapter, Rule};
use crate::{Run, Spec, library, projects};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// A session's agent as it calls one server, and that server as the agent's own settings have it.
pub struct Caller {
    agent: &'static dyn Adapter,
    run: Run,
    servers: Vec<Value>,
}

impl Caller {
    /// `spec`'s calling server `name`, one of `known` or its agent's own. A rule goes by the name the
    /// agent's settings give that server, else by Brigadier's.
    pub fn of(data: &Path, spec: &Spec, name: &str, known: &[Value]) -> io::Result<Caller> {
        let f = crate::fold(&spec.dir, true)?.fold;
        let backend = crate::rebirth::next(spec, &f);
        let agent = adapters::get(backend).ok_or_else(|| io::Error::other("no such agent"))?;
        let mut run = crate::as_run(spec, &f, backend, None);
        run.backend = backend.into();
        let level = crate::level(spec, agent, projects::held(data, spec));
        run.level = level.ok().flatten().map(String::from);
        let main = projects::config_folder(data, library::scope(spec));
        let main = agent.mcp_servers(&run, &main);
        // A worktree's own settings come first, as its branch may have changed them.
        let here = match projects::trusted(data, spec) {
            true => agent.mcp_servers(&run, Path::new(&spec.cwd)),
            false => vec![],
        };
        let all = [known, &here, &main].concat();
        let server = named(&all, name).cloned();
        let server = server.unwrap_or_else(|| json!({"name": name}));
        let mut servers = entries(here, &server);
        if servers.is_empty() {
            servers = entries(main, &server);
        }
        if servers.is_empty() {
            servers.push(json!({"name": server["name"]}));
        }
        Ok(Caller {
            agent,
            run,
            servers,
        })
    }

    /// The rule that decides `tool` called with `args`; null: whatever it's called with.
    pub fn rule(&self, tool: &str, args: &Value) -> Option<Rule> {
        self.agent.tool_rule(&self.run, &self.servers, tool, args)
    }
}

/// Those of `own` that are `server`: by its name, else by its address or command, which two servers
/// may share.
fn entries(mut own: Vec<Value>, server: &Value) -> Vec<Value> {
    let exact = own.iter().any(|s| s["name"] == server["name"]);
    own.retain(|s| match exact {
        true => s["name"] == server["name"],
        false => library::same(s, server),
    });
    own
}

/// The server `name` names: by its own name, else by the one `mcp list` gives for the name its
/// plugin has in an agent's own config, `plugin:slack:slack` [D23], else by its library name, as
/// the start text gives it (`my-db` for an agent's `my_db`).
pub fn named<'a>(all: &'a [Value], name: &str) -> Option<&'a Value> {
    let short = match name.strip_prefix("plugin:") {
        Some(rest) => rest.rsplit(':').next().unwrap_or(rest),
        None => name,
    };
    let key = |s: &Value| s["name"].as_str().map(library::key_name);
    (all.iter().find(|s| s["name"] == name))
        .or_else(|| all.iter().find(|s| s["name"] == short))
        .or_else(|| all.iter().find(|s| key(s).as_deref() == Some(name)))
}
