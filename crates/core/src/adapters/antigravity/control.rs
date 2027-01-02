//! Antigravity CLI launch config, stdin commands for its ACP helper, and skills.

use super::super::setup::set_env;
use super::super::{Adapter, Delivery, base_env, cli_home, denied, files, own_home, stopped};
use crate::Run;
use brigadier_frames::system::s;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// Environment for `agy acp`: disables background self-update, and keeps extra Brigadier accounts
/// strictly in file-backed storage under `GEMINI_HOME` so they don't collide with the OS keyring
/// or take the terminal's `GEMINI_API_KEY`.
pub fn env(spec: &Run, exe: &Path) -> Vec<(String, String)> {
    let mut env = base_env(spec, exe, &super::Antigravity.login_keys(spec));
    set_env(&mut env, "AGY_CLI_DISABLE_AUTO_UPDATE", "true");
    // Its own compaction no later than ours, in tokens [D31].
    let cap = crate::rebirth::net(spec, "antigravity").to_string();
    set_env(&mut env, "AGY_CLI_AUTO_COMPACT_OVERRIDE", &cap);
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

/// Full environment for agy's own commands: `models`, `usage --json` and `conversations clean`.
/// Isolated accounts ALWAYS point `HOME` at their own `usage-home` so an unsigned-in or linked
/// account never silently reads the default computer login's quota.
pub fn usage_env(spec: &Run, exe: &Path) -> Vec<(String, String)> {
    let mut env = env(spec, exe);
    if let Some((_, home)) = &spec.account {
        let to = check_home(spec);
        // How a linked profile signs in, where that isn't with Google.
        mirror(home, &to, "settings.json");
        let h = to.display().to_string();
        set_env(&mut env, "HOME", &h);
        #[cfg(windows)]
        set_env(&mut env, "USERPROFILE", &h);
    }
    env
}

/// A home with the account's sign-in and no chats, for the check.
pub(super) fn check_home(spec: &Run) -> PathBuf {
    let to = match &spec.account {
        Some((_, home)) => home.join("usage-home"),
        None => crate::data_dir().join("agents/antigravity-check"),
    };
    let from = cli_home(spec, ".gemini", "");
    mirror(&from, &to, "antigravity-oauth-token");
    to
}

/// Keeps agy's file `name` in the home `to` as the account's is in `from`, gone where that is.
fn mirror(from: &Path, to: &Path, name: &str) {
    let dst = to.join(".gemini/antigravity-cli").join(name);
    if let Some(parent) = dst.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Some(new) = own(from, name).and_then(|src| std::fs::read(src).ok()) {
        // Whole or not at all: another `agy` may be reading it.
        if std::fs::read(&dst).ok().as_ref() != Some(&new) {
            let id = brigadier_frames::system::uuid();
            let tmp = dst.with_file_name(format!(".{id}.tmp"));
            let _ = brigadier_frames::atomic::write_atomic_private(&dst, &tmp, &new);
        }
    } else {
        let _ = std::fs::remove_file(&dst);
    }
}

/// Deletes conversation `id` with agy's own command.
pub(super) fn clean(spec: &Run, exe: &Path, cwd: &Path, id: &str) {
    let fallback = std::env::temp_dir();
    let dir = if cwd.is_dir() { cwd } else { &fallback };
    let mut cmd = brigadier_frames::spawn::windowless(exe);
    cmd.args(["conversations", "clean", "-y", id])
        .env_clear()
        .envs(usage_env(spec, exe))
        .current_dir(dir);
    let _ = brigadier_frames::system::run(&mut cmd, 15);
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
pub fn account_flags(spec: &Run) -> Vec<String> {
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

/// `agy`'s Auto sandbox can't run `brigadier`, and Brigadier's hook lifts it only for a line of plain
/// `brigadier` calls: not `check`, `preview`, `mcp call` or a line with another program in it.
const UNBOXED: &str = "Run each `brigadier` command as its own call with `BypassSandbox` true: it can't run in your sandbox.";

/// First stdin message to `brigadier helper antigravity`: opens or resumes the ACP session.
pub fn open(spec: &Run, resume: Option<&str>) -> Value {
    let tools = !spec.opts.contains_key("no_tools") && !spec.opts.contains_key("sealed");
    let standing = if tools {
        // Its own advice is to ask yes/no in plain text, so its question tool is named.
        let ask = include_str!("ask.txt");
        let extra = format!("{}\n\n{ask}\n\n{UNBOXED}", rule_files(spec));
        // It loads the ones in the project's folders itself, and no flag stops it.
        let cwd = Path::new(&spec.cwd);
        let top = files::up_to_repo(cwd).last().unwrap_or(cwd);
        let mut has = fixed_commands(Some(cwd), Some(spec));
        has.retain(|k| (k["path"].as_str()).is_some_and(|p| Path::new(p).starts_with(top)));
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
        // None: `brigadier mcp` reaches them.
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
fn rule_files(spec: &Run) -> String {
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
pub fn turn(spec: &Run, text: &str) -> Value {
    let mut t = json!({
        "prompt": prompt_blocks(spec, text),
        "level": spec.level.as_deref().unwrap_or("ask"),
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
pub fn prompt_blocks(spec: &Run, text: &str) -> Vec<Value> {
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
pub fn control(spec: &Run, msg: &Value) -> Result<Delivery, String> {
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

/// Formats an approval or question answer for the ACP helper.
fn answer(spec: &Run, msg: &Value) -> Result<Value, String> {
    let r = &msg["request"];
    let cli = &r["cli"];
    if cli["ask"] == true {
        return Ok(json!({"id": spec.cid, "answer": {"text": asked(r, msg)}}));
    }
    let decision = msg["decision"].as_str().unwrap_or("");
    let allowed = decision != "deny";
    if cli["elicitation"] == true {
        let result = match allowed {
            true => crate::elicitation::content(cli, msg),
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

/// The skills from project and global Antigravity folders.
pub fn fixed_commands(cwd: Option<&Path>, run: Option<&Run>) -> Vec<Value> {
    let mut list = vec![];
    let mut folders: Vec<(PathBuf, String)> = vec![];
    if let Some(dir) = cwd {
        for anc in files::up_to_repo(dir) {
            folders.push((anc.join(".gemini/skills"), String::new()));
            folders.push((anc.join(".agents/skills"), String::new()));
            folders.push((anc.join(".agent/skills"), String::new()));
        }
    }
    let home = run.map_or_else(|| own_home(".gemini"), |sp| cli_home(sp, ".gemini", ""));
    folders.push((home.join("config/skills"), String::new()));
    folders.push((home.join("antigravity-cli/skills"), String::new()));
    list.extend(files::skills_in(folders));
    crate::library::unique(&mut list);
    list
}
