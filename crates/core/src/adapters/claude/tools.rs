//! Claude's tool calls as steps: a `tool_use` block as it starts, its `tool_result` as it ends.

use super::super::{Done, Event, SHELL_TOOLS, Tool, change, counts, shell_step};
use brigadier_frames::{commands::unwrap_shell, system::s};
use serde_json::{Value, json};

/// Tokens a request read: what's in the window as it was sent.
fn read(u: &Value) -> u64 {
    let keys = [
        "input_tokens",
        "cache_read_input_tokens",
        "cache_creation_input_tokens",
    ];
    keys.iter().map(|k| u[k].as_u64().unwrap_or(0)).sum()
}

/// A model's id without its window's mark, `[1m]`, which a request's own model leaves out.
pub fn bare(id: &str) -> &str {
    id.split('[').next().unwrap_or(id)
}

/// Its window and to-do list [D88, D104]: a main reply's usage as what's in the window; at the
/// turn's end its last request's, and the window of `ran`, that request's model (else of the one
/// that read the most, as the counts add up over the session); TodoWrite's list.
pub fn records(v: &Value, ran: &str) -> Vec<Event> {
    match v["type"].as_str() {
        Some("assistant") if v["parent_tool_use_id"].is_null() => {
            let usage = &v["message"]["usage"];
            let blocks = v["message"]["content"].as_array().into_iter().flatten();
            let todos = blocks.filter(|b| b["type"] == "tool_use" && b["name"] == "TodoWrite");
            let plans = todos.map(|b| {
                let todos = b["input"]["todos"].as_array().into_iter().flatten();
                Event::Plan(
                    todos
                        .map(|t| json!({"text": t["content"], "status": t["status"]}))
                        .collect(),
                )
            });
            (usage
                .is_object()
                .then(|| Event::Context(read(usage), None, true))
                .into_iter())
            .chain(plans)
            .collect()
        }
        Some("result") => {
            let models = v["modelUsage"].as_object().into_iter().flatten();
            let main = models.max_by_key(|(id, m)| {
                let keys = [
                    "inputTokens",
                    "cacheReadInputTokens",
                    "cacheCreationInputTokens",
                ];
                let read: u64 = keys.iter().map(|k| m[k].as_u64().unwrap_or(0)).sum();
                (bare(id) == bare(ran), read)
            });
            let window = main.and_then(|(_, m)| m["contextWindow"].as_u64());
            let last = v["usage"]["iterations"].as_array().and_then(|i| i.last());
            last.map(|u| Event::Context(read(u), window, false))
                .into_iter()
                .collect()
        }
        _ => vec![],
    }
}

/// A thinking block written faster than this had no thinking in it: its words come at once, in a few ms, where the
/// shortest thought takes half a second.
const AT_ONCE_MS: u64 = 100;
/// Words held till their block is whole, or known for a thought: those for the user are a sentence or two.
const HELD: usize = 800;

/// Whether the thinking block being written is really words for the user: what it says before a call, if longer than a
/// sentence or two, comes as a thinking block of its own, after its reasoning's if it had any
/// (platform.claude.com/docs/en/build-with-claude/thinking/progress-updates).
fn told(state: &Value) -> bool {
    state["thoughts"].as_u64().unwrap_or(0) > 1
}

/// A whole thinking block of the main reply.
pub fn thought(v: &Value, text: &str, state: &Value) -> Event {
    let at_once = v["thinking_duration_ms"].as_u64();
    match told(state) || at_once.is_some_and(|ms| ms < AT_ONCE_MS) {
        true => Event::Text(text.trim_end().into()),
        false => Event::Reasoning(text.into()),
    }
}

/// A piece of a lone block, once it's known for a thought: by the count of tokens it took, or its length.
fn thinking(v: &Value, piece: String, state: &mut Value) -> Option<Event> {
    let Some(Value::String(words)) = state.get_mut("held") else {
        return Some(Event::ReasoningDelta(piece));
    };
    words.push_str(&piece);
    let counted = v["event"]["delta"]["estimated_tokens"].as_u64() > Some(0);
    if counted || words.len() > HELD {
        let out = std::mem::take(words);
        state["held"] = Value::Null;
        Some(Event::ReasoningDelta(out))
    } else {
        None
    }
}

/// What a call's input names it by, as `tool_start` reads them.
const NAMES: [&str; 9] = [
    "file_path",
    "notebook_path",
    "pattern",
    "path",
    "url",
    "query",
    "description",
    "skill",
    "args",
];

/// The reply, its thinking and its calls as they're written; each whole follows in its message [D147, D6].
/// A call shows as it starts, its target once written: a long Write names its file at once.
pub fn streamed(v: &Value, state: &mut Value) -> Vec<Event> {
    let e = &v["event"];
    if matches!(s(e, &["type"]), "message_start" | "content_block_start") {
        if !state.is_object() {
            *state = json!({});
        }
        let thinks = matches!(
            s(e, &["content_block", "type"]),
            "thinking" | "redacted_thinking"
        );
        let n = state["thoughts"].as_u64().unwrap_or(0);
        state["thoughts"] = (if thinks { n + 1 } else { 0 }).into();
        state["held"] = Value::String(String::new());
    }
    let index = e["index"].as_u64().unwrap_or(0).to_string();
    let events = call(e, &index, state);
    let told = told(state);
    events
        .into_iter()
        .filter_map(|event| match event {
            Event::ReasoningDelta(t) if told => Some(Event::TextDelta(t)),
            Event::ReasoningDelta(t) => thinking(v, t, state),
            // Words, not a thought: no Thinking line.
            _ if told => None,
            event => Some(event),
        })
        .collect()
}

fn calls_mut(state: &mut Value) -> &mut serde_json::Map<String, Value> {
    if !state.is_object() {
        *state = json!({});
    }
    if !state["calls"].is_object() {
        state["calls"] = json!({});
    }
    state["calls"].as_object_mut().unwrap()
}

fn call(e: &Value, index: &str, state: &mut Value) -> Vec<Event> {
    let block = &e["content_block"];
    match (s(e, &["type"]), s(e, &["delta", "type"])) {
        (_, "text_delta") => vec![Event::TextDelta(s(e, &["delta", "text"]).into())],
        (_, "thinking_delta") => vec![Event::ReasoningDelta(s(e, &["delta", "thinking"]).into())],
        // Any block's start ends what a cut turn left at its index.
        ("content_block_start", _) => {
            if let Some(calls) = state.get_mut("calls").and_then(Value::as_object_mut) {
                calls.remove(index);
            }
            // Its thinking may come whole at the block's end, minutes later, with nothing between.
            if matches!(
                block["type"].as_str(),
                Some("thinking" | "redacted_thinking")
            ) {
                return vec![Event::Thinking];
            }
            if block["type"] != "tool_use" || !early(s(block, &["name"])) {
                return vec![];
            }
            calls_mut(state).insert(index.into(), json!({"block": block, "json": ""}));
            tool_start(block, None)
        }
        (_, "input_json_delta") => {
            let Some(calls) = state.get_mut("calls").and_then(Value::as_object_mut) else {
                return vec![];
            };
            let Some(entry) = calls.get_mut(index) else {
                return vec![];
            };
            let Some(Value::String(json)) = entry.get_mut("json") else {
                return vec![];
            };
            json.push_str(s(e, &["delta", "partial_json"]));
            let len = json.len();
            let input: serde_json::Map<String, Value> = (NAMES.into_iter())
                .filter_map(|k| Some((k.to_string(), written(json, k)?.into())))
                .collect();
            let block = &mut entry["block"];
            let more = input.len() > block["input"].as_object().map_or(0, |o| o.len());
            let call = more.then(|| {
                block["input"] = input.into();
                tool_start(block, None)
            });
            // What names a call comes first; past that, no use reading its content.
            if len > 8192 {
                calls.remove(index);
            }
            call.unwrap_or_default()
        }
        ("content_block_stop", _) => {
            if let Some(calls) = state.get_mut("calls").and_then(Value::as_object_mut) {
                calls.remove(index);
            }
            vec![]
        }
        // A new message: what a cut one left of its calls is gone with it.
        ("message_start", _) => {
            if let Some(obj) = state.as_object_mut() {
                obj.remove("calls");
            }
            vec![]
        }
        _ => vec![],
    }
}

/// Shown before its input is whole: not a command, whose kind needs all of it, nor an MCP call,
/// which shows its whole input and may be a card made once (`show_draft`).
fn early(name: &str) -> bool {
    !SHELL_TOOLS.contains(&name) && !name.starts_with("mcp__")
}

/// A key's string value once it's whole in JSON still being written.
fn written(json: &str, key: &str) -> Option<String> {
    let rest = json.split_once(&format!("\"{key}\""))?.1.trim_start();
    let rest = rest.strip_prefix(':')?.trim_start();
    let mut escaped = false;
    let end = rest.strip_prefix('"')?.char_indices().find(|&(_, c)| {
        let end = c == '"' && !escaped;
        escaped = c == '\\' && !escaped;
        end
    })?;
    serde_json::from_str(&rest[..end.0 + 2]).ok()
}

/// A `tool_use` block as a step, by Claude Code's tool names [D48, D65].
pub fn tool_start(b: &Value, parent: Option<String>) -> Vec<Event> {
    let (id, name, input) = (s(b, &["id"]), s(b, &["name"]), &b["input"]);
    // Asked on the control channel, where it is answered.
    if name == "AskUserQuestion" {
        return vec![];
    }
    let field = |k: &str| s(input, &[k]).to_string();
    let (step, what) = match name {
        "Read" => ("read", field("file_path")),
        "Edit" | "MultiEdit" | "Write" => ("edit", field("file_path")),
        "NotebookEdit" => ("edit", field("notebook_path")),
        "Grep" | "Glob" => ("search", field("pattern")),
        "LS" => ("list", field("path")),
        "WebFetch" => ("web", field("url")),
        "WebSearch" => ("web", field("query")),
        _ if SHELL_TOOLS.contains(&name) => shell_step(&field("command")),
        "Agent" | "Task" => ("agent", field("description")),
        // By its name, the first its script gives.
        "Workflow" => {
            let mut quoted = s(input, &["script"]).split(['\'', '"', '`']);
            let named = Some(s(input, &["name"])).filter(|n| !n.is_empty());
            let name = named.or(quoted.nth(1)).unwrap_or(name);
            ("agent", name.into())
        }
        "SendMessage" | "ListAgents" => ("other", field("to")),
        // Named by the skill, its argument what it acts on [D211].
        "Skill" => ("skill", field("args")),
        "ToolSearch" | "ExitPlanMode" | "TaskOutput" | "BashOutput" | "TodoWrite"
        | "SubagentHandback" => ("", String::new()),
        _ => ("other", input.to_string()),
    };
    // Every edit names its file from the start, so a running or failed one still shows. Whether a
    // write created its file only its result says; until then it reads as modified.
    let command = (SHELL_TOOLS.contains(&name)).then(|| unwrap_shell(&field("command")));
    let command = command.unwrap_or_default();
    let changes = match step {
        "edit" if command.is_empty() => vec![change(&what, "modified", None, None, None)],
        _ => vec![],
    };
    // An MCP tool by its server and own name: `mcp__atlassian__getJiraIssue`, a claude.ai connector's `mcp__claude_ai_Gmail__…`.
    let mcp = name.strip_prefix("mcp__").and_then(|n| n.split_once("__"));
    vec![Event::ToolStart(Tool {
        id: id.into(),
        name: match step {
            "skill" => s(input, &["skill"]),
            _ => mcp.map_or(name, |(_, tool)| tool),
        }
        .into(),
        step,
        input: what,
        parent,
        changes,
        at: None,
        server: mcp.map(|(server, _)| server.trim_start_matches("claude_ai_").into()),
        description: field("description"),
        command,
    })]
}

/// A subagent's or a background command's `task_notification` as its call's end [D78].
pub(super) fn notified(v: &Value) -> Done {
    // Its report, where it handed one back; a stopped one's summary is only its title.
    let report = match s(v, &["handback_report", "text"]) {
        "" if v["status"] != "stopped" => s(v, &["summary"]),
        report => report,
    };
    // A background command's code, only in its words: "… failed with exit code 3" [#923].
    let exit = (s(v, &["summary"]).strip_prefix("Background command "))
        .and_then(|w| w.rsplit_once("exit code "))
        .and_then(|(_, n)| {
            n.trim_end_matches(|c: char| !c.is_ascii_digit())
                .parse()
                .ok()
        });
    Done {
        id: s(v, &["tool_use_id"]).into(),
        output: report.into(),
        ok: s(v, &["status"]) == "completed",
        exit,
        child: v["task_id"].as_str().map(String::from),
        ..Default::default()
    }
}

/// A `tool_result` block, with the structured result the CLI puts beside it.
pub fn tool_end(b: &Value, result: &Value, parent: Option<String>) -> Vec<Event> {
    let id = s(b, &["tool_use_id"]);
    let text = |content: &Value| match content {
        Value::String(t) => t.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|p| p["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    };
    if result["questions"].is_array() {
        return vec![];
    }
    if let Some(answers) = result["answers"].as_object() {
        let asked = result["questions"].as_array().cloned().unwrap_or_default();
        return asked
            .iter()
            .enumerate()
            .map(|(k, q)| {
                let answer = answers.get(s(q, &["question"])).map(|a| match a {
                    Value::String(t) => t.clone(),
                    other => other.to_string(),
                });
                Event::Answer(format!("{id}:{k}"), answer)
            })
            .collect();
    }
    let path = s(result, &["filePath"]);
    let changes = if result["type"] == "create" {
        let content = s(result, &["content"]);
        let lines: Vec<String> = content.lines().map(|l| format!("+{l}")).collect();
        let diff = format!("@@ -0,0 +1,{} @@\n{}", lines.len(), lines.join("\n"));
        vec![change(
            path,
            "added",
            Some(diff),
            Some(lines.len() as u64),
            Some(0),
        )]
    } else if result["structuredPatch"]
        .as_array()
        .is_some_and(|h| h.is_empty())
    {
        // A whole-file write can come without hunks: its diff and counts stay unreported.
        vec![change(path, "modified", None, None, None)]
    } else if let Some(hunks) = result["structuredPatch"].as_array() {
        let diff = hunks
            .iter()
            .map(|h| {
                let lines = h["lines"].as_array().into_iter().flatten();
                let body: Vec<&str> = lines.filter_map(Value::as_str).collect();
                format!(
                    "@@ -{},{} +{},{} @@\n{}",
                    h["oldStart"],
                    h["oldLines"],
                    h["newStart"],
                    h["newLines"],
                    body.join("\n")
                )
            })
            .collect::<Vec<_>>()
            .join("\n");
        let (added, removed) = counts(&diff);
        vec![change(
            path,
            "modified",
            Some(diff),
            Some(added),
            Some(removed),
        )]
    } else {
        vec![]
    };
    // A subagent's result carries its answer and id beside the wrapped text. One launched in the
    // background only says so here: its end comes as a task notification.
    let child = result["agentId"].as_str().map(String::from);
    if result["status"] == "async_launched" {
        return vec![];
    }
    let output = match child {
        // Its report handed back as a call of its own is beside it, not in its text.
        Some(_) if result["handbackReport"]["text"].is_string() => {
            s(result, &["handbackReport", "text"]).into()
        }
        // A skill run forked as a subagent hands back its answer as `result` [D211].
        Some(_) if result["result"].is_string() => s(result, &["result"]).into(),
        Some(_) => {
            let answer = text(&result["content"]);
            let tag = "</tools-used-before-summary>";
            match answer.split_once(tag) {
                Some((_, rest)) if answer.starts_with("<tools-used-before-summary>") => {
                    rest.trim_start().to_string()
                }
                _ => answer,
            }
        }
        // The CLI's own words are no output: that a command printed nothing, or its `cd` was undone (`stderr` ends so too).
        None => {
            let out = text(&b["content"]);
            let (head, last) = out.rsplit_once('\n').unwrap_or(("", &out));
            let noted = s(result, &["stderr"]).trim_end().ends_with(last);
            let empty = SHELL_TOOLS.map(|t| format!("({t} completed with no output)"));
            match noted && last.starts_with("Shell cwd was reset to ") {
                true => head.into(),
                false if empty.contains(&out) => String::new(),
                false => out,
            }
        }
    };
    // A command sent to the background or interrupted hasn't ended here. One that ended and
    // failed names its code on its first line, as the old app read it [D74]. One that passed
    // names none: its shell result (`stdout`) without a code read otherwise (grep's 1 as "no
    // matches") exited 0.
    let failed = b["is_error"].as_bool() == Some(true);
    let cut = result["interrupted"] == true || result["backgroundTaskId"].is_string();
    let passed = !failed
        && !cut
        && result["stdout"].is_string()
        && result["returnCodeInterpretation"].is_null();
    let exit = (failed && !cut)
        .then(|| {
            output
                .lines()
                .next()?
                .strip_prefix("Exit code ")?
                .trim()
                .parse()
                .ok()
        })
        .flatten()
        .or(passed.then_some(0));
    vec![Event::ToolEnd(Done {
        id: id.into(),
        output,
        ok: !failed,
        exit,
        cut,
        changes,
        child: child.or_else(|| result["backgroundTaskId"].as_str().map(String::from)),
        parent,
        ..Default::default()
    })]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exit(b: Value, result: Value) -> Option<i64> {
        match tool_end(&b, &result, None).pop() {
            Some(Event::ToolEnd(d)) => d.exit,
            _ => panic!("no end"),
        }
    }

    #[test]
    fn a_passing_shell_command_exits_0_and_an_unread_or_cut_one_stays_unreported() {
        let ok = json!({"tool_use_id": "t", "content": "fine"});
        let shell = json!({"stdout": "fine", "stderr": "", "interrupted": false});
        assert_eq!(exit(ok.clone(), shell), Some(0));
        let grep = json!({"stdout": "", "interrupted": false, "returnCodeInterpretation": "No matches found"});
        assert_eq!(exit(ok.clone(), grep), None);
        let cut = json!({"stdout": "", "interrupted": true});
        assert_eq!(exit(ok, cut), None);
        let failed = json!({"tool_use_id": "t", "is_error": true, "content": "Exit code 1\nboom"});
        assert_eq!(exit(failed, json!("Error: Exit code 1")), Some(1));
    }
}
