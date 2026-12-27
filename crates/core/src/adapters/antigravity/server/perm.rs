//! Handles incoming ACP requests: `elicitation/create` forms go to their own module, and
//! `session/request_permission`: summary/sealed veto, D28
//! computer-use, agent-spawn, device and kill-by-name guards, native `interaction_*` questions, live Full/Auto grants,
//! and interactive approval forwarding.

use super::{State, emit, write_rpc};
use crate::adapters::{antigravity::hooks, asked_line, claude, guard, s};
use serde_json::{Value, json};
use std::path::Path;
use std::time::{Duration, Instant};

/// The command line a tool's raw input names, if any.
fn command(raw: &Value) -> Option<&str> {
    hooks::COMMAND.iter().find_map(|k| raw[*k].as_str())
}

fn handle_request(st: &mut State, v: Value) {
    let method = s(&v, &["method"]);
    let rid = v["id"].clone();
    if method == "elicitation/create" {
        return super::elicitation::create(st, rid, &v["params"]);
    }
    if method != "session/request_permission" {
        let err = json!({"code": -32601, "message": "Brigadier doesn't handle this request."});
        let _ = write_rpc(st, json!({"jsonrpc": "2.0", "id": rid, "error": err}));
        return;
    }
    let p = &v["params"];
    let tc = &p["toolCall"];
    let opts = p["options"].as_array().cloned().unwrap_or_default();
    let allow_id = pick_option(&opts, &["allow_once", "allow_always"]).unwrap_or("allow");
    let deny_id = pick_option(&opts, &["reject_once", "reject_always"]).unwrap_or("deny");

    // Summary or sealed turn: deterministically veto every tool call without touching user config.
    if st.summary
        || st.sealed
        || (!st.session_dir.as_os_str().is_empty() && crate::summary::running(&st.session_dir))
    {
        emit("brigadier.denied", json!({}));
        respond_perm(st, rid, deny_id);
        return;
    }
    // Computer-use (osascript/cliclick) and raw agent CLI spawn guards.
    let cmd = command(&tc["rawInput"]).unwrap_or("");
    // A device opened, booted or driven past `brigadier sim`, while Simulators is on and the user
    // didn't ask for it; a kill by name.
    let data = st.session_dir.parent().and_then(|p| p.parent());
    let sims = || data.is_none_or(crate::mods::simulators_on);
    // An MCP tool that runs a device outside Brigadier: by ACP's `name`, else its title's
    // (`boot_sim(simulatorId: …)`). Only an MCP server's: a question's or a file's title is prose.
    let title = s(tc, &["title"]).split('(').next().unwrap_or("");
    let tool = tc["name"].as_str().unwrap_or(title);
    let mcp = tc["_meta"]["mcpServerName"].is_string();
    // Its reason goes with agy's next step, as a user's deny's does: the reply here takes none.
    let why = match cmd.is_empty() {
        true => mcp
            .then(|| guard::device::mcp(tool, guard::device::SHELL))
            .flatten(),
        false => guard::device::refused(cmd, Some(&st.session_dir)),
    }
    .filter(|_| sims())
    .or_else(|| (!cmd.is_empty()).then(|| guarded(cmd, data)).flatten())
    .or_else(|| {
        // A worker's destructive git, or a change to a worktree not its own: ACP's kind names a
        // file's edit, delete or move.
        let kind = tc["kind"].as_str().unwrap_or(tool);
        let input =
            json!({"tool_name": kind, "tool_input": tc["rawInput"], "locations": tc["locations"]});
        let cwd = (hooks::FOLDER.iter())
            .find_map(|k| tc["rawInput"][*k].as_str().filter(|c| !c.is_empty()))
            .map(Path::new);
        // Then a folder chat's edit in a repo's own checkout [D494].
        guard::worker::refused(&input, cmd, Some(&st.session_dir), cwd).or_else(|| {
            let files = guard::worker::files(kind, &input);
            crate::folder::edit_refused(&files, cwd.unwrap_or(Path::new("/")), &st.session_dir)
        })
    });
    if let Some(why) = why {
        emit("brigadier.denied", json!({}));
        hooks::inject(&st.session_dir, &why);
        respond_perm(st, rid, deny_id);
        return;
    }
    // Native questions share session/request_permission with toolCallId starting with `interaction_`.
    if s(tc, &["toolCallId"]).starts_with("interaction_") {
        let key = rid_str(&rid);
        let id = format!("{}-{}", st.nonce, key);
        st.awaiting.insert(key, (rid.clone(), id.clone()));
        let cli = json!({"rid": rid, "options": opts});
        emit(
            "brigadier.question",
            json!({"id": id, "toolCall": tc, "options": opts, "cli": cli}),
        );
        return;
    }
    // Live Full level, pure `brigadier` CLI calls (on Ask only those that run nothing else), in Auto
    // a worker's own edit or any command the guards passed (its agy asks for every command and each
    // fenced edit) but a tool call through `brigadier mcp`, which asks as a direct one does, or a
    // session grant.
    let worker = !st.fences.is_empty() && !relays(cmd);
    if st.level == "full"
        || (st.level == "auto" && !cmd.is_empty() && worker)
        || guard::line::calls(cmd, st.level == "auto")
        || (st.level == "auto" && fenced(&st.fences, tc))
        || grant_covers(&st.grants, tc, cmd)
    {
        respond_perm(st, rid, allow_id);
        return;
    }
    let key = rid_str(&rid);
    let id = format!("{}-{}", st.nonce, key);
    st.awaiting.insert(key, (rid.clone(), id.clone()));
    let cli = json!({"rid": rid, "allow_id": allow_id, "deny_id": deny_id});
    emit(
        "brigadier.approval",
        json!({"id": id, "toolCall": tc, "options": opts, "cli": cli}),
    );
}

/// Whether a line runs a tool through `brigadier mcp call`, wherever it is in it. Words the shell or
/// `xargs` fills in may be those two.
fn relays(cmd: &str) -> bool {
    // cmd's `%X%` and `^`, and PowerShell's `@a`, too.
    let filled: &[char] = match cfg!(windows) {
        true => &['$', '`', '{', '%', '^', '@'],
        false => &['$', '`', '{'],
    };
    let found = |file: &str, words: std::vec::IntoIter<String>| {
        let mut words = words.filter(|w| !w.starts_with("--"));
        let mut is = |name: &str| match words.next() {
            Some(w) if w == name => None,
            w => Some(w.is_none_or(|w| w.contains(filled))),
        };
        let runs = is("mcp").or_else(|| is("call")).unwrap_or(true);
        (file == "brigadier" && runs).then(String::new)
    };
    guard::started(cmd, &found, 0, cfg!(windows)).is_some()
}

/// A request, judged now; but a build waits, before it's judged, while its worktree's build output
/// copies in [D56], as every other agent's shell hook makes it: on a thread of its own, so agy's
/// other messages and a Stop go on. A Stop meanwhile answers it cancelled, and it's never judged.
pub(super) fn request(state: &super::Shared, v: Value) {
    let cmd = command(&v["params"]["toolCall"]["rawInput"]);
    let mut st = state.lock().unwrap();
    let builds =
        v["method"] == "session/request_permission" && cmd.is_some_and(guard::steer::builds);
    let dir = (builds && !st.session_dir.as_os_str().is_empty())
        .then(|| {
            st.session_dir
                .ancestors()
                .find(|d| crate::worktree_setup::copying(d))
        })
        .flatten()
        .map(Path::to_path_buf);
    let Some(dir) = dir else {
        return handle_request(&mut st, v);
    };
    let key = rid_str(&v["id"]);
    st.copy_waits.insert(key.clone(), v["id"].clone());
    drop(st);
    let state = state.clone();
    std::thread::spawn(move || {
        eprintln!("{}", crate::worktree_setup::COPYING);
        let (from, waits) = (Instant::now(), || {
            state.lock().unwrap().copy_waits.contains_key(&key)
        });
        while waits() && crate::worktree_setup::copying(&dir) && from.elapsed().as_secs() < 540 {
            std::thread::sleep(Duration::from_millis(500));
        }
        let mut st = state.lock().unwrap();
        if st.copy_waits.remove(&key).is_some() {
            handle_request(&mut st, v);
        }
    });
}

/// Pending approvals or `interaction_*` questions dropped on Stop: agy hears each cancelled and its
/// card closes; a build still waiting on its copy is cancelled unjudged.
pub(super) fn cancel(st: &mut State) {
    for (_, rid) in std::mem::take(&mut st.copy_waits) {
        let _ = write_rpc(
            st,
            json!({"jsonrpc": "2.0", "id": rid, "result": {"outcome": {"outcome": "cancelled"}}}),
        );
    }
    for (_, (rid, id)) in std::mem::take(&mut st.awaiting) {
        let _ = write_rpc(
            st,
            json!({"jsonrpc": "2.0", "id": rid, "result": {"outcome": {"outcome": "cancelled"}}}),
        );
        emit("brigadier.resolved", json!({"id": id}));
    }
}

/// A shell command another guard refuses, with its reason: the user's apps driven in front of
/// them, an agent's CLI started, a kill by name, a page opened in another browser, a commit that
/// credits an agent.
fn guarded(cmd: &str, data: Option<&Path>) -> Option<String> {
    (claude::hooks::drives(cmd).then(|| claude::hooks::refusal(data.unwrap_or(Path::new("")))))
        .or_else(|| guard::starts_agent(cmd).map(|cli| guard::refusal(&cli)))
        .or_else(|| guard::steer::kills(cmd))
        .or_else(|| guard::browser::opens(cmd))
        .or_else(|| guard::steer::attribution(cmd))
}

fn pick_option<'a>(opts: &'a [Value], kinds: &[&str]) -> Option<&'a str> {
    for k in kinds {
        if let Some(id) = opts
            .iter()
            .find(|o| o["kind"].as_str() == Some(*k))
            .and_then(|o| o["optionId"].as_str())
        {
            return Some(id);
        }
    }
    None
}

fn respond_perm(st: &mut State, rid: Value, option_id: &str) {
    let result = json!({"outcome": {"outcome": "selected", "optionId": option_id}});
    let _ = write_rpc(st, json!({"jsonrpc": "2.0", "id": rid, "result": result}));
}

pub(super) fn rid_str(rid: &Value) -> String {
    rid.as_str().map_or_else(|| rid.to_string(), String::from)
}

/// An edit, delete or move whose every file is in a worker's fences.
fn fenced(fences: &[std::path::PathBuf], tc: &Value) -> bool {
    if !matches!(tc["kind"].as_str(), Some("edit" | "delete" | "move")) {
        return false;
    }
    let raw = &tc["rawInput"];
    let keys = [
        "Path",
        "TargetFile",
        "AbsolutePath",
        "path",
        "file_path",
        "source",
        "destination",
    ];
    let named = keys.iter().filter_map(|k| raw[*k].as_str());
    let located =
        (tc["locations"].as_array().into_iter().flatten()).filter_map(|l| l["path"].as_str());
    let mut files = named.chain(located).peekable();
    files.peek().is_some()
        && files.all(|f| {
            let p = guard::worker::real(Path::new(f));
            fences.iter().any(|d| p.starts_with(d))
        })
}

fn grant_covers(grants: &[Value], tc: &Value, cmd: &str) -> bool {
    let unwrapped = if cmd.is_empty() {
        String::new()
    } else {
        asked_line(cmd)
    };
    let path = tc["rawInput"]["Path"]
        .as_str()
        .or_else(|| tc["rawInput"]["TargetFile"].as_str())
        .or_else(|| tc["rawInput"]["path"].as_str())
        .unwrap_or("");
    grants.iter().any(|g| {
        let pat = g["grant"]["pattern"].as_str().unwrap_or("");
        match g["grant"]["scope"].as_str() {
            // A server's tool by the whole line: unwrapping drops what follows a shell's script.
            Some("command") if crate::agent::mcp_prefix(pat).is_some() => {
                cmd == pat || crate::agent::mcp_prefix(cmd).as_deref() == Some(pat)
            }
            Some("command") => !unwrapped.is_empty() && unwrapped == pat,
            Some("tool") => {
                cmd.is_empty()
                    && crate::adapters::antigravity::servers::server_tool(tc).as_deref()
                        == Some(pat)
            }
            Some("edits") => {
                !path.is_empty() && !pat.is_empty() && std::path::Path::new(path).starts_with(pat)
            }
            _ => false,
        }
    })
}
