//! Antigravity CLI launch config, stdin commands for its ACP helper, MCP discovery, and skills.

use super::super::{Delivery, base_env, cli_home, denied, files, home_path, s, stopped};
use crate::Spec;
use serde_json::{Value, json};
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
    // Its own compaction no later than ours, in tokens; a summary turn's is its own [D31].
    if !spec.opts.contains_key("summary") {
        let cap = crate::rebirth::net(spec, "antigravity").to_string();
        set_env(&mut env, "AGY_CLI_AUTO_COMPACT_OVERRIDE", &cap);
    }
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
        let token = own(home, "antigravity-oauth-token");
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

/// The file `name` in agy's own folder of `home`: an isolated account's, else the computer's.
pub(super) fn own(home: &Path, name: &str) -> Option<PathBuf> {
    ["antigravity-acp", "antigravity-cli"]
        .map(|app| home.join(app).join(name))
        .into_iter()
        .find(|p| p.is_file())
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

/// `agy`'s Auto sandbox can't run `brigadier`, and its hook lifts it only for the calls that ask
/// nobody: not `check`, `preview`, `mcp call` or a line with another program in it.
const UNBOXED: &str = "Run each `brigadier` command as its own call with `BypassSandbox` true: it can't run in your sandbox.";

/// First stdin message to `brigadier helper antigravity`: opens or resumes the ACP session.
pub fn open(spec: &Spec, resume: Option<&str>) -> Value {
    let tools = !spec.opts.contains_key("no_tools") && !spec.opts.contains_key("sealed");
    let standing = if tools {
        // Its own advice is to ask yes/no in plain text, so its question tool is named.
        let ask = include_str!("../../standing/antigravity-ask.txt");
        let extra = format!("{}\n\n{ask}\n\n{UNBOXED}", rule_files(spec));
        // It loads the ones in its own folders itself.
        let has = fixed_commands(Some(Path::new(&spec.cwd)), Some(spec));
        let extra = extra + &crate::library::listed(spec, &has);
        let text = crate::agent::standing(spec, &extra);
        (!text.trim().is_empty()).then_some(text)
    } else {
        None
    };
    let mut open = json!({
        "cwd": spec.cwd,
        "dir": spec.dir.display().to_string(),
        "level": spec.level.as_deref().unwrap_or("ask"),
        "sealed": spec.opts.contains_key("sealed"),
        "summary": spec.opts.contains_key("summary"),
        // None: it reaches every one through `brigadier mcp`, as each agent does.
        "mcpServers": [],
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
    // Words that name none of its options have no place in its reply: they go after it.
    let said = msg["reply"].as_str().or(msg["answers"][0].as_str());
    if line["answer"]["result"]["outcome"]["outcome"] == "cancelled"
        && said.is_some_and(|a| !a.trim().is_empty())
    {
        let words = asked(r, msg);
        line["after"] =
            format!("Your question's answer, in other words than its options:\n{words}").into();
        // The user's own words, so they go as theirs; a deny's reason goes as the system's.
        line["said"] = true.into();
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
            let a = a.unwrap_or(crate::adapters::SKIPPED);
            format!("{}\n{a}", s(q, &["text"]))
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// Maps Brigadier question answers to ACP `session/request_permission` option selection: only an
/// offered option, by its id or its one name; anything else cancels it, its words sent after.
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

/// The MCP servers of `<folder>/.agents/mcp_config.json`, the user's
/// `~/.gemini/config/mcp_config.json` and each of their plugins that's on.
pub fn mcp_servers(spec: &Spec, folder: Option<&Path>) -> Vec<Value> {
    let read = |p: PathBuf| super::worker::json_file(&p).unwrap_or_default();
    let config = cli_home(spec, ".gemini", "config");
    let mut plugins: Vec<PathBuf> = (std::fs::read_dir(config.join("plugins")).into_iter())
        .flatten()
        .flatten()
        .map(|e| e.path())
        .collect();
    plugins.sort();
    let set = read(config.join("config.json"));
    // The user's own switch wins over what the plugin says of itself.
    plugins.retain(|p| {
        let name = p.file_name().unwrap_or_default().to_string_lossy();
        (set["plugins"][&*name]["enabled"].as_bool())
            .unwrap_or_else(|| read(p.join("plugin.json"))["disabled"] != true)
    });
    let own = folder.map(|dir| (dir.join(".agents"), false));
    let all = (own.into_iter())
        .chain([(config, false)])
        .chain(plugins.into_iter().map(|p| (p, true)));
    let mut found = vec![];
    for (dir, plugin) in all {
        let path = dir.join("mcp_config.json");
        let src = path.display().to_string();
        for (name, def) in read(path)["mcpServers"].as_object().into_iter().flatten() {
            if !def.is_object() || def["disabled"] == true {
                continue;
            }
            let mut d = def.clone();
            d["name"] = name.as_str().into();
            d["source"] = src.as_str().into();
            // agy's older key for the same.
            if d["url"].is_null() && d["serverUrl"].is_string() {
                d["url"] = d["serverUrl"].clone();
            }
            if plugin && d["command"].is_string() {
                as_plugin(&mut d, &dir, &plugin_data(spec, &dir));
            }
            found.push(d);
        }
    }
    found
}

/// A plugin's server as agy starts it: told its folder and its `data` one, by variable and by name,
/// and a relative `cwd` read from the first.
fn as_plugin(server: &mut Value, dir: &Path, data: &Path) {
    let [root, data] = [dir, data].map(|p| p.display().to_string());
    let fill = |v: &mut Value| {
        if let Some(s) = v.as_str() {
            *v = (s.replace("${PLUGIN_ROOT}", &root))
                .replace("${PLUGIN_DATA}", &data)
                .into();
        }
    };
    (server["args"].as_array_mut().into_iter().flatten()).for_each(fill);
    fill(&mut server["cwd"]);
    let cwd = dir.join(server["cwd"].as_str().unwrap_or(""));
    server["cwd"] = cwd.display().to_string().into();
    if !server["env"].is_object() {
        server["env"] = json!({});
    }
    (server["env"].as_object_mut().into_iter().flatten()).for_each(|(_, v)| fill(v));
    server["env"]["PLUGIN_ROOT"] = root.as_str().into();
    server["env"]["PLUGIN_DATA"] = data.as_str().into();
}

/// Where agy keeps the data of the plugin in `dir`: in its own app folder, the one that has some
/// already, else the one it uses for this account, made as agy makes it.
fn plugin_data(spec: &Spec, dir: &Path) -> PathBuf {
    let mut apps = ["antigravity-cli", "antigravity-acp"];
    if spec.account.is_some() {
        apps.reverse();
    }
    let at = apps.map(|app| {
        let kept = cli_home(spec, ".gemini", app).join("plugin_data");
        kept.join(dir.file_name().unwrap_or_default())
    });
    let data = at.iter().find(|p| p.is_dir()).unwrap_or(&at[0]).clone();
    let _ = std::fs::create_dir_all(&data);
    data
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
