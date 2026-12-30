//! Parses JSON lines emitted by `brigadier helper antigravity` into Brigadier's neutral `Event`s.

use super::super::{Done, Event, Tool, change, classify, shell_step};
use super::hooks::{COMMAND, FOLDER};
use super::servers::server_tool;
use brigadier_frames::commands::{asked_line, unwrap_shell};
use brigadier_frames::system::s;
use serde_json::{Value, json};

pub fn parse(line: &str) -> Vec<Event> {
    let Ok(v) = serde_json::from_str::<Value>(line) else {
        return vec![Event::Unknown(line.into())];
    };
    let d = &v["data"];
    match s(&v, &["type"]) {
        "brigadier.reply" => vec![Event::Reply {
            id: s(d, &["id"]).into(),
            error: d["error"].as_str().map(String::from),
            level: d["level"].as_str().map(String::from),
        }],
        "brigadier.session" => {
            let mut out = vec![];
            if let Some(id) = d["id"].as_str().filter(|i| !i.is_empty()) {
                out.push(Event::Resume(id.into()));
            }
            if let Some(m) = d["model"].as_str().filter(|m| !m.is_empty()) {
                out.push(Event::Model(m.into()));
            }
            if let Some(l) = d["level"].as_str().filter(|l| !l.is_empty()) {
                out.push(Event::Level(l.into()));
            }
            out
        }
        "brigadier.turn_start" => vec![Event::TurnStart],
        "brigadier.turn_end" => turn_end(d),
        "brigadier.text_delta" => vec![Event::TextDelta(s(d, &["text"]).into())],
        "brigadier.text" => {
            let t = s(d, &["text"]);
            if t.is_empty() {
                vec![]
            } else {
                vec![Event::Text(t.into())]
            }
        }
        "brigadier.reasoning_delta" => vec![Event::ReasoningDelta(s(d, &["text"]).into())],
        "brigadier.reasoning" => {
            let t = s(d, &["text"]);
            if t.is_empty() {
                vec![]
            } else {
                vec![Event::Reasoning(t.into())]
            }
        }
        "brigadier.tool_start" => tool_start(d),
        "brigadier.tool_delta" => vec![Event::OutputDelta(
            s(d, &["id"]).into(),
            s(d, &["delta"]).into(),
        )],
        "brigadier.tool_end" => vec![Event::ToolEnd(done(d))],
        "brigadier.context" => vec![Event::Context(
            d["used"].as_u64().unwrap_or(0),
            d["size"].as_u64(),
            false,
        )],
        "brigadier.plan" => plan(d),
        "brigadier.commands" => vec![Event::Commands(commands(d))],
        "brigadier.compaction" => match d["state"].as_str() {
            Some("running") => vec![Event::Compaction("running")],
            Some("done") => vec![Event::Compaction("done")],
            Some("failed") => vec![Event::Compaction("failed")],
            _ => vec![],
        },
        "brigadier.approval" => vec![approval(d)],
        "brigadier.question" => vec![question(d)],
        "brigadier.resolved" => vec![Event::Resolved(s(d, &["id"]).into())],
        "brigadier.pending" => {
            let ids = d.as_array().into_iter().flatten().filter_map(Value::as_str);
            vec![Event::Awaiting(ids.map(String::from).collect(), vec![])]
        }
        "brigadier.denied" => vec![Event::Denied],
        "brigadier.unresumable" => vec![Event::Unresumable(s(d, &["message"]).into())],
        "brigadier.sign_in" => vec![Event::SignIn(s(d, &["message"]).into())],
        "brigadier.retrying" => vec![Event::Retrying {
            attempt: None,
            max: None,
            at: None,
            limited: false,
        }],
        _ => vec![Event::Unknown(line.into())],
    }
}

fn turn_end(d: &Value) -> Vec<Event> {
    let mut out = vec![];
    if d["usage"].is_object() {
        out.push(Event::Usage(usage_snake(&d["usage"])));
    }
    let ok = d["ok"] == true;
    let error = s(d, &["error"]);
    if !ok && !error.is_empty() {
        out.push(match s(d, &["kind"]) {
            "limited" => Event::Limited(error.into(), d["resets"].as_u64()),
            "unresumable" => Event::Unresumable(error.into()),
            _ => classify_error(error, d["code"].as_i64()),
        });
    }
    out.push(Event::TurnEnd(ok));
    out
}

fn usage_snake(u: &Value) -> Value {
    json!({
        "input_tokens": u["inputTokens"].as_u64().unwrap_or(0),
        "output_tokens": u["outputTokens"].as_u64().unwrap_or(0),
        "cache_read_input_tokens": u["cachedReadTokens"].as_u64().unwrap_or(0),
        "cache_creation_input_tokens": u["cachedWriteTokens"].as_u64().unwrap_or(0),
        "thinking_tokens": u["thoughtTokens"].as_u64().unwrap_or(0),
    })
}

fn classify_error(msg: &str, code: Option<i64>) -> Event {
    if code.is_some_and(|c| super::models::auth_needed(c, msg))
        || super::models::auth_needed(0, msg)
    {
        return Event::SignIn(msg.into());
    }
    let lower = msg.to_ascii_lowercase();
    if lower.contains("quota_exhausted")
        || lower.contains("quota exceeded")
        || lower.contains("resource_exhausted")
        || lower.contains("rate limit")
        || lower.contains("429")
    {
        return Event::Limited(msg.into(), None);
    }
    if lower.contains("subscription_required") || lower.contains("out of credits") {
        return Event::OutOfCredits;
    }
    classify(msg).unwrap_or_else(|| Event::Failed("", msg.into()))
}

fn tool_start(d: &Value) -> Vec<Event> {
    let t = tool(d);
    let mut out = vec![];
    if is_schedule(d) && !t.id.is_empty() {
        let label = schedule_label(&d["rawInput"], s(d, &["title"]));
        out.push(Event::Background(t.id.clone(), label));
    }
    out.push(Event::ToolStart(t));
    out
}

fn is_schedule(d: &Value) -> bool {
    s(d, &["name"]) == "schedule" || matches!(s(d, &["title"]), "Run schedule" | "Running schedule")
}

fn schedule_label(raw: &Value, title: &str) -> String {
    if let Some(p) =
        first_str(raw, &["Prompt", "prompt"]).and_then(|s| s.lines().find(|l| !l.trim().is_empty()))
    {
        return p.trim().into();
    }
    if let Some(c) = first_str(raw, &["CronExpression", "cron"]) {
        return format!("Schedule {c}");
    }
    if let Some(secs) = raw["DurationSeconds"].as_u64() {
        return format!("Timer ({secs}s)");
    }
    if !title.is_empty() {
        title.into()
    } else {
        "Scheduled watch".into()
    }
}

fn tool(d: &Value) -> Tool {
    let name = s(d, &["name"]);
    let kind = s(d, &["kind"]);
    let raw = &d["rawInput"];
    let title = s(d, &["title"]);
    let cmd_str = first_str(raw, &COMMAND).unwrap_or("");
    // A path agy gives only in its locations.
    let located = d["locations"][0]["path"].as_str();
    let command = if !cmd_str.is_empty() {
        unwrap_shell(cmd_str)
    } else {
        String::new()
    };
    let description = raw["toolSummary"]
        .as_str()
        .or_else(|| raw["Description"].as_str())
        .unwrap_or("")
        .to_string();
    let (step, input) = match (name, kind) {
        ("run_command", _) | (_, "execute") if !cmd_str.is_empty() => {
            let (step, what) = shell_step(cmd_str);
            (step, what)
        }
        ("read_file" | "view_file" | "view_file_outline" | "view_code_item", _) | (_, "read") => (
            "read",
            first_str(raw, &["Path", "AbsolutePath", "path", "file_path"])
                .or(located)
                .unwrap_or(title)
                .into(),
        ),
        (
            "edit_file"
            | "write_file"
            | "write_to_file"
            | "replace_file_content"
            | "multi_replace_file_content",
            _,
        )
        | (_, "edit") => (
            "edit",
            first_str(raw, &["Path", "TargetFile", "path", "file_path"])
                .or(located)
                .unwrap_or(title)
                .into(),
        ),
        ("grep_search" | "find_by_name" | "list_dir" | "glob", _) | (_, "search") => (
            "search",
            first_str(raw, &["Query", "Pattern", "SearchPath", "query", "pattern"])
                .unwrap_or(title)
                .into(),
        ),
        ("search_web" | "read_url_content" | "web_fetch", _) | (_, "fetch") => (
            "web",
            first_str(raw, &["query", "Query", "Url", "url"])
                .unwrap_or(title)
                .into(),
        ),
        // A subagent it starts, by its role or prompt; its end comes with the turn's (`settle.rs`).
        ("invoke_subagent" | "swarm", _) => (
            "agent",
            first_str(raw, &["Role", "Prompt", "role", "name"])
                .unwrap_or(title)
                .into(),
        ),
        // Its talk with subagents already started: tools of its own.
        ("send_message" | "manage_subagents", _) => (
            "other",
            first_str(raw, &["Role", "Prompt", "role", "name"])
                .unwrap_or(title)
                .into(),
        ),
        ("schedule", _) => ("other", schedule_label(raw, title)),
        ("update_steps", _) => ("", String::new()),
        _ => (
            "other",
            if !title.is_empty() {
                title.into()
            } else if !raw.is_null() {
                raw.to_string()
            } else {
                String::new()
            },
        ),
    };
    let server = d["server"].as_str().map(String::from);
    Tool {
        id: s(d, &["id"]).into(),
        name: if name.is_empty() {
            kind.into()
        } else {
            name.into()
        },
        step,
        input,
        description,
        command,
        server,
        ..Default::default()
    }
}

fn done(d: &Value) -> Done {
    let status = s(d, &["status"]);
    let raw = &d["rawOutput"];
    let exit = raw["exit_code"]
        .as_i64()
        .or_else(|| raw["exitCode"].as_i64());
    let output = first_str(
        raw,
        &["output", "stdout", "combinedOutput", "combined_output"],
    )
    .or_else(|| raw.as_str())
    .map(String::from)
    .or_else(|| extract_content_text(&d["content"]))
    .unwrap_or_default();
    let changes = extract_changes(&d["content"]);
    Done {
        id: s(d, &["id"]).into(),
        output,
        ok: status != "failed" && status != "cancelled" && exit.is_none_or(|c| c == 0),
        exit,
        cut: status == "cancelled",
        changes,
        ..Default::default()
    }
}

fn extract_content_text(content: &Value) -> Option<String> {
    let arr = content.as_array()?;
    let mut parts = vec![];
    for item in arr {
        if let Some(t) = item["content"]["text"]
            .as_str()
            .or_else(|| item["text"].as_str())
        {
            parts.push(t);
        }
    }
    (!parts.is_empty()).then(|| parts.join("\n"))
}

fn extract_changes(content: &Value) -> Vec<Value> {
    let mut out = vec![];
    for item in content.as_array().into_iter().flatten() {
        if item["type"] == "diff"
            && let Some(path) = item["path"].as_str()
        {
            let old = item["oldText"].as_str().unwrap_or("");
            let new = item["newText"].as_str().unwrap_or("");
            let kind = match (old.is_empty(), new.is_empty()) {
                (true, _) => "added",
                (false, true) => "deleted",
                _ => "modified",
            };
            let (old, new): (Vec<&str>, Vec<&str>) = (old.lines().collect(), new.lines().collect());
            let mut diff = format!("@@ -1,{} +1,{} @@\n", old.len(), new.len());
            for l in &old {
                diff.push_str(&format!("-{l}\n"));
            }
            for l in &new {
                diff.push_str(&format!("+{l}\n"));
            }
            let (added, removed) = (Some(new.len() as u64), Some(old.len() as u64));
            out.push(change(path, kind, Some(diff), added, removed));
        }
    }
    out
}

fn plan(d: &Value) -> Vec<Event> {
    let entries = d["entries"]
        .as_array()
        .or_else(|| d["steps"].as_array())
        .cloned()
        .unwrap_or_default();
    let items: Vec<Value> = entries
        .into_iter()
        .map(|e| {
            let text = e["content"]
                .as_str()
                .or_else(|| e["title"].as_str())
                .unwrap_or("");
            let status = match e["status"].as_str().unwrap_or("pending") {
                "completed" | "done" => "completed",
                "in_progress" | "inProgress" => "in_progress",
                other => other,
            };
            json!({"text": text, "status": status})
        })
        .collect();
    vec![Event::Plan(items)]
}

fn commands(d: &Value) -> Vec<Value> {
    let mut out = vec![];
    for cmd in d.as_array().into_iter().flatten() {
        let name = s(cmd, &["name"]);
        if name.is_empty() {
            continue;
        }
        out.push(json!({
            "name": name,
            "description": s(cmd, &["description"]),
            "kind": "command",
            "path": null,
            "instant": false,
        }));
    }
    // Its own and the user's skill of one name both come: the first shows.
    crate::library::unique(&mut out);
    out
}

pub(super) fn approval(d: &Value) -> Event {
    let tc = &d["toolCall"];
    let raw = &tc["rawInput"];
    let kind = s(tc, &["kind"]);
    let name = s(tc, &["name"]);
    let cmd = first_str(raw, &COMMAND);
    let cwd = first_str(raw, &FOLDER);
    let path = first_str(
        raw,
        &["Path", "TargetFile", "AbsolutePath", "path", "file_path"],
    );
    let action = match (name, kind) {
        ("run_command", _) | (_, "execute") => "command",
        ("edit_file" | "write_file" | "write_to_file", _) | (_, "edit") => "edit",
        ("read_file" | "view_file", _) | (_, "read") => "read",
        (_, "fetch") => "network",
        _ => "other",
    };
    let mut a = json!({
        "id": d["id"],
        "action": action,
        "tool": tc["toolCallId"],
        "reason": tc["title"],
        "cli": d["cli"],
        // The user's own rule asks each time.
        "always": d["always"] == true,
    });
    if let Some(c) = cmd {
        let unwrapped = asked_line(c);
        a["command"] = unwrapped.clone().into();
        a["whole"] = c.into();
        // A server's tool, whatever its arguments, as every other agent's allow holds it.
        let pattern = crate::agent::mcp_prefix(&unwrapped).unwrap_or(unwrapped);
        a["grant"] = json!({"scope": "command", "pattern": pattern});
    }
    if let Some(tool) = server_tool(tc).filter(|_| cmd.is_none()) {
        a["grant"] = json!({"scope": "tool", "pattern": tool});
        a["exact"] = a["grant"]["pattern"].clone();
    }
    if let Some(c) = cwd {
        a["cwd"] = c.into();
    }
    if let Some(p) = path {
        a["paths"] = json!([p]);
        if action == "edit" {
            a["grant"] = json!({"scope": "edits", "pattern": p});
        }
    }
    if cmd.is_none() && path.is_none() && !raw.is_null() {
        a["input"] = raw.to_string().into();
    }
    Event::Approval(a)
}

fn question(d: &Value) -> Event {
    if let Some(asked) = d["questions"].as_array() {
        return ask_question(&d["id"], asked);
    }
    // A form's card, its items read by the helper already.
    if d["items"].is_array() {
        return Event::Question(
            json!({"id": d["id"], "title": null, "items": d["items"], "cli": d["cli"]}),
        );
    }
    let tc = &d["toolCall"];
    let options: Vec<Value> = d["options"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|o| json!({"label": s(o, &["name"]), "description": ""}))
        .collect();
    let text = tc["rawInput"]["question"]
        .as_str()
        .or_else(|| tc["title"].as_str())
        .unwrap_or("Choose an option");
    Event::Question(json!({
        "id": d["id"],
        "title": tc["title"],
        "items": [{"text": text, "options": options, "recommended": null, "multiSelect": false}],
        "cli": d["cli"],
    }))
}

/// Its own `ask_question` round: plain-string options, a "(Recommended)" one marked by its index.
fn ask_question(id: &Value, asked: &[Value]) -> Event {
    let items: Vec<Value> = (asked.iter())
        .map(|q| {
            let mut recommended = Value::Null;
            let options: Vec<Value> = (q["options"].as_array().into_iter().flatten().enumerate())
                .map(|(i, o)| {
                    let label = o.as_str().or_else(|| o["label"].as_str()).unwrap_or("");
                    let bare = (label.get(..13))
                        .filter(|p| p.eq_ignore_ascii_case("(recommended)"))
                        .map(|_| label[13..].trim_start());
                    if bare.is_some() {
                        recommended = i.into();
                    }
                    json!({"label": bare.unwrap_or(label), "description": s(o, &["description"])})
                })
                .collect();
            let multi = q["is_multi_select"] == true || q["multiSelect"] == true;
            json!({"text": q["question"], "options": options, "recommended": recommended, "multiSelect": multi})
        })
        .collect();
    Event::Question(json!({"id": id, "title": null, "items": items, "cli": {"ask": true}}))
}

fn first_str<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|k| v[k].as_str().filter(|s| !s.is_empty()))
}
