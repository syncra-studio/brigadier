//! Antigravity CLI launch config, stdin commands for its ACP helper, MCP discovery, and skills.

use super::super::{Delivery, base_env, cli_home, denied, files, home_path, s, stopped};
use crate::Spec;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

/// Environment for `agy acp`: disables background self-update, and keeps extra Brigadier accounts
/// strictly in file-backed storage under `GEMINI_HOME` so they don't collide with the OS keyring
/// or inherit the host shell's `GEMINI_API_KEY`.
pub fn env(spec: &Spec, exe: &Path) -> Vec<(String, String)> {
    let keys: Vec<String> = if spec.account.is_some() {
        vec!["GEMINI_HOME".into()]
    } else {
        vec!["GEMINI_HOME".into(), "GEMINI_API_KEY".into()]
    };
    let mut env = base_env(spec, exe, &keys);
    set_env(&mut env, "AGY_CLI_DISABLE_AUTO_UPDATE", "true");
    #[cfg(target_os = "linux")]
    if !has_env(&env, "SSL_CERT_FILE")
        && !has_env(&env, "SSL_CERT_DIR")
        && let Some(ca) = linux_ca_bundle()
    {
        set_env(&mut env, "SSL_CERT_FILE", ca);
    }
    if spec.account.is_some() {
        set_env(&mut env, "AGY_ACP_FORCE_FILE_STORAGE", "1");
        if !has_env(&env, "SSH_CONNECTION") {
            set_env(&mut env, "SSH_CONNECTION", "127.0.0.1 0 127.0.0.1 0");
        }
    }
    env
}

/// Full environment for `agy usage --json` and `agy conversations clean`.
/// Isolated accounts ALWAYS point `HOME` at their own `usage-home` so an unsigned-in or linked
/// account never silently reads the default computer login's quota.
pub fn usage_env(spec: &Spec, exe: &Path) -> Vec<(String, String)> {
    let mut env = env(spec, exe);
    if let Some((_, home)) = &spec.account {
        let mirror_home = home.join("usage-home");
        let dst = mirror_home.join(".gemini/antigravity-cli/antigravity-oauth-token");
        let token = [
            home.join("antigravity-acp/antigravity-oauth-token"),
            home.join("antigravity-cli/antigravity-oauth-token"),
        ]
        .into_iter()
        .find(|p| p.is_file());
        if let Some(parent) = dst.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Some(src) = token {
            let _ = std::fs::copy(&src, &dst);
        } else {
            let _ = std::fs::remove_file(&dst);
        }
        let h = mirror_home.display().to_string();
        set_env(&mut env, "HOME", &h);
        #[cfg(windows)]
        set_env(&mut env, "USERPROFILE", &h);
    }
    env
}

fn has_env(env: &[(String, String)], key: &str) -> bool {
    env.iter().any(|(k, _)| k.eq_ignore_ascii_case(key))
}

fn set_env(env: &mut Vec<(String, String)>, key: &str, val: &str) {
    if let Some((_, v)) = env.iter_mut().find(|(k, _)| k.eq_ignore_ascii_case(key)) {
        *v = val.into();
    } else {
        env.push((key.into(), val.into()));
    }
}

#[cfg(target_os = "linux")]
fn linux_ca_bundle() -> Option<&'static str> {
    [
        "/etc/ssl/certs/ca-certificates.crt",
        "/etc/ssl/certs/ca-bundle.crt",
        "/etc/pki/tls/certs/ca-bundle.crt",
        "/etc/ssl/cert.pem",
    ]
    .into_iter()
    .find(|p| Path::new(p).is_file())
}

/// Extra `agy acp` CLI flags when an isolated Brigadier account is active.
pub fn account_flags(spec: &Spec) -> Vec<String> {
    let Some((_, home)) = &spec.account else {
        return vec![];
    };
    vec![
        "--gemini-dir".into(),
        home.display().to_string(),
        "--app-data-dir".into(),
        "antigravity-acp".into(),
    ]
}

/// A worker's `--settings` for this run only, never saved: an ask rule on each folder it mustn't
/// change, so agy's Auto asks Brigadier before an edit there and the worker guard judges it. It's
/// agy's own flag, not `acp`'s, so it goes before `acp`; an agy that won't start with it starts
/// without it. Shortcut: a shell command writing there isn't caught; agy's `command` rules match a
/// command's leading words, not the paths it names.
pub fn guard_flags(spec: &Spec) -> Vec<String> {
    let ask: Vec<String> = (fences(&spec.dir).iter())
        .map(|f| format!("write_file({})", f.display()))
        .collect();
    if ask.is_empty() {
        return vec![];
    }
    let settings = json!({"permissions": {"ask": ask}});
    vec!["--settings".into(), settings.to_string()]
}

/// What a worker's log and start say when its agy won't start with the guard's `--settings`.
pub const UNGUARDED: &str = "This Antigravity won't start with the settings that make it ask before a worker edits outside its own worktree, so the worker runs without that guard on Auto.";

/// Where a worker's helper notes the agy that refused the guard, by its path and change time.
fn refused(data: &Path) -> PathBuf {
    data.join("antigravity-unguarded")
}

fn stamp(exe: &Path) -> String {
    let t = std::fs::metadata(exe).and_then(|m| m.modified());
    format!("{}\n{:?}", exe.display(), t.ok())
}

/// Notes, from a worker's session `dir`, whether agy `exe` took the guard, for later starts to say.
pub fn note_guard(dir: &Path, exe: &Path, took: bool) {
    let Some(data) = dir.parent().and_then(Path::parent) else {
        return;
    };
    let _ = match took {
        true => std::fs::remove_file(refused(data)),
        false => std::fs::write(refused(data), stamp(exe)),
    };
}

/// `UNGUARDED` when agy `exe`, as it is now, last refused the guard.
pub fn unguarded(data: &Path, exe: &Path) -> Option<String> {
    let noted = std::fs::read_to_string(refused(data)).ok()?;
    (noted == stamp(exe)).then(|| UNGUARDED.into())
}

/// The folders a worker's session `dir` is fenced off: its sessions' folder (its own worktree in
/// it), its lead's checkout and its project's main one, as the worker guard bounds them. None for
/// any other session.
pub fn fences(dir: &Path) -> Vec<PathBuf> {
    let Some(link) = std::fs::read(dir.join("worker.json")).ok() else {
        return vec![];
    };
    let link: Value = serde_json::from_slice(&link).unwrap_or_default();
    let (Some(sessions), Some(id)) = (dir.parent(), dir.file_name()) else {
        return vec![];
    };
    let Some(data) = sessions.parent() else {
        return vec![];
    };
    let lead = (link["parent"].as_str()).and_then(|p| crate::load(data, p).ok());
    let spec = crate::load(data, &id.to_string_lossy()).ok();
    let repo = (spec.and_then(|s| s.project)).and_then(|p| crate::projects::get(data, &p).ok());
    let all = [sessions.to_path_buf()].into_iter();
    let all = all.chain(lead.map(|l| PathBuf::from(l.cwd)));
    let all = all.chain(repo.map(|r| PathBuf::from(r.folder)));
    all.map(|p| brigadier_frames::canonical(&p).unwrap_or(p))
        .collect()
}

/// First stdin message to `brigadier helper antigravity`: opens or resumes the ACP session.
pub fn open(spec: &Spec, resume: Option<&str>) -> Value {
    let tools = !spec.opts.contains_key("no_tools") && !spec.opts.contains_key("sealed");
    let standing = if tools {
        // Its own advice is to ask yes/no in plain text, so its question tool is named.
        let ask = include_str!("../../standing/antigravity-ask.txt");
        let extra = format!("{}\n\n{ask}", rule_files(spec));
        let text = crate::agent::standing(spec, &extra);
        (!text.trim().is_empty()).then_some(text)
    } else {
        None
    };
    let mcp = library_mcp(spec);
    let mut open = json!({
        "cwd": spec.cwd,
        "dir": spec.dir.display().to_string(),
        "level": spec.level.as_deref().unwrap_or("ask"),
        "sealed": spec.opts.contains_key("sealed"),
        "summary": spec.opts.contains_key("summary"),
        "mcpServers": mcp,
    });
    if let Some(id) = resume {
        open["resume"] = id.into();
    }
    if let Some(model) = &spec.model {
        open["model"] = model.as_str().into();
    }
    if let Some(effort) = &spec.effort {
        open["effort"] = effort.as_str().into();
    }
    if let Some(append) = standing {
        open["systemAppend"] = append.into();
    }
    open
}

/// Rule files Antigravity doesn't load itself (e.g. `@` links or `CLAUDE.md` when only it exists).
fn rule_files(spec: &Spec) -> String {
    use crate::standing::rules;
    let on = crate::writer::switch;
    let mut picks: Vec<(PathBuf, bool)> = vec![];
    if on("global_rules") {
        let home = cli_home(spec, ".gemini", "");
        for name in ["AGENTS.md", "GEMINI.md"] {
            let p = home.join(name);
            if p.is_file() {
                picks.push((p, true));
            }
        }
    }
    if on("project_rules") {
        // Antigravity reads AGENTS.md / GEMINI.md; add CLAUDE.md when present without AGENTS.md.
        let (folder, native) = rules::home(spec);
        let own = rules::project(&folder, &["AGENTS.md", "GEMINI.md", "CLAUDE.md"]);
        picks.extend(own.into_iter().map(|p| {
            let loaded = p
                .file_name()
                .is_some_and(|n| n == "AGENTS.md" || n == "GEMINI.md");
            (p, native && loaded)
        }));
    }
    rules::text(&rules::gather(&picks, &|_| false))
}

/// One stdin line for the helper to run a turn (carries live model, effort, and level).
pub fn turn(spec: &Spec, text: &str) -> Value {
    let mut t = json!({
        "prompt": prompt_blocks(spec, text),
        "level": spec.level.as_deref().unwrap_or("ask"),
        "summary": spec.opts.contains_key("summary"),
        "sealed": spec.opts.contains_key("sealed"),
    });
    if let Some(model) = &spec.model {
        t["model"] = model.as_str().into();
    }
    if let Some(effort) = &spec.effort {
        t["effort"] = effort.as_str().into();
    }
    json!({"id": spec.cid, "turn": t})
}

/// The most image bytes one message sends inline: well under agy's 24 MB for a whole
/// conversation's media in one request, which no later turn of it could get past.
const INLINE_MAX: u64 = 16 << 20;

/// Builds ACP `ContentBlock[]` from text and attached images; one that can't be read, or would
/// pass `INLINE_MAX`, is named to the agent, which tells the user, rather than dropped unseen.
pub fn prompt_blocks(spec: &Spec, text: &str) -> Vec<Value> {
    let mut blocks = vec![json!({"type": "text", "text": text})];
    let mut left = INLINE_MAX;
    for path in &spec.images {
        let read = std::fs::metadata(path).and_then(|m| match m.len() > left {
            true => Ok(None),
            false => std::fs::read(path).map(Some),
        });
        let name = Path::new(path).display();
        let note = match read {
            Ok(Some(bytes)) => {
                left = left.saturating_sub(bytes.len() as u64);
                blocks.push(json!({
                    "type": "image",
                    "data": brigadier_frames::base64(&bytes),
                    "mimeType": crate::message::mime(path),
                }));
                continue;
            }
            Ok(None) => format!(
                "The user attached the image {name}, but it's too large to send: Antigravity takes up to {} MB of images in one message. Tell the user it didn't arrive.",
                INLINE_MAX >> 20
            ),
            Err(e) => format!(
                "The user attached the image {name}, but Brigadier couldn't read it ({e}). Tell the user it didn't arrive."
            ),
        };
        blocks.push(json!({"type": "text", "text": note}));
    }
    blocks
}

/// Translates a Brigadier control message into a helper stdin line.
pub fn control(spec: &Spec, msg: &Value) -> Result<Delivery, String> {
    let line = match msg["kind"].as_str() {
        Some("answer") => answer(spec, msg)?,
        Some("steer") => {
            let mut t = json!({
                "prompt": prompt_blocks(spec, s(msg, &["text"])),
                "level": spec.level.as_deref().unwrap_or("ask"),
            });
            if let Some(model) = &spec.model {
                t["model"] = model.as_str().into();
            }
            if let Some(effort) = &spec.effort {
                t["effort"] = effort.as_str().into();
            }
            json!({"id": spec.cid, "steer": t})
        }
        Some("interrupt") => json!({"id": spec.cid, "interrupt": true}),
        Some("stop_task") => {
            let mut line = turn(spec, &stopped(msg));
            line["steer"] = line["turn"].clone();
            line
        }
        _ => return Err("Antigravity takes no such control message.".into()),
    };
    Ok(Delivery::Stdin(format!("{line}\n")))
}

/// Instant slash commands routed through the helper.
pub fn command(spec: &Spec, name: &str) -> Result<Delivery, String> {
    match name {
        "compact" => Ok(Delivery::Stdin(format!(
            "{}\n",
            json!({"id": spec.cid, "compact": true})
        ))),
        _ => Err("This agent has no command by that name".into()),
    }
}

/// Formats an approval or question answer for the ACP helper.
fn answer(spec: &Spec, msg: &Value) -> Result<Value, String> {
    let r = &msg["request"];
    let cli = &r["cli"];
    if cli["ask"] == true {
        return Ok(json!({"id": spec.cid, "answer": {"text": asked(r, msg)}}));
    }
    let decision = msg["decision"].as_str().unwrap_or("");
    let allowed = decision != "deny";
    if cli["elicitation"] == true {
        let result = match allowed {
            true => super::server::elicitation::content(cli, msg),
            false => json!({"action": "decline"}),
        };
        return Ok(json!({"id": spec.cid, "answer": {"rid": cli["rid"], "result": result}}));
    }
    let result = if r["items"].is_array() {
        question_result(cli, msg)
    } else {
        let option_id = if allowed {
            cli["allow_id"].as_str().unwrap_or("allow")
        } else {
            cli["deny_id"].as_str().unwrap_or("deny")
        };
        json!({"outcome": {"outcome": "selected", "optionId": option_id}})
    };
    let mut line = json!({"id": spec.cid, "answer": {"rid": cli["rid"], "result": result}});
    if decision == "allowSession" {
        line["grant"] = r.clone();
    }
    let why = msg["reason"].as_str().map_or("", str::trim);
    if !allowed && !why.is_empty() {
        line["after"] = denied(msg).into();
    }
    Ok(line)
}

/// The answers to its `ask_question` as its next prompt: each question with its answer, or the
/// user's own words.
fn asked(r: &Value, msg: &Value) -> String {
    if let Some(reply) = msg["reply"].as_str() {
        return reply.into();
    }
    let given = msg["answers"].as_array().cloned().unwrap_or_default();
    (r["items"].as_array().into_iter().flatten().enumerate())
        .map(|(i, q)| {
            let a = given.get(i).and_then(Value::as_str);
            let a = a.unwrap_or("Skipped: use your own judgment.");
            format!("{}\n{a}", s(q, &["text"]))
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// Maps Brigadier question answers to ACP `session/request_permission` option selection: only an
/// offered option, by its id or its one name; anything else cancels the question.
fn question_result(cli: &Value, msg: &Value) -> Value {
    let options = cli["options"].as_array().cloned().unwrap_or_default();
    let chosen = msg["reply"]
        .as_str()
        .map(String::from)
        .or_else(|| {
            msg["answers"]
                .as_array()
                .and_then(|a| a.first())
                .and_then(|v| v.as_str())
                .map(String::from)
        })
        .unwrap_or_default();
    let chosen = chosen.trim();
    let by_id = options
        .iter()
        .find(|o| o["optionId"].as_str() == Some(chosen));
    let named: Vec<&Value> = (options.iter())
        .filter(|o| o["name"].as_str() == Some(chosen))
        .collect();
    match by_id.or((named.len() == 1).then(|| named[0])) {
        Some(opt) => json!({"outcome": {"outcome": "selected", "optionId": opt["optionId"]}}),
        None => json!({"outcome": {"outcome": "cancelled"}}),
    }
}

/// Reads user & workspace MCP server configs from `~/.gemini/config/mcp_config.json` and
/// `<folder>/.agents/mcp_config.json`.
pub fn mcp_servers(spec: &Spec, folder: Option<&Path>) -> Vec<Value> {
    let home = cli_home(spec, ".gemini", "config/mcp_config.json");
    let mut paths = vec![];
    if let Some(dir) = folder {
        paths.push(dir.join(".agents/mcp_config.json"));
    }
    paths.push(home);
    let mut found = vec![];
    for path in paths {
        let raw: Value = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let src = path.display().to_string();
        for (name, def) in raw["mcpServers"].as_object().into_iter().flatten() {
            if def["disabled"] == true {
                continue;
            }
            let mut d = def.clone();
            d["name"] = name.as_str().into();
            d["source"] = src.as_str().into();
            found.push(d);
        }
    }
    found
}

/// Formats Brigadier's library MCP servers for ACP `session/new.mcpServers`, skipping any name
/// already loaded by the user's profile config so `agy` doesn't duplicate them as `<name>_<hash>`.
fn library_mcp(spec: &Spec) -> Vec<Value> {
    let Some(kit) = crate::library::kit(spec, &[], true) else {
        return vec![];
    };
    let own = mcp_servers(spec, Some(Path::new(&spec.cwd)));
    let existing: BTreeSet<String> = own
        .iter()
        .filter_map(|s| s["name"].as_str().map(String::from))
        .collect();
    let mut out = vec![];
    for s in &kit.servers {
        let name = crate::library::named(s["name"].as_str().unwrap_or(""));
        if name.is_empty()
            || existing.contains(&name)
            || super::super::guard::browser::competes(s).is_some()
        {
            continue;
        }
        if let Some(url) = s["to"].as_str().or_else(|| s["url"].as_str()) {
            let headers: Vec<Value> = s["headers"]
                .as_object()
                .into_iter()
                .flatten()
                .filter_map(|(k, v)| Some(json!({"name": k, "value": v.as_str()? })))
                .collect();
            out.push(json!({"type": "http", "name": name, "url": url, "headers": headers}));
        } else if let Some(cmd) = s["command"].as_str() {
            let args = s["args"].as_array().cloned().unwrap_or_default();
            let env: Vec<Value> = s["env"]
                .as_object()
                .into_iter()
                .flatten()
                .filter_map(|(k, v)| Some(json!({"name": k, "value": v.as_str()? })))
                .collect();
            out.push(json!({"name": name, "command": cmd, "args": args, "env": env}));
        }
    }
    out
}

/// Built-in commands + discovered skills from project and global Antigravity folders.
pub fn fixed_commands(cwd: Option<&Path>, run: Option<&Spec>) -> Vec<Value> {
    let mut list = vec![json!({
        "name": "compact",
        "description": "Summarize the conversation to free up context",
        "kind": "command",
        "path": null,
        "instant": true
    })];
    let mut folders: Vec<(PathBuf, String)> = vec![];
    if let Some(dir) = cwd {
        for anc in files::up_to_repo(dir) {
            folders.push((anc.join(".gemini/skills"), String::new()));
            folders.push((anc.join(".agents/skills"), String::new()));
            folders.push((anc.join(".agent/skills"), String::new()));
        }
    }
    let home = run.map_or_else(|| home_path(".gemini"), |sp| cli_home(sp, ".gemini", ""));
    folders.push((home.join("config/skills"), String::new()));
    folders.push((home.join("antigravity-cli/skills"), String::new()));
    list.extend(files::skills_in(folders));
    crate::library::unique(&mut list);
    list
}
