//! What Codex prints, as events: app-server lines and `exec --json` output [D48, D65].

use super::super::{Done, Event, Tool, change, classify, counts, pages, shell_step, temporary};
use brigadier_frames::commands::unwrap_shell;
use brigadier_frames::system::s;
use serde_json::{Value, json};

mod app_server;
pub(super) use app_server::events as app_server_events;
pub use app_server::limited;

/// Its items that aren't tools; any other, one it adds too, is a step [D74].
const SAID: [&str; 9] = [
    "user_message",
    "hook_prompt",
    "agent_message",
    "function_call_output",
    "plan",
    "reasoning",
    "context_compaction",
    "entered_review_mode",
    "exited_review_mode",
];

pub fn parse(line: &str) -> Vec<Event> {
    let Ok(v) = serde_json::from_str::<Value>(line) else {
        return vec![Event::Unknown(line.into())];
    };
    if v.get("method").is_some() || s(&v, &["type"]).starts_with("brigadier.") {
        return app_server::events(&v);
    }
    let item = &v["item"];
    let kind = s(item, &["type"]);
    let done = s(&v, &["type"]) == "item.completed";
    match s(&v, &["type"]) {
        "thread.started" => vec![Event::Resume(s(&v, &["thread_id"]).into())],
        "turn.started" => vec![Event::TurnStart],
        "turn.completed" => vec![Event::Usage(v["usage"].clone()), Event::TurnEnd(true)],
        "turn.failed" => {
            let mut events: Vec<Event> =
                refused(s(&v, &["error", "message"])).into_iter().collect();
            events.push(Event::TurnEnd(false));
            events
        }
        // Mid-turn, a passing failure is one it retries by itself: only `turn.failed` ends it.
        "error" => vec![
            refused(s(&v, &["message"]))
                .filter(|e| !matches!(e, Event::Failed(why, _) if temporary(why)))
                .unwrap_or(Event::Unknown(line.into())),
        ],
        // A tool may be reported only once it ended, so its end repeats its start.
        "item.started" | "item.completed"
            if matches!(kind, "collab_tool_call" | "collab_agent_tool_call") =>
        {
            agents(item, done)
        }
        "item.completed" if kind == "sub_agent_activity" => activity(item),
        "item.started" | "item.completed" if kind == "image_generation" => {
            vec![Event::Image(image(item, done))]
        }
        "item.started" | "item.completed"
            if !SAID.contains(&kind) && kind != "sub_agent_activity" && item["id"].is_string() =>
        {
            let mut events = vec![Event::ToolStart(tool(item))];
            if done {
                events.push(Event::ToolEnd(end(item)));
            }
            events
        }
        // Its answer is the message it marks `final_answer`; one it marks `commentary` is said on the
        // way. One with no phase, from an older Codex, is a candidate as any text is (proposed).
        "item.completed" if kind == "agent_message" && item["phase"] == "commentary" => {
            vec![Event::Commentary(s(item, &["text"]).into())]
        }
        "item.completed" if kind == "agent_message" => {
            vec![Event::Text(s(item, &["text"]).into())]
        }
        "item.completed" if kind == "reasoning" && !s(item, &["text"]).is_empty() => {
            vec![Event::Reasoning(s(item, &["text"]).into())]
        }
        "item.started" if kind == "context_compaction" => vec![Event::Compaction("running")],
        "item.completed" if kind == "context_compaction" => vec![Event::Compaction("done")],
        "item.started" | "item.updated" | "item.completed" => vec![],
        _ => vec![Event::Unknown(line.into())],
    }
}

/// Its image tool's item; its helper kept the picture, by its id and name [D289].
fn image(item: &Value, done: bool) -> Value {
    let failed = !item["failure"].is_null() || s(item, &["status"]) == "failed";
    let progress = match (done, failed) {
        (_, true) => "failed",
        (true, _) => "done",
        _ => "running",
    };
    let error = (item["failure"]["type"].as_str()).or(failed.then_some("failed"));
    json!({"id": crate::images::plain(s(item, &["id"])), "progress": progress,
        "attachment": item["attachment"], "name": item["name"],
        "prompt": item["revised_prompt"], "error": error})
}

/// An exec item as a step, by its type [D48, D65].
fn tool(item: &Value) -> Tool {
    let kind = s(item, &["type"]);
    let command = match kind {
        "command_execution" => unwrap_shell(s(item, &["command"])),
        _ => String::new(),
    };
    let (name, step, input) = match kind {
        "command_execution" => {
            let (step, what) = shell_step(s(item, &["command"]));
            (kind.to_string(), step, what)
        }
        "file_change" => {
            let path = s(&item["changes"][0], &["path"]);
            (kind.to_string(), "edit", path.to_string())
        }
        "web_search" => (kind.to_string(), "web", s(item, &["query"]).to_string()),
        "image_view" => (kind.to_string(), "read", s(item, &["path"]).to_string()),
        _ => (
            match s(item, &["tool"]) {
                "" => kind.replace('_', " "),
                tool => tool.to_string(),
            },
            "other",
            match &item["arguments"] {
                Value::Null => String::new(),
                input => input.to_string(),
            },
        ),
    };
    Tool {
        id: s(item, &["id"]).into(),
        name,
        step,
        input,
        changes: changes(item),
        server: item["server"].as_str().map(String::from),
        command,
        ..Default::default()
    }
}

fn end(item: &Value) -> Done {
    let exit = item["exit_code"].as_i64();
    let output = match s(item, &["type"]) {
        "command_execution" => s(item, &["aggregated_output"]).to_string(),
        "mcp_tool_call" if !item["error"].is_null() => s(item, &["error", "message"]).to_string(),
        "mcp_tool_call" => item["result"].to_string(),
        _ => String::new(),
    };
    let mut found = pages(item["results"].as_array().into_iter().flatten());
    if let Some(url) = item["action"]["url"]
        .as_str()
        .filter(|u| u.starts_with("http"))
    {
        match found.iter_mut().find(|p| p["url"] == url) {
            Some(page) => page["opened"] = true.into(),
            None => found.push(json!({"url": url, "opened": true})),
        }
    }
    Done {
        pages: found,
        id: s(item, &["id"]).into(),
        output,
        ok: !matches!(s(item, &["status"]), "failed" | "declined") && exit.is_none_or(|c| c == 0),
        exit,
        changes: changes(item),
        ..Default::default()
    }
}

/// A file change names its files and how each changed; only the app-server also gives a diff [D74, D83].
fn changes(item: &Value) -> Vec<Value> {
    let all = item["changes"].as_array().into_iter().flatten();
    all.map(|c| {
        let how = match [s(c, &["kind"]), s(c, &["kind", "type"])].concat().as_str() {
            "add" => "added",
            "delete" => "deleted",
            _ => "modified",
        };
        // The app-server reports a unified diff for an update, and the whole text otherwise.
        let (diff, added, removed) = match (c["diff"].as_str(), how) {
            (None, _) => (None, None, None),
            (Some(d), "added") => (None, Some(d.lines().count() as u64), Some(0)),
            (Some(d), "deleted") => (None, Some(0), Some(d.lines().count() as u64)),
            (Some(d), _) => {
                let (added, removed) = counts(d);
                (Some(d.to_string()), Some(added), Some(removed))
            }
        };
        change(s(c, &["path"]), how, diff, added, removed)
    })
    .collect()
}

/// Subagents: a spawn starts one per child thread, and any later call that reports a child
/// finished ends it with its answer. The calls themselves (wait and the rest) draw no row [D48, D78].
fn agents(item: &Value, done: bool) -> Vec<Event> {
    let mut events = vec![];
    if s(item, &["tool"]) == "spawn_agent" {
        for child in item["receiver_thread_ids"].as_array().into_iter().flatten() {
            events.push(Event::ToolStart(Tool {
                id: child.as_str().unwrap_or("").into(),
                name: "spawn_agent".into(),
                step: "agent",
                input: s(item, &["prompt"]).into(),
                ..Default::default()
            }));
        }
    }
    if done {
        for (child, state) in item["agents_states"].as_object().into_iter().flatten() {
            let status = s(state, &["status"]);
            if matches!(
                status,
                "completed" | "errored" | "failed" | "interrupted" | "shutdown" | "not_found"
            ) {
                events.push(Event::ToolEnd(Done {
                    id: child.clone(),
                    output: s(state, &["message"]).into(),
                    ok: status == "completed",
                    child: Some(child.clone()),
                    ..Default::default()
                }));
            }
        }
    }
    events
}

/// A subagent as Codex now reports it on its parent's thread: started, then ended once each of its
/// turns completes, also after its parent's turn; its answer is what the helper heard it say [D78, D106].
fn activity(item: &Value) -> Vec<Event> {
    let id = s(item, &["agent_thread_id"]).to_string();
    match s(item, &["kind"]) {
        "started" => vec![Event::ToolStart(Tool {
            id,
            name: "spawn_agent".into(),
            step: "agent",
            input: s(item, &["agent_path"])
                .rsplit('/')
                .next()
                .unwrap_or("")
                .into(),
            ..Default::default()
        })],
        kind @ ("completed" | "interrupted") => vec![Event::ToolEnd(Done {
            child: Some(id.clone()),
            id,
            output: s(item, &["output"]).into(),
            ok: kind == "completed",
            ..Default::default()
        })],
        _ => vec![],
    }
}

/// `CommandExecution` or `aggregatedOutput` as `command_execution` or `aggregated_output`.
fn snake(name: &str) -> String {
    name.chars()
        .enumerate()
        .flat_map(|(i, c)| {
            let sep = (i > 0 && c.is_ascii_uppercase()).then_some('_');
            sep.into_iter().chain([c.to_ascii_lowercase()])
        })
        .collect()
}

/// A limit or sign-in, or a thread Codex won't resume on this account: its saved reasoning is
/// encrypted for another organisation (openai/codex#13724), so only a new thread goes on (D90 Q4).
fn refused(message: &str) -> Option<Event> {
    if message.contains("invalid_encrypted_content")
        || message.contains("organization_id did not match")
    {
        return Some(Event::Unresumable(message.chars().take(300).collect()));
    }
    classify(message)
}
