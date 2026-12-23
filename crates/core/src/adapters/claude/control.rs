//! Claude Code's control channel on stdin and stdout [D159]: its permission prompts and questions
//! come as `can_use_tool` requests and are answered by their `request_id`; Brigadier's own
//! requests (a stop, a new level or model) get a reply by theirs. Shapes per the Agent SDK's
//! public docs and types (code.claude.com/docs/en/agent-sdk/user-input).

use super::super::{Delivery, Event, Retune, s, uuid};
use crate::Spec;
use serde_json::{Value, json};
use std::path::Path;

/// A level as Claude's own permission mode: Auto is its real auto mode [D175].
pub fn mode(level: &str) -> &'static str {
    match level {
        "full" => "bypassPermissions",
        "auto" => "auto",
        _ => "default",
    }
}

/// An action its rule or reviewer turned down [D487]; or one its auto mode's check gave no verdict
/// on (unavailable, an outage, no check this session), never judged: the turn asks instead [D455].
// shortcut: a single outage denial has no code, only its words; match a code if the CLI gives one.
pub fn denied(v: &Value) -> Event {
    let unchecked = v["decision_reason_type"] == "classifier"
        && (s(v, &["decision_reason_code"]).starts_with("auto_mode_")
            || s(v, &["decision_reason"]) == "Classifier unavailable"
            || s(v, &["message"]).contains("cannot determine the safety"));
    if unchecked {
        Event::Unchecked
    } else {
        Event::Denied
    }
}

/// The level a permission mode Claude reports runs at, `mode`'s inverse; None for a mode no level names.
fn level_of(m: &str) -> Option<&'static str> {
    ["ask", "auto", "full"].into_iter().find(|l| mode(l) == m)
}

/// A request of Brigadier's own, and the id its reply will carry.
fn request(body: Value) -> (String, String) {
    let id = format!("brigadier-{}", uuid());
    let line = json!({"type": "control_request", "request_id": id, "request": body});
    (format!("{line}\n"), id)
}

/// Asks Claude to connect again each server the session's proxy couldn't answer its connect for
/// (the Agent SDK's `reconnectMcpServer`), before the message: it never dials a failed one itself.
pub fn redial(spec: &Spec) -> String {
    (crate::library::unreached(spec).iter())
        .map(|name| request(json!({"subtype": "mcp_reconnect", "serverName": name})).0)
        .collect()
}

/// A level, model or effort goes to the child as its own confirmed requests, idle or mid-turn [D222,
/// D17]; its subagents' allowlist, an effort back to none or a new compaction window can't: it starts again [D376].
pub fn retune(last: &Spec, next: &Spec) -> Retune {
    let unset = last.effort != next.effort && next.effort.is_none();
    let window = last.model != next.model && compact_window(last) != compact_window(next);
    if unset || window || last.ruled.models != next.ruled.models {
        return Retune::Restart;
    }
    let mut changes = vec![];
    if let Some(level) = next.level.as_deref().filter(|_| last.level != next.level) {
        changes.push(json!({"subtype": "set_permission_mode", "mode": mode(level)}));
    }
    if last.model != next.model {
        // With none picked, the alias of its own default.
        let model = next.model.as_deref().unwrap_or("default");
        changes.push(json!({"subtype": "set_model", "model": model}));
    }
    if last.effort != next.effort
        && let Some(e) = next.effort.as_deref()
    {
        changes.push(json!({"subtype": "apply_flag_settings", "settings": {"effortLevel": e}}));
    }
    if changes.is_empty() {
        return Retune::InMessage;
    }
    let (lines, ids): (Vec<String>, Vec<String>) = changes.into_iter().map(request).unzip();
    Retune::Confirm(Delivery::Stdin(lines.concat()), ids)
}

/// The commit style the message writer follows, so the agent's own commits match [D1029], and
/// the `brigadier` line [D2025]. Its own messages between sessions off, so every one goes through
/// Brigadier and shows in the thread [D2035]: none come in, and it can't list or message the
/// others. A subagent's final result comes back without `SendMessage` [D311].
/// Every launch is naked, a lead's too [D58]: no MCP servers or user settings, only the project's
/// [D89], Claude's own commands and skills kept [D60]; every server only through `brigadier mcp`
/// [D209]. `standing` turns its Workflow tool off [D29].
pub fn naked(argv: &mut Vec<String>) {
    let flags = [
        "--strict-mcp-config",
        "--mcp-config",
        r#"{"mcpServers":{}}"#,
    ];
    let more = ["--setting-sources", "project,local"];
    argv.extend(flags.into_iter().chain(more).map(String::from));
}

/// Claude's tag for its caller [D235]. Untagged, `-p` is `sdk-cli`, whose 5-hour limit drains about
/// twice as fast as the terminal's; tagged `brigadier`, at the terminal's rate (Claude Code 2.1.337).
/// It is undocumented, so the documented app name goes with it, which only names it in the
/// User-Agent. MCP Tasks fail under either, as untagged.
pub const ENTRYPOINT: &str = "CLAUDE_CODE_ENTRYPOINT";
/// `0` or `off` in the login shell, or the daemon's env that shell inherits, takes the tag off.
pub const SWITCH: &str = "BRIGADIER_ENTRYPOINT";

/// A `claude` process's env, tagged unless the switch is off; an inherited tag never passes.
pub fn env(spec: &Spec, exe: &Path) -> Vec<(String, String)> {
    let mut env = super::super::base_env(spec, exe, &[]);
    let app = format!("brigadier/{}", env!("CARGO_PKG_VERSION"));
    env.push(("CLAUDE_AGENT_SDK_CLIENT_APP".into(), app));
    let login = super::super::setup::login();
    let off = (login.vars.get(SWITCH)).is_some_and(|v| matches!(v.as_str(), "0" | "off"));
    // An API key's subscriber credits refuse a tag Claude doesn't know [D235].
    if !off && !super::mcp::api_key(spec) {
        env.push((ENTRYPOINT.into(), "brigadier".into()));
        // Tagged, it loads its Artifact tools and SendFeedback on every request: about 14k tokens.
        env.push(("CLAUDE_CODE_DISABLE_ARTIFACT".into(), "1".into()));
        env.push(("CLAUDE_CODE_SEND_FEEDBACK".into(), "0".into()));
    }
    env
}

/// Every launch's own env: its compaction past the ceiling only, as Brigadier's cycle comes first
/// [D7, D31]: Claude Code compacts (or clears old tool results) at its window less its output
/// reserve (20k at most) and 13k, so the window is the ceiling plus those (100k at least, its own
/// floor), held under its model's own: its model's window sets it [D65 Q13]. No `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`: it only lowers that. Its to-do tool on every
/// model, as TodoWrite's whole list (tools-reference) [D104, D116]; its auto memory as the switch
/// says, `0` even over `autoMemoryEnabled: false` [D2049].
/// shortcut: the 20k and 13k are Claude Code 2.1.336's (`rVr`, `wKe`); recheck if it fires off C.
/// A worker or helper, its turns seconds apart, caches at the 5-minute rate (`FORCE_PROMPT_CACHING_5M`).
pub fn own(spec: &Spec, env: &mut Vec<(String, String)>) {
    if let Some(window) = compact_window(spec) {
        env.push(("CLAUDE_CODE_AUTO_COMPACT_WINDOW".into(), window.to_string()));
    }
    if spec.naked {
        env.push(("FORCE_PROMPT_CACHING_5M".into(), "1".into()));
    }
    let memory = if super::super::memory(spec) { "0" } else { "1" };
    env.push(("CLAUDE_CODE_DISABLE_AUTO_MEMORY".into(), memory.into()));
    if crate::rebirth::todo() {
        let todo = [
            ("CLAUDE_CODE_ENABLE_TODO_TOOLS", "1"),
            ("CLAUDE_CODE_ENABLE_TASKS", "0"),
        ];
        env.extend(todo.map(|(k, v)| (k.into(), v.into())));
    }
}

/// `own`'s compaction window; a summary turn has none: its CLI compacts only at its own window [D31].
fn compact_window(spec: &Spec) -> Option<u64> {
    let net = || (crate::rebirth::net(spec, "claude") + 33_000).max(100_000);
    (!spec.opts.contains_key("summary")).then(net)
}

/// TodoWrite is deferred; `ENABLE_TOOL_SEARCH=false` loads it but costs 16-31k tokens [D250].
/// A resumed conversation keeps the text its record holds (its CLI's system prompt snapshot), so
/// its cached prefix holds; a fresh one gets it rendered anew.
pub fn standing(spec: &Spec) -> Vec<String> {
    let load = concat!("\n\n", include_str!("../../standing/claude-todo.txt"));
    // Its `PostToolBatch` hook hands what waits in the strip over at each step's end [D49].
    let me = brigadier_frames::beside("brigadier");
    let hook = |what: &str| {
        format!(
            "'{}' hook {what}",
            me.display().to_string().replace('\'', r"'\''")
        )
    };
    // Its thinking as summaries, so thoughts are lines of the work [D752]; no idle compaction (proposed).
    // The computer-use guards, one place for them and the shell's check [D922, D929]; MCP tools
    // too, for one that runs a device outside Brigadier; a worker's edits, for its worktree guard.
    // `claude`: the hook may allow a line of `brigadier` commands, which Codex's can't (archived-bench D68).
    let (skill, drive) = (super::hooks::SKILL, hook("drive claude"));
    // Its own commands are safe [D2026], so Auto's classifier never judges one: it refused a send.
    let allow: Vec<String> = agent_rules().map(|r| format!("Bash({r})")).collect();
    let mut settings = json!({"attribution": if crate::writer::omit_coauthors() { json!({"commit": "", "pr": ""}) } else { json!({}) }, "crossSessionInbound": "refuse", "showThinkingSummaries": true, "idleCompaction": false, "hooks": {
        "PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "cat"}]},
            {"matcher": format!("^(Bash|{}mcp__.*)$", if spec.dir.join("worker.json").exists() { "Edit|MultiEdit|Write|NotebookEdit|" } else { "" }), "hooks": [{"type": "command", "command": drive, "timeout": 600}]},
            {"matcher": "Skill", "hooks": [{"type": "command", "command": skill}]}]},
        "permissions": {"allow": allow}});
    super::veto::add(spec, &mut settings, &me);
    let step = super::hooks::step(&spec.dir, &hook("step claude"));
    settings["hooks"]["PostToolBatch"] = json!([{"hooks": [{"type": "command", "command": step}]}]);
    // After each compaction, its own safety net's too, the note's facts it may drop go back in [session-design-research D101].
    settings["hooks"]["SessionStart"] =
        json!([{"matcher": "compact", "hooks": [{"type": "command", "command": hook("recall")}]}]);
    // A folder chat reads the repos where they are, and its edit hook keeps it out of them [D494].
    let home = crate::folder::of(spec).map(|p| p.folder);
    if home.is_some() {
        let edit = hook("edit claude");
        // Every tool but the ones known to only read, so an editor it adds is kept out too; the hook
        // passes one that names no file.
        let guard = json!({"matcher": "^(?!(Read|Grep|Glob|LS|LSP|NotebookRead|Bash|WebFetch|WebSearch)$).*", "hooks": [{"type": "command", "command": edit}]});
        if let Some(hooks) = settings["hooks"]["PreToolUse"].as_array_mut() {
            hooks.push(guard);
        }
    }
    if let Some(globs) = super::trust::excludes(spec) {
        settings["claudeMdExcludes"] = globs;
    }
    // The user's own hooks come after all of Brigadier's [D61].
    super::hooks::add(spec, &mut settings, &me);
    let mut args = vec![
        "--append-system-prompt".into(),
        // Its own lines go before the lead's or worker's text, whose reply line stays last [D17].
        crate::agent::standing(
            spec,
            &(super::trust::rules(spec) + if crate::rebirth::todo() { load } else { "" }),
        ),
        "--settings".into(),
        settings.to_string(),
        "--disallowedTools".into(),
        "ListAgents,SendMessage,Workflow".into(),
    ];
    let dirs = home.into_iter().chain(crate::background::writable(spec));
    args.extend(dirs.flat_map(|d| ["--add-dir".into(), d]));
    args
}

/// What a session grant allowed, as launch-time rules for a child started anew [D193].
pub fn rules(grants: &[Value]) -> Vec<String> {
    (grants.iter())
        .flat_map(|g| (g["cli"]["rules"].as_array().into_iter().flatten()).flat_map(widen))
        .filter_map(|r| {
            let (tool, content) = (s(&r, &["toolName"]), s(&r, &["ruleContent"]));
            (!tool.is_empty() && !content.is_empty()).then(|| format!("{tool}({content})"))
        })
        .collect()
}

/// A rule for one `brigadier` agent command, as every agent command's, so one approval covers
/// them all and nothing else [D2026].
fn widen(rule: &Value) -> Vec<Value> {
    if rule["toolName"] != "Bash" || !crate::agent::call(s(rule, &["ruleContent"])) {
        return vec![rule.clone()];
    }
    agent_rules()
        .map(|c| json!({"toolName": "Bash", "ruleContent": c}))
        .collect()
}

/// Each agent command's rule; `mcp call` and `tools` follow the level [D3023], browser its card.
fn agent_rules() -> impl Iterator<Item = String> {
    (crate::agent::COMMANDS.iter()).map(|c| match *c {
        "mcp" => "brigadier mcp list:*".to_string(),
        c => format!("brigadier {c}:*"),
    })
}

/// A line of the control channel, or None for any other line.
pub fn parse(v: &Value) -> Option<Vec<Event>> {
    let id = || s(v, &["request_id"]).to_string();
    let r = &v["request"];
    Some(match s(v, &["type"]) {
        "control_request" if s(r, &["subtype"]) == "can_use_tool" => match s(r, &["tool_name"]) {
            "AskUserQuestion" => vec![question(&id(), r)],
            _ => vec![approval(&id(), r)],
        },
        // A request of a kind it adds: shown, and either choice tells it there's no answer, so its
        // turn never waits on one unseen.
        "control_request" => vec![Event::Approval(
            json!({"id": id(), "action": "other", "reason": "Brigadier can't answer this request. Either choice turns it down.",
            "input": s(r, &["subtype"]), "cli": {"unknown": true}}),
        )],
        "control_cancel_request" => vec![Event::Resolved(id())],
        "control_response" => {
            let r = &v["response"];
            let error = (s(r, &["subtype"]) == "error").then(|| s(r, &["error"]).to_string());
            let level = s(r, &["response", "mode"]);
            vec![Event::Reply {
                id: s(r, &["request_id"]).into(),
                error,
                level: level_of(level).map(String::from),
            }]
        }
        _ => return None,
    })
}

/// The level a `system` line says the CLI runs at, if it says one.
pub fn level(v: &Value) -> Option<Event> {
    level_of(s(v, &["permissionMode"])).map(|l| Event::Level(l.into()))
}

/// A round of questions as D177's PendingQuestion; the questions as asked ride along, since the
/// answer must carry them back.
fn question(id: &str, r: &Value) -> Event {
    let asked = r["input"]["questions"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let items: Vec<Value> = (asked.iter())
        .map(|q| {
            let options: Vec<Value> = (q["options"].as_array().into_iter().flatten())
                .map(|o| json!({"label": o["label"], "description": o["description"]}))
                .collect();
            json!({"text": q["question"], "options": options, "recommended": null,
                   "multiSelect": q["multiSelect"] == true})
        })
        .collect();
    Event::Question(json!({"id": id, "title": null, "items": items, "cli": {"questions": asked}}))
}

/// A permission prompt as D177's PendingApproval. Its grant is the rule Claude suggests, else the
/// narrowest that allows this request again, kept for this session only [D167]; the rule rides
/// along for the answer.
fn approval(id: &str, r: &Value) -> Event {
    let (tool, input) = (s(r, &["tool_name"]), &r["input"]);
    let field = |k: &str| s(input, &[k]).to_string();
    let reason = match s(r, &["decision_reason"]) {
        "" if tool == "Bash" => field("description"),
        why => why.to_string(),
    };
    let suggested: Vec<Value> = (r["permission_suggestions"].as_array().into_iter().flatten())
        .filter(|u| u["type"] == "addRules")
        .flat_map(|u| u["rules"].as_array().cloned().unwrap_or_default())
        .filter(|rule| rule["toolName"] == tool && !s(rule, &["ruleContent"]).is_empty())
        .collect();
    let content = (suggested.first()).map(|rule| s(rule, &["ruleContent"]).to_string());
    // The ask names its step, for the thread to find it: allowed, the step reads after its ask.
    let mut a = json!({"id": id, "action": "other", "reason": (!reason.is_empty()).then_some(reason), "tool": r["tool_use_id"]});
    // Its own check asks each time, whatever is allowed: no yes covers the next one.
    let mut grant = |scope: &str, pattern: &str, rules: Vec<Value>| {
        if r["suppress_always_allow_rule"] != true {
            a["grant"] = json!({"scope": scope, "pattern": pattern});
            a["cli"] = json!({"rules": rules});
        }
    };
    match tool {
        "Bash" => {
            let (command, agent) = (field("command"), crate::agent::call(&field("command")));
            // Claude matches no rule to a nested command or a variable: Brigadier answers repeats [D389].
            let rules = match agent {
                true => vec![json!({"toolName": tool, "ruleContent": command})],
                false if command.contains(['$', '`']) => vec![],
                false => match crate::agent::mcp_prefix(&command) {
                    Some(p) => vec![json!({"toolName": tool, "ruleContent": format!("{p}:*")})],
                    // Nor `brigadier mcp *` for one part of a longer command.
                    None => (suggested.into_iter())
                        .filter(|r| {
                            let first = s(r, &["ruleContent"]).split([' ', ':']).next();
                            !first.is_some_and(|w| w.rsplit('/').next() == Some("brigadier"))
                        })
                        .collect(),
                },
            };
            // The card names every rule a yes for the session adds, not only the first.
            let each = rules
                .iter()
                .map(|r| s(r, &["ruleContent"]).trim_end_matches(" *"));
            let each: Vec<&str> = each.map(|p| p.trim_end_matches(":*")).collect();
            let named = (!each.is_empty()).then(|| each.join(" or "));
            let pattern = (agent.then(|| "brigadier".into()))
                .or(named)
                .unwrap_or(command.clone());
            if !command.is_empty() {
                grant("command", &pattern, rules);
            }
            a["action"] = "command".into();
            a["command"] = field("command").into();
            a["whole"] = a["command"].clone();
            a["safety"] = (r["decision_reason_type"] == "safetyCheck").into();
            let why = s(r, &["decision_reason"]).to_lowercase();
            a["removal"] = why.contains("dangerous r").into(); // A "removal" or an "rm".
            if let Some(p) = r["blocked_path"].as_str() {
                a["paths"] = json!([p]);
            }
        }
        "Edit" | "MultiEdit" | "Write" | "NotebookEdit" => {
            let path = [field("file_path"), field("notebook_path")].concat();
            // Edits inside the file's folder, by Claude's absolute-path rule (`//path/**`).
            let dir = Path::new(&path).parent().map(|d| d.display().to_string());
            if let Some(dir) = dir.filter(|d| d.starts_with('/')) {
                let rule = json!({"toolName": "Edit", "ruleContent": format!("/{dir}/**")});
                grant("edits", &dir, vec![rule]);
            }
            a["action"] = "edit".into();
            a["paths"] = json!([path]);
        }
        "WebFetch" => {
            let url = field("url");
            let host = content.as_deref().and_then(|c| c.strip_prefix("domain:"));
            if let Some(host) = host.or(Some(self::host(&url))).filter(|h| !h.is_empty()) {
                let rule = json!({"toolName": tool, "ruleContent": format!("domain:{host}")});
                grant("network", host, vec![rule]);
            }
            a["action"] = "network".into();
            a["host"] = self::host(&url).into();
        }
        // Its plan mode's end: build the plan, or reply to change it; nothing to grant [D177, §6].
        "ExitPlanMode" => {
            a["action"] = "plan".into();
            a["body"] = field("plan").into();
        }
        _ => {
            let pattern = content.as_deref().filter(|c| !c.is_empty());
            let pattern = pattern.map_or(tool.to_string(), |c| format!("{tool}({c})"));
            let rule = (suggested.first().cloned()).unwrap_or(json!({"toolName": tool}));
            grant("tool", &pattern, vec![rule]);
            a["input"] = format!("{tool} {input}").into();
        }
    }
    Event::Approval(a)
}

fn host(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    rest.split(['/', ':', '?', '#']).next().unwrap_or("")
}

/// What a skipped question tells the agent; the model reads only the answer's text.
const SKIPPED: &str = "The user skipped this question. Use your own judgment.";

/// A control message as the line Claude reads [D159, D192, D193].
pub fn control(spec: &Spec, msg: &Value) -> Result<Delivery, String> {
    let line = match msg["kind"].as_str() {
        // `now` stops the running tool, but only said as the human's [D34; research/delivery §1b].
        Some("steer") => {
            let mut line =
                super::turn::user_line(s(msg, &["text"]), &spec.images, spec.cid.as_deref());
            let priority = msg["priority"].as_str().unwrap_or("next");
            line["priority"] = priority.into();
            if priority == "now" {
                line["origin"] = json!({"kind": "human"});
            }
            return Ok(Delivery::Stdin(format!("{line}\n")));
        }
        Some("interrupt") => {
            // Messages Claude still holds would run after a stop: they go with it.
            let (line, _) = request(json!({"subtype": "interrupt", "cancel_queued": true}));
            return Ok(Delivery::Stdin(line));
        }
        // Stopped through its own channel, it knows the user did it and doesn't wake to restart it [D117].
        Some("stop_task") if msg["task"].is_string() => {
            let (line, _) = request(json!({"subtype": "stop_task", "task_id": msg["task"]}));
            return Ok(Delivery::Stdin(line));
        }
        Some("answer") => {
            let r = &msg["request"];
            if r["cli"]["unknown"] == true {
                let error = "Brigadier doesn't handle this request.";
                let line = json!({"type": "control_response", "response": {"subtype": "error", "request_id": r["id"], "error": error}});
                return Ok(Delivery::Stdin(format!("{line}\n")));
            }
            let response = if r["items"].is_array() {
                answers(r, msg)
            } else {
                decision(r, msg)?
            };
            json!({"type": "control_response", "response": {"subtype": "success", "request_id": r["id"], "response": response}})
        }
        _ => return Err("unknown control message".into()),
    };
    Ok(Delivery::Stdin(format!("{line}\n")))
}

/// A question's answers by question text, or the user's own message as a reply to the round.
fn answers(r: &Value, msg: &Value) -> Value {
    let asked = &r["cli"]["questions"];
    if let Some(reply) = msg["reply"].as_str() {
        return json!({"behavior": "allow", "updatedInput": {"questions": asked, "answers": {}, "response": reply}});
    }
    let given = msg["answers"].as_array().cloned().unwrap_or_default();
    let by_text: serde_json::Map<String, Value> = (asked.as_array().into_iter().flatten())
        .zip(given.iter().map(Some).chain(std::iter::repeat(None)))
        .map(|(q, a)| {
            let a = a.and_then(Value::as_str).unwrap_or(SKIPPED);
            (s(q, &["question"]).to_string(), a.into())
        })
        .collect();
    json!({"behavior": "allow", "updatedInput": {"questions": asked, "answers": by_text}})
}

/// An approval's decision. A session grant is held in the agent's memory only, never saved.
fn decision(r: &Value, msg: &Value) -> Result<Value, String> {
    // A reply to a plan keeps Claude planning: its deny with what to change [D177]. A reviewer's
    // findings come framed already.
    if let Some(reply) = msg["reply"].as_str().filter(|_| r["action"] == "plan") {
        let message = match msg["by"] == "review" {
            true => reply.to_string(),
            false => super::super::denied(&json!({"by": msg["by"], "reason": reply})),
        };
        return Ok(json!({"behavior": "deny", "message": message}));
    }
    Ok(match s(msg, &["decision"]) {
        "allow" => json!({"behavior": "allow"}),
        "allowSession" if r["grant"].is_object() => {
            let rules: Vec<Value> = (r["cli"]["rules"].as_array().into_iter().flatten())
                .flat_map(widen)
                .collect();
            let add = json!({"type": "addRules", "rules": rules, "behavior": "allow", "destination": "session"});
            // No rule: an exact command Brigadier remembers, and answers its repeats itself [D389].
            json!({"behavior": "allow", "updatedPermissions": if rules.is_empty() { vec![] } else { vec![add] }})
        }
        "deny" => json!({"behavior": "deny", "message": super::super::denied(msg)}),
        other => return Err(format!("no such decision here: {other:?}")),
    })
}
