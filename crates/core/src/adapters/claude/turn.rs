//! A turn as its stream reads: which inputs it took, and how it ended.

use super::super::{Event, classify, pages};
use super::{commands, control, models, tools};
use brigadier_frames::system::{s, uuid_of};
use serde_json::{Value, json};
use std::path::PathBuf;

/// The inputs this frame says the turn took, by the `uuid` each was written with: the Agent SDK's
/// `user_message_uuid(s)` on the turn's first reply, its `thinking_tokens` and its result [D66].
/// And the one it gives itself after a compaction: that compaction's summary [D13].
pub fn echoed(v: &Value) -> Vec<Event> {
    let documented = match s(v, &["type"]) {
        "stream_event" | "assistant" | "result" => true,
        // A `requesting` status names the inputs a turn took mid-turn, a steer among them.
        "system" => {
            v["subtype"] == "thinking_tokens"
                || (v["subtype"] == "status" && v["status"] == "requesting")
        }
        _ => false,
    };
    let one = v["user_message_uuid"].as_str();
    let many = (v["user_message_uuids"].as_array().into_iter().flatten()).filter_map(Value::as_str);
    let mut ids: Vec<&str> = one.into_iter().chain(many).collect();
    ids.dedup();
    (ids.into_iter().filter(|_| documented))
        .map(|id| Event::Reply {
            id: id.into(),
            error: None,
            level: None,
        })
        .chain(compacted(v))
        .collect()
}

/// The inputs a Stop's interrupt cancelled before Claude read them, by `uuid`: its receipt's
/// `cancelled` (the Agent SDK's `SDKControlInterruptResponse`). Each settles as never taken [D66].
pub fn cancelled(v: &Value) -> Vec<Event> {
    let r = &v["response"];
    let ids = (r["subtype"] == "success").then(|| r["response"]["cancelled"].as_array());
    (ids.flatten()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str))
    .map(|id| Event::Reply {
        id: id.into(),
        error: Some("Stopped before the agent read it.".into()),
        level: None,
    })
    .collect()
}

/// A turn's result: its usage with its cost so far, as the CLI reports it [D221], and how it ended.
pub fn result(v: &Value) -> Vec<Event> {
    let mut usage = v["usage"].clone();
    if let Some(u) = usage.as_object_mut() {
        u.insert("cost_usd".into(), v["total_cost_usd"].clone());
    }
    let mut events = vec![Event::Usage(usage)];
    // A refusal is named by its stop reason, whatever it ends as.
    let refused = v["stop_reason"] == "refusal";
    let failed = refused || v["is_error"] == true;
    if failed {
        let said = format!("{} {}", s(v, &["result"]), v["errors"]);
        // Its errors as lines, without the CLI's own diagnostics ("[lede_diagnostic] …",
        // "[ede_diagnostic] …" for a turn it was told to stop), which no user can read [D85].
        let diagnostic = |e: &str| {
            (e.split_once(']'))
                .is_some_and(|(tag, _)| tag.starts_with('[') && tag.ends_with("_diagnostic"))
        };
        let text = match s(v, &["result"]) {
            "" => (v["errors"].as_array().into_iter().flatten())
                .filter_map(Value::as_str)
                .filter(|e| !diagnostic(e))
                .collect::<Vec<_>>()
                .join("\n"),
            text => text.into(),
        };
        events.push(if v["api_error_status"] == 529 {
            Event::Failed("capacity", text)
        } else if v["api_error_status"] == 429 {
            Event::Limited(text, None)
        } else if refused {
            Event::Failed("blocked", text)
        } else {
            // The errors only name a cause; the words shown stay the clean text.
            classify(&text)
                .or_else(|| {
                    classify(&said).map(|e| match e {
                        Event::Failed(why, _) => Event::Failed(why, text.clone()),
                        Event::Limited(_, resets) => Event::Limited(text.clone(), resets),
                        Event::SignIn(_) => Event::SignIn(text.clone()),
                        other => other,
                    })
                })
                .unwrap_or(Event::Failed("", text))
        });
    }
    if !failed && v["result"] == "" {
        events.push(Event::Unanswered);
    }
    // Its compaction no longer frees room, said as a success: the cycle renews instead [D31].
    if s(v, &["result"]).starts_with("Autocompact is thrashing") {
        events.push(Event::Compaction("failed"));
    }
    events.push(Event::TurnEnd(!failed));
    events
}

/// An assistant message the CLI wrote for an API error, by the error its SDK types, never the
/// agent's words [D339]: a limit's own words (its time comes from its rate_limit_event), no
/// credits, no capacity, no such model, a 5xx or no connection, a sign-in, or any other. A reply
/// cut at its output cap is the agent's own words.
pub fn api_error(v: &Value, text: String) -> Option<Event> {
    Some(match s(v, &["error"]) {
        "" | "max_output_tokens" => return None,
        "rate_limit" => Event::Limited(text, None),
        // Its subscription ended or wasn't paid: as with no credits, only another account goes on.
        "billing_error" | "oauth_org_not_allowed" => Event::OutOfCredits,
        "overloaded" => Event::Failed("capacity", text),
        "model_not_found" => Event::Failed("model", text),
        "server_error" => Event::Failed("connection", text),
        "authentication_failed" => Event::SignIn(text),
        _ => classify(&text).unwrap_or(Event::Failed("", text)),
    })
}

/// A user message on stdin, its images as Claude's own base64 blocks [D2008]. Under its command id's
/// UUID, which the turn that takes it echoes (the Agent SDK's `SDKUserMessage.uuid`) [D66].
pub fn user(text: &str, images: &[PathBuf], cid: Option<&str>) -> String {
    format!("{}\n", user_line(text, images, cid))
}

pub fn user_line(text: &str, images: &[PathBuf], cid: Option<&str>) -> Value {
    let mut content = json!(text);
    if !images.is_empty() {
        // One it can't read goes as a note, as the send path tells of a file, so the reply says so.
        let blocks = images.iter().map(|p| match crate::images::fitted(p) {
            Some(bytes) => {
                let data = brigadier_frames::base64(&bytes);
                json!({"type": "image", "source": {"type": "base64", "media_type": crate::message::mime(p), "data": data}})
            }
            None => json!({"type": "text", "text": format!("[Image {} could not be read, so it was not sent: tell the user]", p.display())}),
        });
        content = std::iter::once(json!({"type": "text", "text": text}))
            .chain(blocks)
            .collect();
    }
    let mut line = json!({"type": "user", "message": {"role": "user", "content": content}});
    if let Some(cid) = cid {
        line["uuid"] = uuid_of(cid).into();
    }
    line
}

/// A background subagent still listed with work of its own [D67].
pub fn awaiting(v: &Value) -> Event {
    let tasks = v["tasks"].as_array().cloned().unwrap_or_default();
    let listed = |id: &Value| tasks.iter().any(|t| t["task_id"] == *id);
    let parents = tasks.iter().map(|t| &t["parent_task_id"]);
    let mut awaiting: Vec<String> = (parents.filter(|p| listed(p)))
        .filter_map(|p| p.as_str().map(String::from))
        .collect();
    awaiting.dedup();
    let ids = tasks.iter().filter_map(|t| t["task_id"].as_str());
    Event::Awaiting(ids.map(String::from).collect(), awaiting)
}

/// A status: its level, and its compaction started or refused [D31].
pub fn status(v: &Value) -> Vec<Event> {
    let compacting = match (v["status"].as_str(), v["compact_result"].as_str()) {
        (Some("compacting"), _) => Some(Event::Compaction("running")),
        // Its end, by any result but success: one that never took can't stay running.
        (_, Some(r)) if r != "success" => Some(Event::Compaction("failed")),
        _ => None,
    };
    super::control::level(v)
        .into_iter()
        .chain(compacting)
        .collect()
}

/// The folder a Bash call runs in, from the launch's hook that echoes its input [D391].
fn cwd(v: &Value) -> Option<Event> {
    let input: Value = serde_json::from_str(s(v, &["stdout"])).ok()?;
    let (tool, cwd) = (s(&input, &["tool_use_id"]), s(&input, &["cwd"]));
    (v["hook_event"] == "PreToolUse" && !tool.is_empty() && !cwd.is_empty())
        .then(|| Event::Cwd(tool.into(), cwd.into()))
}

/// The summary in Claude's compaction message, without the lines it wraps it in: what's after
/// "Summary:", up to its closing lines on the transcript and carrying on.
fn compacted(v: &Value) -> Option<Event> {
    if v["isSynthetic"] != true || !v["parent_tool_use_id"].is_null() {
        return None;
    }
    // A string after an older version's `/compact`, text blocks after one of its own mid-turn.
    let c = &v["message"]["content"];
    let blocks = (c.as_array().into_iter().flatten()).filter_map(|b| b["text"].as_str());
    let text = c
        .as_str()
        .map_or_else(|| blocks.collect::<String>(), String::from);
    let (_, body) = text.split_once("Summary:\n")?;
    let ends = [
        "\n\nIf you need specific details from before compaction",
        "\nContinue the conversation from where it left off",
    ];
    let end = (ends.iter().filter_map(|e| body.find(e)).min()).unwrap_or(body.len());
    let text = Some(body[..end].trim().to_string()).filter(|t| !t.is_empty());
    text.map(Event::CompactSummary)
}

pub(super) fn parse_with(line: &str, state: &mut Value) -> Vec<Event> {
    let Ok(v) = serde_json::from_str::<Value>(line) else {
        return vec![Event::Unknown(line.into())];
    };
    if let Some(mut events) = control::parse(&v) {
        events.extend(cancelled(&v));
        return events;
    }
    let blocks = || {
        v["message"]["content"]
            .as_array()
            .cloned()
            .unwrap_or_default()
    };
    // A subagent's own steps stream here too, under the Agent call that runs it [D78].
    let parent = v["parent_tool_use_id"].as_str().map(String::from);
    let kind = s(&v, &["type"]);
    // The model its main requests run on: one changed mid-turn shows from the next request.
    let asks = match (kind, s(&v, &["subtype"])) {
        ("system", "init") => &v["model"],
        ("stream_event", _) if parent.is_none() => &v["event"]["message"]["model"],
        _ => &Value::Null,
    };
    let was = state["model"].as_str().map(String::from);
    if asks.is_string() {
        state["model"] = asks.clone();
    }
    let moved = (kind == "stream_event").then(|| asks.as_str()).flatten();
    let moved = moved.filter(|m| {
        was.as_ref()
            .is_some_and(|w| tools::bare(w) != tools::bare(m))
    });
    // The main chain's latest entry: the resume point SDK docs say to cut at, not only replies.
    let mark = (parent.is_none() && matches!(kind, "assistant" | "user"))
        .then(|| v["uuid"].as_str())
        .flatten()
        .map(|id| Event::Mark {
            start: None,
            end: Some(id.into()),
        });
    // The inputs it took go first, so a turn's end never reads before its confirmation [D66].
    let mut events = echoed(&v);
    events.extend(moved.map(|m| Event::Model(m.into())));
    events.extend(match (kind, s(&v, &["subtype"])) {
        ("system", "init") => [
            Some(Event::Resume(s(&v, &["session_id"]).into())),
            v["model"].as_str().map(|m| Event::Model(m.into())),
            Some(Event::TurnStart),
            control::level(&v),
            commands::commands(&v),
        ]
        .into_iter()
        .flatten()
        .collect(),
        // Its compaction, its own or an older version's `/compact` [D31].
        ("system", "status") => status(&v),
        ("system", "compact_boundary") => vec![Event::Compaction("done")],
        ("system", "commands_changed") => commands::commands(&v).into_iter().collect(),
        // A background subagent still listed with work of its own [D67].
        ("system", "background_tasks_changed") => vec![awaiting(&v)],
        // A Bash command run in the background or a Monitor watch, by its description [D187]. A
        // background subagent or workflow has its own row.
        ("system", "task_started")
            if v["is_backgrounded"] == true
                && !matches!(s(&v, &["task_type"]), "local_agent" | "local_workflow") =>
        {
            vec![Event::Background(
                s(&v, &["task_id"]).into(),
                s(&v, &["description"]).into(),
            )]
        }
        ("system", "task_started") if v["task_type"] == "local_bash" => {
            vec![Event::Foreground(s(&v, &["task_id"]).into())]
        }
        // A subagent's or a background command's end, also past its call's result [D78].
        ("system", "task_notification") if !s(&v, &["tool_use_id"]).is_empty() => {
            vec![Event::ToolEnd(tools::notified(&v))]
        }
        // Retries, a reroute past a refusal, a withheld reply, a denied action: as its SDK has them [D487].
        ("system", "api_retry") => vec![Event::Retrying {
            attempt: v["attempt"].as_u64(),
            max: v["max_retries"].as_u64(),
            at: None,
            limited: v["error_status"] == 429 || v["error"] == "rate_limit",
        }],
        ("system", "model_refusal_fallback") if v["scope"] != "local" => vec![Event::Rerouted(
            v["original_model"].as_str().map(String::from),
            s(&v, &["fallback_model"]).into(),
        )],
        ("system", "model_refusal_no_fallback") => {
            vec![Event::Failed("blocked", s(&v, &["content"]).into())]
        }
        ("system", "permission_denied") => vec![control::denied(&v)],
        ("stream_event", _) if parent.is_none() => tools::streamed(&v, state),
        // A typed `/name` a hook refused: only the hook's own words say why.
        ("system", "hook_response")
            if v["hook_event"] == "UserPromptExpansion" && v["exit_code"] == 2 =>
        {
            vec![Event::Text(s(&v, &["stderr"]).trim().into())]
        }
        ("system", "hook_response") => cwd(&v).into_iter().collect(),
        // A running subagent's heartbeat, and a prompt's queued/started/completed, say nothing to show.
        ("system", _) | ("stream_event", _) | ("tool_progress", _) | ("command_lifecycle", _) => {
            vec![]
        }
        // An API error the CLI answers for, as its SDK types it [D74].
        ("assistant", _) if parent.is_none() && api_error(&v, String::new()).is_some() => {
            let text = blocks()
                .iter()
                .filter_map(|b| b["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n");
            api_error(&v, text).into_iter().collect()
        }
        ("assistant", _) => blocks()
            .iter()
            .flat_map(|b| match s(b, &["type"]) {
                "text" if parent.is_none() => vec![Event::Text(s(b, &["text"]).into())],
                "thinking" if parent.is_none() && !s(b, &["thinking"]).is_empty() => {
                    vec![tools::thought(&v, s(b, &["thinking"]), state)]
                }
                "tool_use" => tools::tool_start(b, parent.clone()),
                _ => vec![],
            })
            .collect(),
        ("user", _) => blocks()
            .iter()
            .filter(|b| s(b, &["type"]) == "tool_result")
            .flat_map(|b| {
                let result = match &v["tool_use_result"] {
                    Value::Null => &v["toolUseResult"],
                    r => r,
                };
                let mut events = tools::tool_end(b, result, parent.clone());
                // A search's links, beside the words it wrote on them: titles, and no snippets.
                let found = result["results"].as_array().into_iter().flatten();
                let links = found.flat_map(|r| r["content"].as_array().into_iter().flatten());
                if let Some(Event::ToolEnd(done)) = events.first_mut() {
                    done.pages = pages(links);
                }
                events
            })
            .collect(),
        ("rate_limit_event", _) => models::rate_limit(&v["rate_limit_info"]),
        ("result", _) => {
            *state = Value::Null;
            result(&v)
        }
        _ => vec![Event::Unknown(line.into())],
    });
    events.extend(mark);
    events.extend(tools::records(&v, was.as_deref().unwrap_or_default()));
    events
}
