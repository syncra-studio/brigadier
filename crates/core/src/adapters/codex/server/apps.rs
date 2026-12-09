//! An app the account's Codex login holds, reached through a one-shot `codex app-server` with apps on for
//! it alone (sessions keep them off) [D27]: its tools on the `codex_apps` server, named
//! `<app>.<tool>`, are the apps connected, on and callable on that account; a call is
//! `mcpServer/tool/call`, no model turn (developers.openai.com/codex/app-server). Every request
//! waits only till its deadline, and the process ends by its pid either way.

use super::super::super::reach::{Hold, Reach, SignIn};
use super::super::super::{Adapter, base_env, home_path, probe_as};
use crate::Spec;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::time::Instant;

/// The server the login's apps come through.
const APPS: &str = "codex_apps";

struct Server {
    child: Child,
    stdin: ChildStdin,
    rx: Receiver<Value>,
    next: u64,
}

impl Server {
    fn open(spec: &Spec, until: Instant) -> Result<Self, String> {
        let codex = super::super::Codex;
        let exe = codex.exe().ok_or("Codex isn't installed.")?;
        let mut command = Command::new(&exe);
        command
            .args(["app-server", "-c", "features.apps=true"])
            .env_clear()
            .envs(base_env(spec, &exe, &codex.keys()))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if !spec.cwd.is_empty() {
            command.current_dir(&spec.cwd);
        }
        let mut child = brigadier_frames::spawn::alone(&mut command).map_err(|e| e.to_string())?;
        let (stdin, out) = (child.stdin.take(), child.stdout.take());
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            for l in out.map(BufReader::new).into_iter().flat_map(|r| r.lines()) {
                let Ok(l) = l else { break };
                if let Ok(v) = serde_json::from_str(&l)
                    && tx.send(v).is_err()
                {
                    break;
                }
            }
        });
        let stdin = stdin.ok_or("no stdin")?;
        let mut server = Server {
            child,
            stdin,
            rx,
            next: 0,
        };
        let client = json!({"name": "brigadier", "version": env!("CARGO_PKG_VERSION")});
        let init = json!({"clientInfo": client, "capabilities": {"experimentalApi": true}});
        server.ask("initialize", init, until)?;
        server.send(json!({"method": "initialized"}))?;
        Ok(server)
    }

    fn send(&mut self, v: Value) -> Result<(), String> {
        writeln!(self.stdin, "{v}").map_err(|e| e.to_string())
    }

    fn ask(&mut self, method: &str, params: Value, until: Instant) -> Result<Value, String> {
        self.next += 1;
        let id = self.next;
        self.send(json!({"id": id, "method": method, "params": params}))?;
        loop {
            let left = until.saturating_duration_since(Instant::now());
            let v = (self.rx.recv_timeout(left))
                .map_err(|_| format!("Codex didn't answer {method} in time"))?;
            if v["id"] == id {
                return match v["error"].is_null() {
                    true => Ok(v["result"].clone()),
                    false => Err(v["error"]["message"]
                        .as_str()
                        .unwrap_or("failed")
                        .to_string()),
                };
            }
        }
    }

    /// The connected app a library server is: by its name, else one its url's host names (a
    /// server added as `slack-work` at mcp.slack.com is Codex's `slack`).
    fn app(&mut self, name: &str, host: &str, until: Instant) -> Result<Option<String>, String> {
        let all = self.ask("mcpServerStatus/list", json!({}), until)?;
        let apps = (all["data"].as_array().into_iter().flatten()).find(|s| s["name"] == APPS);
        let names: std::collections::BTreeSet<&str> = (apps.and_then(|s| s["tools"].as_object()))
            .into_iter()
            .flatten()
            .filter_map(|(k, _)| Some(k.split_once('.')?.0))
            .collect();
        let by_host = || {
            names
                .iter()
                .filter(|a| host.contains(**a))
                .max_by_key(|a| a.len())
        };
        Ok((names.get(name).or_else(by_host)).map(|a| a.to_string()))
    }

    /// The tools of app `name` on this account: (own name, the tool as listed).
    fn tools(&mut self, name: &str, until: Instant) -> Result<Vec<(String, Value)>, String> {
        let all = self.ask("mcpServerStatus/list", json!({}), until)?;
        let apps = (all["data"].as_array().into_iter().flatten()).find(|s| s["name"] == APPS);
        let prefix = format!("{name}.");
        Ok((apps
            .and_then(|s| s["tools"].as_object())
            .into_iter()
            .flatten())
        .filter_map(|(k, t)| Some((k.strip_prefix(&prefix)?.to_string(), t.clone())))
        .collect())
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        brigadier_frames::spawn::kill_tree(self.child.id());
        let _ = self.child.wait();
    }
}

impl Reach for super::super::Codex {
    fn holds(&self, spec: &Spec, server: &Value, until: Instant) -> Hold {
        let Some(name) = server["name"].as_str() else {
            return Hold::Not;
        };
        if self.exe().is_none() {
            return Hold::Not;
        }
        let host = server["url"].as_str().and_then(|u| u.split('/').nth(2));
        match Server::open(spec, until).and_then(|mut s| s.app(name, host.unwrap_or(""), until)) {
            Ok(Some(app)) => Hold::Signed(app),
            Ok(None) => Hold::Not,
            Err(e) => Hold::Unknown(format!("{}: {e}", self.label())),
        }
    }

    fn step(&self, label: &str) -> Option<String> {
        Some(format!("In Codex: /plugins › {label} › Connect."))
    }

    /// Its own remote plugin for the app, installed on the login, answers with the app's page to
    /// connect it there, as its /plugins › Connect does [D72].
    fn sign_in(&self, spec: &Spec, server: &Value, until: Instant) -> Result<SignIn, String> {
        let exe = self.exe().ok_or("Codex isn't installed.")?;
        let name = server["name"].as_str().unwrap_or("");
        let secs = until
            .saturating_duration_since(Instant::now())
            .as_secs()
            .max(1);
        let args = ["plugin", "list", "--available", "--json"];
        let o = probe_as(spec, &exe, &home_path(""), &self.keys(), &args, secs)?;
        let all: Value =
            serde_json::from_slice(&o.stdout).map_err(|_| "Codex didn't list its plugins.")?;
        // Installed before (a sign-in left unfinished, or from Codex itself), else offered.
        let lists =
            ["installed", "available"].map(|k| all[k].as_array().cloned().unwrap_or_default());
        let plugin = (lists.iter().flatten())
            .find(|p| p["name"] == name && p["source"]["source"] == "remote")
            .ok_or_else(|| format!("Codex has no {name} plugin."))?;
        let params = json!({"remoteMarketplaceName": plugin["marketplaceName"], "pluginName": plugin["source"]["id"]});
        let done = Server::open(spec, until)?.ask("plugin/install", params, until)?;
        let page = (done["appsNeedingAuth"].as_array().into_iter().flatten())
            .find_map(|a| a["installUrl"].as_str());
        Ok(SignIn::Open(
            page.ok_or("Codex has it connected already.")?.into(),
        ))
    }

    fn call(
        &self,
        spec: &Spec,
        name: &str,
        tool: Option<&str>,
        args: Option<&Value>,
        until: Instant,
    ) -> Result<String, String> {
        let mut s = Server::open(spec, until)?;
        let (Some(tool), Some(args)) = (tool, args) else {
            let all = s.tools(name, until)?.into_iter();
            // One tool asked of, with no arguments: what it takes, never a run of it.
            if let Some(tool) = tool {
                let found = all.into_iter().find(|(t, _)| t == tool);
                let (_, t) = found.ok_or(format!("{name} has no tool {tool}."))?;
                return Ok(serde_json::to_string_pretty(&t).unwrap_or_default());
            }
            let lines = all.map(|(t, v)| {
                let d = v["description"].as_str().unwrap_or("");
                format!("{t}  {}", d.split(". ").next().unwrap_or(""))
            });
            return Ok(lines.collect::<Vec<_>>().join("\n"));
        };
        let thread = s.ask("thread/start", json!({"ephemeral": true}), until)?;
        let call = json!({"threadId": thread["thread"]["id"], "server": APPS,
            "tool": format!("{name}.{tool}"), "arguments": args});
        let r = s.ask("mcpServer/tool/call", call, until)?;
        let text: Vec<&str> = (r["content"].as_array().into_iter().flatten())
            .filter_map(|c| c["text"].as_str())
            .collect();
        let out = match r["structuredContent"].is_null() {
            true => text.join("\n"),
            false => format!("{}\n{}", text.join("\n"), r["structuredContent"]),
        };
        match r["isError"] == true {
            true => Err(out),
            false => Ok(out),
        }
    }
}
