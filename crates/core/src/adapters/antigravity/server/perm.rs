//! Handles incoming ACP requests: `elicitation/create` forms go to their own module, and
//! `session/request_permission`: sealed veto, the guards on a command or device tool, native `interaction_*` questions, live Full/Auto grants,
//! and interactive approval forwarding.

use super::{State, emit, write_rpc};
use crate::adapters::antigravity::{hooks, rules, worker as folder};
use crate::adapters::{Rule, Say, guard};
use brigadier_frames::commands::asked_line;
use brigadier_frames::system::s;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// The command line a tool's raw input names, if any, as the agent wrote it.
fn command(raw: &Value) -> Option<&str> {
    let line = hooks::COMMAND.iter().find_map(|k| raw[*k].as_str())?;
    Some(line.strip_prefix(hooks::DIRECT).unwrap_or(line))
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

    // Sealed turn: deterministically veto every tool call without touching user config.
    if st.sealed {
        emit("brigadier.denied", json!({}));
        respond_perm(st, rid, deny_id);
        return;
    }
    let cmd = command(&tc["rawInput"]).unwrap_or("");
    let data = st.session_dir.parent().and_then(|p| p.parent());
    let data = data.unwrap_or(Path::new(""));
    // An MCP tool that runs a device outside Brigadier: by ACP's `name`, else its title's
    // (`boot_sim(simulatorId: …)`). Only an MCP server's: a question's or a file's title is prose.
    let title = s(tc, &["title"]).split('(').next().unwrap_or("");
    let tool = tc["name"].as_str().unwrap_or(title);
    let mcp = tc["_meta"]["mcpServerName"].is_string();
    let ruled = ruled(st, tc, cmd);
    // Its reason goes with agy's next step, as a user's deny's does: the reply here takes none.
    let why = match cmd.is_empty() {
        true => (guard::device::mcp(tool).filter(|_| mcp && crate::mods::simulators_on(data)))
            .and_then(|why| guard::asked::unless(&why, &[], guard::asked::TOOL, None)),
        false => guard::shell::refused(cmd, data, Some(&st.session_dir)),
    }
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
    })
    // Not a line of `brigadier`'s own that runs nothing else, where words in a message aren't commands:
    // agy has held the user's denies to that one already.
    .or_else(|| {
        let denied = ruled == Some("deny") && !guard::line::calls(cmd, false);
        denied.then(|| DENIED.into())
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
    // fenced edit) but a tool call through `brigadier mcp`, which asks as a direct one does, a
    // session grant, the user's own rule, or a yes for the whole project where no rule of theirs asks
    // and agy isn't planning.
    let fences = !st.fences.is_empty();
    let worker = fences && !cmd.is_empty() && !relays(cmd);
    let card = || crate::adapters::antigravity::events::approval(&json!({"toolCall": tc}));
    if st.level == "full"
        || (st.level == "auto" && worker && ruled != Some("ask"))
        || (worker && ruled == Some("allow"))
        || guard::line::calls(cmd, st.level == "auto")
        || (st.level == "auto" && ruled != Some("ask") && fenced(&st.fences, tc))
        || grant_covers(&st.grants, tc, cmd)
        || (ruled != Some("ask") && st.current_mode != "plan" && crate::allowed::given(card()))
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
        json!({"id": id, "toolCall": tc, "options": opts, "cli": cli, "always": ruled == Some("ask")}),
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

const DENIED: &str =
    "The user's own rules forbid this, so it wasn't run; don't reach it another way.";

/// What the user's own rules say of a step agy asks for: "deny" or "ask" for a command or a server's
/// tool one names anywhere in it, "ask" for a written file, else "allow" for the one command it is.
/// agy itself refuses what it reads a deny in; this is for one in a part of a line it passed.
/// (antigravity.google/docs/permissions)
fn ruled(st: &State, tc: &Value, cmd: &str) -> Option<&'static str> {
    let (dir, fences) = (&st.session_dir, &st.fences);
    let home = crate::os::unindexed(dir, "antigravity");
    let saved = ["antigravity-acp/settings.json", "config/config.json"].map(|f| home.join(f));
    let [own, shared] = saved.map(|f| folder::json_file(&f).unwrap_or_default());
    let rules = |key: &str, kind: &str| -> Vec<&str> {
        let own = own["permissions"][key].as_array();
        let own = own.map_or(&[][..], Vec::as_slice);
        // The last ones are Brigadier's own (`worker::settings`): every server's tool denied, and
        // asks for a worker's fences, one each, then for its commands, or for `brigadier`'s.
        let added = match key {
            "deny" => 1,
            "ask" => fences.len() + 1,
            _ => 0,
        };
        let shared = shared["globalPermissionGrants"][key].as_array();
        let own = own[..own.len().saturating_sub(added)].iter();
        said(own.chain(shared.into_iter().flatten()), kind)
    };
    let direct = crate::adapters::antigravity::servers::server_tool(tc);
    let direct = direct.as_deref().and_then(|t| t.split_once('/'));
    let named = |key: &str| {
        if direct.is_some_and(|(s, t)| names(&rules(key, "mcp"), s, t).is_some()) {
            return true;
        }
        let mine = rules(key, "command");
        // What a deny may mean without agy reading it so asks: a regex that can't be read, and on
        // Windows, where agy holds a rule to the whole line, the command with more words.
        let maybe = match key {
            "ask" => rules("deny", "command"),
            _ => vec![],
        };
        let found = |file: &str, words: std::vec::IntoIter<String>| {
            let words: Vec<String> = [file.to_string()].into_iter().chain(words).collect();
            let whole = cfg!(windows) && key == "deny";
            let fits = |r: &&str| rules::covers(r, &words, whole).unwrap_or(key == "ask");
            mine.iter().chain(&maybe).any(fits).then(String::new)
        };
        !cmd.is_empty() && guard::started(cmd, &found, 0, cfg!(windows)).is_some()
    };
    if let Some(key) = ["deny", "ask"].into_iter().find(|key| named(key)) {
        return Some(key);
    }
    if cmd.is_empty() {
        let spec = (dir.ancestors().nth(2).zip(dir.file_name()))
            .and_then(|(data, id)| crate::load(data, id.to_str()?).ok());
        let cwd = PathBuf::from(spec.unwrap_or_default().cwd);
        let real = |p: &str| guard::worker::real(&cwd.join(p));
        let asked = rules("ask", "write_file").into_iter().any(|r| {
            let at = real(r.trim_end_matches("/*"));
            files(tc)
                .iter()
                .any(|f| r == "*" || real(f).starts_with(&at))
        });
        return asked.then_some("ask");
    }
    let words = crate::agent::plain_words(cmd)?;
    // On Windows agy holds an allow to the whole line.
    let whole = cfg!(windows);
    (rules("allow", "command").iter())
        .any(|r| rules::covers(r, &words, whole) == Some(true))
        .then_some("allow")
}

/// What each rule of a `kind` names: `github/*` of `mcp(github/*)`.
fn said<'a>(rules: impl Iterator<Item = &'a Value>, kind: &str) -> Vec<&'a str> {
    rules
        .filter_map(|r| r.as_str()?.trim().strip_prefix(kind)?.strip_prefix('('))
        .filter_map(|r| Some(r.strip_suffix(')')?.trim()))
        .collect()
}

/// The one of these `mcp` rules that names a server's tool.
fn names<'a>(rules: &[&'a str], server: &str, tool: &str) -> Option<&'a str> {
    let named = ["*", &format!("{server}/*"), &format!("{server}/{tool}")].map(String::from);
    rules.iter().copied().find(|r| named.iter().any(|n| n == r))
}

/// The user's rule for a server's tool, in the account's own files, less what every chat's copy of
/// them leaves out: a deny first, then an ask, which Full access never does, then an allow.
/// (antigravity.google/docs/permissions)
pub(in crate::adapters::antigravity) fn tool_rule(
    spec: &crate::Run,
    servers: &[Value],
    tool: &str,
) -> Option<Rule> {
    let [own, shared] = match rules::rules(spec) {
        Ok(both) => both,
        // No session starts on such a file either: what it denies can't be told.
        Err(text) => {
            let say = Say::Deny;
            return Some(Rule { say, text });
        }
    };
    let full = spec.level.as_deref() == Some("full");
    [
        ("deny", Say::Deny),
        ("ask", Say::Ask),
        ("allow", Say::Allow),
    ]
    .into_iter()
    .filter(|(_, say)| *say != Say::Ask || !full)
    .find_map(|(key, say)| {
        let all = [
            &own["permissions"][key],
            &shared["globalPermissionGrants"][key],
        ];
        let all = said(all.into_iter().filter_map(Value::as_array).flatten(), "mcp");
        let name = |s: &Value| names(&all, s["name"].as_str().unwrap_or(""), tool);
        let text = format!("mcp({})", servers.iter().find_map(name)?);
        Some(Rule { say, text })
    })
}

/// An edit, delete or move whose every file is in a worker's fences.
fn fenced(fences: &[PathBuf], tc: &Value) -> bool {
    if !matches!(tc["kind"].as_str(), Some("edit" | "delete" | "move")) {
        return false;
    }
    let mut files = files(tc).into_iter().peekable();
    files.peek().is_some()
        && files.all(|f| {
            let p = guard::worker::real(Path::new(f));
            fences.iter().any(|d| p.starts_with(d))
        })
}

/// The files a step names.
fn files(tc: &Value) -> Vec<&str> {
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
    named.chain(located).collect()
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
