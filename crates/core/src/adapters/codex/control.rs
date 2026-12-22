//! What Codex's app-server is told: the session's level as its own policy, turns and answers.

use super::super::{Delivery, s};
use crate::Spec;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// A level as Codex's approval policy, reviewer and sandbox [D175, D187], set per thread and turn,
/// never in its config [D215]. Ask asks before every edit and command [D153]; Auto asks only to
/// leave the sandbox, and its auto reviewer answers.
fn level(spec: &Spec) -> (&'static str, &'static str, &'static str, &'static str) {
    // A sealed one-shot asks nothing and may write nothing: its patch tool is refused [D56].
    if spec.opts.contains_key("sealed") {
        return ("never", "user", "read-only", "readOnly");
    }
    match spec.level.as_deref() {
        Some("full") => ("never", "user", "danger-full-access", "dangerFullAccess"),
        Some("auto") => (
            "on-request",
            "auto_review",
            "workspace-write",
            "workspaceWrite",
        ),
        _ => ("untrusted", "user", "workspace-write", "workspaceWrite"),
    }
}

/// Codex's own Default mode says to assume rather than ask, so its question tool is named, with its
/// flag on [D16, D36].
const ASK: &str = include_str!("../../standing/codex-ask.txt");

/// The rule files Codex doesn't load itself [D11]: it reads its home's AGENTS.override.md, else
/// AGENTS.md, and each folder's AGENTS.override.md, else AGENTS.md, else the user's fallback names
/// and CLAUDE.md, but follows no `@` link in them. Also the fallback names it is given, and the
/// byte cap it reads project files up to, raised when theirs run past it so none is cut.
fn rules(spec: &Spec) -> (String, Vec<String>, Option<usize>) {
    use crate::standing::rules;
    let home = |f: &str| super::super::cli_home(spec, ".codex", f);
    let (cwd, native) = rules::home(spec);
    let docs: Vec<_> = configs(&crate::data_of(spec), &home(""), &cwd).collect();
    let key = |k: &str| docs.iter().find_map(|d| d.get(k).cloned());
    let mut fallbacks: Vec<String> = (key("project_doc_fallback_filenames"))
        .and_then(|v| v.as_array().cloned())
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(String::from))
        .collect();
    if !fallbacks.iter().any(|f| f == "CLAUDE.md") {
        fallbacks.push("CLAUDE.md".into());
    }
    let cap = key("project_doc_max_bytes").and_then(|v| v.as_integer());
    let cap = cap.map_or(32 * 1024, |n| n.max(0) as usize);
    let mut names = vec!["AGENTS.override.md", "AGENTS.md"];
    names.extend(fallbacks.iter().map(String::as_str));
    // Off, the project's files are left out and Codex reads none (`project_doc_max_bytes=0`); its
    // global AGENTS.md it always reads, only the files it links are left out [D26].
    let on = crate::writer::switch;
    let own = match on("project_rules") {
        true => rules::project(&cwd, &names),
        false => vec![],
    };
    let size: usize = (own.iter())
        .filter_map(|p| std::fs::metadata(p).ok())
        .map(|m| m.len() as usize)
        .sum();
    let global = global_rules(&home).filter(|_| on("global_rules"));
    let picks: Vec<_> = (global.into_iter().map(|p| (p, true)))
        .chain(own.into_iter().map(|p| (p, native)))
        .collect();
    let text = rules::text(&rules::gather(&picks, &|_| false));
    let cap = match on("project_rules") {
        true => (size > cap).then_some(size),
        false => Some(0),
    };
    (text, fallbacks, cap)
}

fn global_rules(home: &dyn Fn(&str) -> PathBuf) -> Option<PathBuf> {
    [home("AGENTS.override.md"), home("AGENTS.md")]
        .into_iter()
        .find(|p| p.is_file())
}

/// `thread/start` or `thread/resume`'s settings.
pub fn open(spec: &Spec, resume: Option<&str>) -> Value {
    let (policy, reviewer, sandbox, _) = level(spec);
    // A run with no tools gets none of Brigadier's, and no rule about them [D771].
    let tools = !spec.opts.contains_key("no_tools");
    let me = brigadier_frames::beside("brigadier");
    // The link with no space the rule names, else this build [archived-bench D73]; one it can't
    // make leaves the rule and this line on this build's own path, as before.
    let _ = super::rules::relink();
    let executable = super::rules::exe().unwrap_or_else(|_| me.clone());
    let asks = if tools {
        // Exec-policy prefixes match literal argv, including its executable's resolved path.
        format!(
            "\n\n{ASK}\nUse {} for every brigadier command.",
            json!(executable)
        )
    } else {
        String::new()
    };
    // The commit style the message writer follows, so the agent's own commits match [D1029], and the `brigadier` line [D2025].
    let (rules, fallbacks, cap) = rules(spec);
    let mut open = json!({"cwd": spec.cwd, "approvalPolicy": policy, "approvalsReviewer": reviewer, "sandbox": sandbox,
        "developerInstructions": crate::agent::standing(spec, &(rules + &asks))});
    if let Some(model) = &spec.model {
        open["model"] = model.as_str().into();
    }
    if let Some(id) = resume {
        open["threadId"] = id.into();
    }
    open["config"] = library(spec, &mut open);
    veto::direct(spec, &mut open);
    // A project with only a CLAUDE.md has its rules read too, and none is cut [D11].
    open["config"]["project_doc_fallback_filenames"] = json!(fallbacks);
    if let Some(cap) = cap {
        open["config"]["project_doc_max_bytes"] = cap.into();
    }
    // The thread's own effort and sandbox, which a mapped call (`review/start`) runs on; turns name
    // their own.
    if let Some(effort) = &spec.effort {
        open["config"]["model_reasoning_effort"] = effort.as_str().into();
    }
    if sandbox == "workspace-write" {
        open["config"]["sandbox_workspace_write.writable_roots"] = json!(roots(spec));
        open["config"]["sandbox_workspace_write.exclude_tmpdir_env_var"] = true.into();
    }
    // The user's own plugins, less their servers and those that compete with Brigadier.
    super::plugins::add(spec, &mut open["config"]);
    if tools {
        veto::add(spec, &mut open, &me);
    }
    // Its memory as the switch says; `generate_memories` off keeps the thread out of its later
    // extraction too (codex-rs `thread_persistence_metadata`) [D2049].
    let memory = super::super::memory(spec);
    open["config"]["features.memories"] = memory.into();
    open["config"]["memories.generate_memories"] = memory.into();
    // Its compaction only past the ceiling of its model's window: Brigadier's rebirth comes
    // first, and its own catches one turn that keeps growing [D7, D31]. A summary turn, or a model
    // whose window isn't known, has none: it compacts at its model's own limit.
    let m = spec.model.as_deref().unwrap_or_default();
    if !spec.opts.contains_key("summary")
        && let Some(w) = crate::rebirth::window(spec, "codex", m)
    {
        open["config"]["model_auto_compact_token_limit"] = crate::rebirth::ceiling(Some(w)).into();
    }
    // Its plan tool, off unless asked for (codex-rs config `tools.update_plan`) [D104, D116].
    open["config"]["tools.update_plan.enabled"] = crate::rebirth::todo().into();
    // Where a rule names Codex, its subagents start on the session's model and capped effort; its
    // `spawn_agent` can still name others [D376].
    if spec.ruled.touched {
        for (key, v) in [("model", &spec.model), ("reasoning_effort", &spec.effort)] {
            if let Some(v) = v {
                open["config"][format!("agents.default_subagent_{key}")] = v.as_str().into();
            }
        }
    }
    // Sealed: every tool its config can turn off is off; what's left (its patch tool, refused by
    // the read-only sandbox, and image viewing) ends the run at its first use (writer.rs).
    if spec.opts.contains_key("sealed") {
        for f in SEALED {
            open["config"][format!("features.{f}")] = false.into();
        }
        open["config"]["web_search"] = "disabled".into();
        open["config"]["tools.update_plan.enabled"] = false.into();
    }
    open
}

/// The tools a sealed one-shot turns off, by `codex features list` (0.172) [beat-competitors D56].
const SEALED: &[&str] = &[
    "shell_tool",
    "image_generation",
    "multi_agent",
    "multi_agent_v2",
    "goals",
    "sleep_tool",
    "tool_suggest",
    "apps",
    "plugins",
];

/// Every launch's naked overrides, a lead's too [D58]: its apps off [D89, D28] unless its page's
/// switch is on, and each of `own` [D209]; its plugins' (`plugins.rs`) go by plugin. Its skills
/// listed to it, Codex's bundled ones among them [D63].
fn naked(config: &mut Value, own: &[Value]) {
    config["features.apps"] = super::super::account_apps("codex").into();
    for server in own
        .iter()
        .filter(|s| !s["name"].as_str().is_some_and(|n| n.starts_with("plugin:")))
    {
        config[format!(
            "mcp_servers.{}.enabled",
            server["name"].as_str().unwrap_or("")
        )] = false.into();
    }
}

/// The library for every thread [D2043, D62]: its skills' folder as an extra root, which the helper
/// sets, and the user's own copy of a skill by its file off for this thread [D407]. No MCP server,
/// its own or the library's, but one only it signs in to: each is reached only through
/// `brigadier mcp` [D209].
fn library(spec: &Spec, open: &mut Value) -> Value {
    let mut config = json!({});
    let (home, cwd) = (
        super::super::cli_home(spec, ".codex", ""),
        Path::new(&spec.cwd),
    );
    let kit = crate::library::kit(spec, &[], false);
    let names = kit.as_ref().map_or(vec![], |k| k.names.clone());
    skills_off(spec, open, &names, &home, cwd);
    // One only each agent signs in to stays Codex's own: brigadier reaches such a server only
    // through Claude, never with Codex's sign-in [D209, wave4 D2045].
    let data = crate::data_of(spec);
    let theirs: Vec<Value> = (crate::library::on_for(&data, crate::library::scope(spec))
        .into_iter())
    .filter(|i| i["kind"] == "server" && i["sign_in"] == "cli")
    .collect();
    let all = servers(spec);
    let own: Vec<Value> = (all.iter())
        .filter(|s| !theirs.iter().any(|i| crate::library::same(s, i)))
        .cloned()
        .collect();
    naked(&mut config, &own);
    // One with no copy of Codex's own that stays on (its plugins' are off): Codex signs in to it
    // at its url, as before.
    let kept = |s: &&Value| !s["name"].as_str().is_some_and(|n| n.starts_with("plugin:"));
    for i in theirs
        .iter()
        .filter(|i| !all.iter().filter(kept).any(|s| crate::library::same(s, i)))
    {
        if let Some(url) = i["url"].as_str() {
            let name = crate::library::named(i["name"].as_str().unwrap_or(""));
            config[format!("mcp_servers.{name}.url")] = url.into();
        }
    }
    if let Some(kit) = kit {
        open["skillRoots"] = json!([kit.skills]);
    }
    config
}

/// Its own skills that go off for this thread: a library skill's namesake [D407], and one the
/// library holds off here. Only by its app-server's own launch flag: a thread's config doesn't
/// reach its list.
fn skills_off(spec: &Spec, open: &mut Value, names: &[String], home: &Path, cwd: &Path) {
    let hidden = crate::library::hidden(&crate::data_of(spec), crate::library::scope(spec));
    let own = super::super::Adapter::fixed_commands(&super::Codex, Some(cwd), Some(spec));
    // One found where it's kept is linked there itself: off, the library's would go with it.
    let links = spec.dir.join("plugins/.claude/skills");
    let canon = |p: &Path| brigadier_frames::canonical(p).ok();
    let off: Vec<String> = (own.iter())
        .filter(|k| k["kind"] == "skill")
        .filter(|k| names.iter().any(|n| k["name"] == **n) || hidden.has(k))
        // Its namesakes in its other folders too; each but the library's own, unless held off.
        .flat_map(|k| {
            let name = k["name"].as_str().unwrap_or("");
            let (held, link) = (hidden.has(k), canon(&links.join(name).join("SKILL.md")));
            let also = k["also"].as_array().into_iter().flatten();
            (std::iter::once(&k["path"]).chain(also))
                .filter_map(|p| canon(Path::new(p.as_str()?)))
                .filter(move |p| held || link.as_ref() != Some(p))
        })
        .map(|p| format!("{{path = {}, enabled = false}}", json!(p)))
        .collect();
    if !off.is_empty() {
        // The flag replaces the user's own list, so theirs goes first.
        let mut all = skills_config(&crate::data_of(spec), home, cwd);
        all.extend(off);
        open["launch"] = json!(["-c", format!("skills.config=[{}]", all.join(", "))]);
    }
}

/// The user's own `[[skills.config]]` entries, the folder's then its home's, as inline tables.
fn skills_config(data: &Path, home: &Path, folder: &Path) -> Vec<String> {
    let mut all = vec![];
    for doc in configs(data, home, folder) {
        let entries = doc.get("skills").and_then(|s| s.get("config"));
        let entries = entries
            .and_then(|c| c.as_array_of_tables())
            .into_iter()
            .flatten();
        all.extend(entries.map(|t| t.clone().into_inline_table().to_string()));
    }
    all
}

pub(super) mod mapped;
mod mcp;
pub(super) mod veto;
pub(super) use mcp::skills;

/// Its servers in `spec`'s home and folder, including ones that run only inside Codex.
pub fn servers(spec: &Spec) -> Vec<Value> {
    let home = super::super::cli_home(spec, ".codex", "");
    mcp::read(&crate::data_of(spec), &home, Some(Path::new(&spec.cwd)))
}

/// Its servers but those that work only inside Codex, not shared with other agents: its bundled
/// plugins' (codex_app, cua_repl) and the ChatGPT app's (node_repl) [D722].
/// Without a folder, the home's only.
pub fn shared(spec: &Spec, folder: Option<&Path>) -> Vec<Value> {
    let home = super::super::cli_home(spec, ".codex", "");
    let mut all = mcp::read(&crate::data_of(spec), &home, folder);
    let app = |c: &str| c.contains("/ChatGPT.app/") || c.contains("/Codex.app/");
    all.retain(|s| {
        let source = s["source"].as_str().unwrap_or("");
        !source.ends_with("@openai-bundled") && !s["command"].as_str().is_some_and(app)
    });
    all
}

/// Effort when none is picked: config's if the model takes it, else model's default; none if model has no efforts.
fn own_effort(spec: &Spec) -> Option<String> {
    let (data, cwd) = (crate::data_of(spec), Path::new(&spec.cwd));
    let acct = (spec.account.as_ref()).and_then(|(_, h)| h.file_name().and_then(|n| n.to_str()));
    let check = crate::checked::kept_on(&data, "codex", acct, cwd)
        .or_else(|| crate::checked::kept(&data, "codex", cwd));
    let model = (check.as_ref().and_then(|c| c["models"].as_array())).and_then(|ms| {
        ms.iter()
            .find(|m| m["id"].as_str() == spec.model.as_deref())
    });
    let efforts = model.and_then(|m| m["efforts"].as_array());
    if efforts.is_some_and(Vec::is_empty) {
        return None;
    }
    let set = configs(&data, &super::super::cli_home(spec, ".codex", ""), cwd)
        .find_map(|d| d.get("model_reasoning_effort")?.as_str().map(String::from))
        .filter(|e| efforts.is_none_or(|es| es.iter().any(|x| x == e.as_str())));
    set.or_else(|| model?.get("default_effort")?.as_str().map(String::from))
}

/// Its settings files, the folder's then its home's.
fn configs(
    data: &Path,
    home: &Path,
    folder: &Path,
) -> impl Iterator<Item = toml_edit::DocumentMut> {
    let files = [folder.join(".codex/config.toml"), home.join("config.toml")];
    files.into_iter().filter_map(move |f| config(data, &f))
}

fn config(_data: &Path, file: &Path) -> Option<toml_edit::DocumentMut> {
    #[cfg(windows)]
    let text = crate::trust::linked::read(_data, file).ok()?;
    #[cfg(not(windows))]
    let text = std::fs::read_to_string(file).ok()?;
    text.parse().ok()
}

/// A message as Codex's input: its text, then each image by its path [D2008], then each skill its
/// chips name by its name and file [D2009].
pub fn input(spec: &Spec, text: &str) -> Value {
    let images = (spec.images.iter()).map(|p| json!({"type": "localImage", "path": p}));
    let skills = (spec.commands.iter())
        .filter(|c| c["kind"] == "skill" && c["path"].is_string())
        .map(|c| json!({"type": "skill", "name": c["name"], "path": c["path"]}));
    std::iter::once(json!({"type": "text", "text": text}))
        .chain(images)
        .chain(skills)
        .collect()
}

/// A control message as the line for the helper [D159].
pub fn control(spec: &Spec, msg: &Value) -> Result<Delivery, String> {
    let line = match msg["kind"].as_str() {
        Some("answer") => answer(spec, msg)?,
        Some("steer") => {
            // One that goes with an answer joins the thread that asked, a subagent's its own.
            let asked = &msg["request"]["cli"];
            json!({"id": spec.cid, "steer": input(spec, s(msg, &["text"])), "thread": asked["thread"], "turn": asked["turn"]})
        }
        Some("interrupt") => json!({"id": spec.cid, "interrupt": true}),
        // The chat renamed in Brigadier names its thread too [D54].
        Some("rename") => json!({"id": spec.cid, "name": msg["title"]}),
        // Codex has no channel for it: the note steers the turn that runs, else starts the wake
        // that joins the block [D117].
        Some("stop_task") => {
            let mut line = turn(spec, &super::super::stopped(msg));
            line["steer"] = line["turn"]["input"].clone();
            line
        }
        _ => return Err("Codex takes no such control message.".into()),
    };
    Ok(Delivery::Stdin(format!("{line}\n")))
}

/// A command that runs at once: its compact, as `thread/compact/start` on the live thread [D2011].
pub fn command(spec: &Spec, name: &str) -> Result<Delivery, String> {
    match name {
        "compact" => Ok(Delivery::Stdin(format!(
            "{}\n",
            json!({"id": spec.cid, "compact": true})
        ))),
        _ => Err("This agent has no command by that name".into()),
    }
}

/// The folders a workspace-write sandbox may write besides its own: a folder chat's copies commit
/// into their repos' own git folders [D494]. Codex refuses a root with a link on its path, as
/// TMPDIR's short name is: the real ones, and not TMPDIR, which Codex would add itself.
fn roots(spec: &Spec) -> std::collections::BTreeSet<String> {
    let mut roots = crate::folder::git_dirs(spec);
    roots.extend(crate::background::writable(spec));
    let real =
        |r: &String| brigadier_frames::canonical(r).map_or(r.clone(), |p| p.display().to_string());
    roots.iter().map(real).collect()
}

/// One line for the helper to send as `turn/start`. Level, model and effort ride on every turn, so
/// Codex checks them with the prompt and refuses it whole if it can't apply them [D222].
pub fn turn(spec: &Spec, text: &str) -> Value {
    let (policy, reviewer, _, sandbox) = level(spec);
    let (text, call) = mapped::of(spec, text);
    // Its folder too: a thread opened before its worktree was made moves there [D202].
    let mut turn = json!({"input": input(spec, &text), "approvalPolicy": policy, "cwd": spec.cwd,
        "approvalsReviewer": reviewer, "sandboxPolicy": {"type": sandbox}, "clientUserMessageId": spec.cid});
    if sandbox == "workspaceWrite" {
        turn["sandboxPolicy"]["writableRoots"] = json!(roots(spec));
        turn["sandboxPolicy"]["excludeTmpdirEnvVar"] = true.into();
    }
    if let Some(model) = &spec.model {
        turn["model"] = model.as_str().into();
    }
    if let Some(effort) = spec.effort.clone().or_else(|| own_effort(spec)) {
        turn["effort"] = effort.into();
    }
    // Always named, so the thread never keeps a tier the session didn't pick; "default" is its
    // standard speed.
    turn["serviceTier"] = match spec.fast {
        true => super::models::fast_tier().into(),
        false => "default".into(),
    };
    let mut line = json!({"id": spec.cid, "turn": turn});
    if let Some((key, call)) = call {
        line[key] = call;
    }
    line
}

/// An answer as the line that carries Codex's own result. A deny's reason goes into the turn just
/// before the deny, so the agent reads it with the refusal [D192].
pub fn answer(spec: &Spec, msg: &Value) -> Result<Value, String> {
    let r = &msg["request"];
    let cli = &r["cli"];
    let decision = msg["decision"].as_str().unwrap_or("");
    let allowed = decision != "deny";
    let result = if r["items"].is_array() {
        answers(cli, msg)
    } else {
        match cli["method"].as_str().unwrap_or("") {
            "item/permissions/requestApproval" => match allowed {
                true => json!({"permissions": cli["permissions"], "scope": "turn"}),
                false => json!({"permissions": {}, "scope": "turn"}),
            },
            "mcpServer/elicitation/request" => match allowed {
                true => json!({"action": "accept", "content": {}}),
                false => json!({"action": "decline"}),
            },
            _ => json!({"decision": match decision {
                "allowSession" => "acceptForSession",
                "deny" => "decline",
                _ => "accept",
            }}),
        }
    };
    let mut line = json!({"id": spec.cid, "answer": {"rid": cli["rid"], "result": result}});
    if decision == "allowSession" {
        line["grant"] = r.clone();
    }
    let why = msg["reason"].as_str().map_or("", str::trim);
    if !allowed && !why.is_empty() {
        line["before"] = crate::adapters::denied(msg).into();
        line["thread"] = cli["thread"].clone();
        line["turn"] = cli["turn"].clone();
    }
    Ok(line)
}

/// A round's answers by question id, or the user's own message as the first one; a skipped
/// question stays out.
fn answers(cli: &Value, msg: &Value) -> Value {
    let ids = cli["ids"].as_array().cloned().unwrap_or_default();
    let given = match msg["reply"].as_str() {
        Some(reply) => vec![reply.into()],
        None => msg["answers"].as_array().cloned().unwrap_or_default(),
    };
    let mut out = serde_json::Map::new();
    for (id, a) in ids.iter().zip(&given) {
        if let (Some(id), Some(a)) = (id.as_str(), a.as_str()) {
            out.insert(id.into(), json!({"answers": [a]}));
        }
    }
    json!({"answers": out})
}

/// A reload ahead of the message when the session's proxy couldn't connect Codex to a server: it
/// never dials a failed one again itself, and a reload dials them all.
pub fn redial(spec: &Spec) -> &'static str {
    if crate::library::unreached(spec).is_empty() {
        ""
    } else {
        "{\"redial\":true}\n"
    }
}
