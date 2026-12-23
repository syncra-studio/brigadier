//! Agent widget commands, and the user's answer to a widget, an action or a skip, as their message.

use brigadier_core::{self as core, a2ui, thread::Thread};
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;
use std::{fs, io};

pub const HELP: &str = include_str!("a2ui.txt");

/// Resolve `-` (stdin) or `--file <path>` in the caller's shell before sending to the daemon.
pub fn resolve_input(mut args: Vec<String>) -> Vec<String> {
    use std::io::{IsTerminal, Read};
    if args.first().map(String::as_str) != Some("a2ui") {
        return args;
    }
    let idx = match args.get(1).map(String::as_str) {
        Some("form" | "table" | "chart" | "show") => 2,
        Some("update") => 3,
        _ => return args,
    };
    if args.get(idx).map(String::as_str) == Some("--file")
        && let Some(path) = args.get(idx + 1).cloned()
    {
        if let Ok(raw) = fs::read_to_string(&path) {
            args.splice(idx..idx + 2, [raw]);
        }
        return args;
    }
    let want_stdin = args.get(idx).map(String::as_str) == Some("-")
        || (args.len() == idx && !io::stdin().is_terminal());
    if !want_stdin {
        return args;
    }
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let read = io::stdin().take(128 << 10).read_to_string(&mut text);
        let _ = tx.send(read.map(|_| text));
    });
    if let Ok(Ok(text)) = rx.recv_timeout(Duration::from_secs(5)) {
        if args.get(idx).map(String::as_str) == Some("-") {
            args[idx] = text;
        } else {
            args.insert(idx, text);
        }
    }
    args
}

pub(super) fn agent(data: &Path, id: &str, args: &[String]) -> Value {
    agent_command(data, id, args)
        .unwrap_or_else(|error| json!({"ok":false,"error":error.to_string()}))
}

fn agent_command(data: &Path, id: &str, args: &[String]) -> io::Result<Value> {
    if args.is_empty() || args.iter().any(|a| a == "--help") {
        return Ok(json!({"ok": true, "text": HELP}));
    }
    match args {
        [arg] if arg == "help" => Ok(json!({"ok": true, "text": HELP})),
        [arg] if arg == "catalog" => {
            let catalog = a2ui::catalog();
            let names: Vec<_> = catalog["components"].as_object().unwrap().keys().collect();
            Ok(
                json!({"ok":true,"catalogId":catalog["catalogId"],"instructions":catalog["instructions"],
                "components":names,
                "newWidgets":a2ui::enabled(data)}),
            )
        }
        [arg, name] if arg == "catalog" => {
            let catalog = a2ui::catalog();
            let definition = catalog["components"]
                .get(name)
                .ok_or_else(|| io::Error::other("No Brigadier component by that name."))?;
            Ok(json!({"ok":true,"definition":definition}))
        }
        [arg] if arg == "list" => {
            let thread = read(&core::load(data, id)?.dir)?;
            let mut ids: Vec<_> = thread
                .a2ui_rows()
                .filter_map(|row| row["surfaceId"].as_str())
                .collect();
            ids.sort_unstable();
            Ok(json!({"ok":true,"surfaces":ids}))
        }
        [arg] if arg == "images" => {
            let dir = core::load(data, id)?.dir.canonicalize()?;
            let sent = core::message::sent(&dir);
            let mut images: Vec<_> = fs::read_dir(&sent)
                .into_iter()
                .flatten()
                .flatten()
                .filter_map(|entry| {
                    let id = entry.file_name().into_string().ok()?;
                    let file = core::message::file_in(&sent, &id)?;
                    if !core::message::is_image(&file)
                        || file.canonicalize().ok()? != file
                        || !file.is_file()
                    {
                        return None;
                    }
                    Some((id, file.file_name()?.to_string_lossy().into_owned()))
                })
                .collect();
            images.sort_unstable();
            Ok(
                json!({"ok":true,"images":images.into_iter().map(|(id, name)| json!({"attachmentId":id,"name":name})).collect::<Vec<_>>() }),
            )
        }
        [arg, flag, path, ..]
            if matches!(arg.as_str(), "form" | "table" | "chart" | "show") && flag == "--file" =>
        {
            Err(io::Error::other(format!(
                "Couldn't read widget file {path:?}."
            )))
        }
        [arg, _, flag, path, ..] if arg == "update" && flag == "--file" => Err(io::Error::other(
            format!("Couldn't read widget file {path:?}."),
        )),
        [arg, raw, rest @ ..] if matches!(arg.as_str(), "form" | "table" | "chart" | "show") => {
            let cli_fallback = parse_fallback(rest, arg)?;
            let (messages, auto_fallback) = match arg.as_str() {
                "form" => a2ui::compile::form(raw)?,
                "table" => a2ui::compile::table(raw)?,
                "chart" => a2ui::compile::chart(raw)?,
                _ => a2ui::compile::show(raw)?,
            };
            let fallback = cli_fallback.or(auto_fallback);
            show(data, id, messages, fallback.as_deref())
        }
        [arg, surface, raw, rest @ ..] if arg == "update" => {
            let cli_fallback = parse_fallback(rest, "update <surfaceId>")?;
            let (messages, auto_fallback) = a2ui::compile::update(surface, raw)?;
            let fallback = cli_fallback.or(auto_fallback);
            show(data, id, messages, fallback.as_deref())
        }
        _ => Err(io::Error::other("See `brigadier a2ui help`.")),
    }
}

fn parse_fallback(rest: &[String], usage: &str) -> io::Result<Option<String>> {
    match rest {
        [] => Ok(None),
        [flag, text] if flag == "--fallback" && text.len() <= 1024 => Ok(Some(text.clone())),
        _ => Err(io::Error::other(format!(
            "Use `brigadier a2ui {usage} JSON [--fallback TEXT]`."
        ))),
    }
}

pub(crate) fn read(dir: &Path) -> io::Result<Thread> {
    let mut saved = core::thread::Saved::view(dir);
    for _ in 0..3 {
        saved.advance(dir, false)?;
        if !saved.rewound {
            return Ok(saved.thread);
        }
        saved = core::thread::Saved::default();
    }
    Err(io::Error::other(
        "The chat changed while reading widgets. Try again.",
    ))
}

/// Re-check a queued or immediate action against the same log the host will append to.
pub(super) fn guard(dir: &Path, req: &mut Value, ping: &Value) -> io::Result<()> {
    let submitted = &req["parts"]["a2ui"];
    let surface =
        a2ui::target(submitted).ok_or_else(|| io::Error::other("Invalid A2UI action."))?;
    let len = ping["len"]
        .as_u64()
        .ok_or_else(|| io::Error::other("The chat log is unavailable."))?;
    let thread = read(dir)?;
    let known = req["cid"]
        .as_str()
        .is_some_and(|cid| thread.status_fold().cids.contains_key(cid));
    if !known {
        thread.a2ui_answer(surface, submitted, req["retry_of"].as_str())?;
    }
    if req["if_len"].is_null() {
        req["if_len"] = len.into();
    }
    Ok(())
}

fn show(data: &Path, id: &str, messages: Vec<Value>, fallback: Option<&str>) -> io::Result<Value> {
    let spec = core::load(data, id)?;
    let mut saved = core::thread::Saved::view(&spec.dir);
    if let Some(why) = core::session::retired(&spec.dir) {
        return Err(io::Error::other(why));
    }
    let _settings = messages
        .iter()
        .any(|message| message.get("createSurface").is_some())
        .then(|| super::settings::one(data))
        .transpose()?;
    for _ in 0..10 {
        let ping = super::owner::call(data, id, json!({"op":"ping"}))?;
        saved.advance(&spec.dir, false)?;
        if saved.rewound {
            saved = core::thread::Saved::default();
            continue;
        }
        let thread = &saved.thread;
        let turn = thread
            .status_fold()
            .turn
            .as_ref()
            .filter(|turn| !turn.held && !turn.stopping && turn.origin != "summary")
            .ok_or_else(|| io::Error::other("A widget needs a running turn in this session."))?;
        let surface = thread.a2ui_change(&messages, a2ui::enabled(data))?;
        thread.a2ui_verify(&messages)?;
        let mut note = json!({"event":"a2ui","turn":turn.id,"messages":messages});
        if let Some(fallback) = fallback {
            note["fallback"] = fallback.into();
        }
        let reply = super::owner::call(
            data,
            id,
            json!({"op":"note","data":note,"if_len":ping["len"]}),
        )?;
        if reply["ok"] == true {
            return Ok(json!({"ok":true,"surfaceId":surface}));
        }
        if reply["error"] != "changed" {
            return Err(io::Error::other(
                reply["error"].as_str().unwrap_or("Couldn't save widget."),
            ));
        }
    }
    Err(io::Error::other(
        "The session kept changing. Try sending the widget update again.",
    ))
}

pub(super) fn app(data: &Path, args: &[String]) -> io::Result<Value> {
    let (id, surface, raw, rest) = match args {
        [_, verb, id, surface, raw, rest @ ..] if verb == "action" => {
            (id, surface, Some(raw), rest)
        }
        [_, verb, id, surface, rest @ ..] if verb == "skip" => (id, surface, None, rest),
        _ => return Err(io::Error::other(super::USAGE)),
    };
    let cid = match rest {
        [] => super::control::new_cid(),
        [flag, cid] if flag == "--cid" => {
            core::check_id(cid)?;
            cid.clone()
        }
        _ => return Err(io::Error::other(super::USAGE)),
    };
    let mut submitted = match raw {
        Some(raw) => a2ui::action(surface, raw)?,
        None => a2ui::skip(surface),
    };
    let spec = core::load(data, id)?;
    let waiting = super::queue::answering(&spec.dir, surface)?;
    let thread = read(&spec.dir)?;
    // The same answer sent again is this one, not a second.
    if thread.status_fold().cids.contains_key(&cid) || waiting.as_ref() == Some(&cid) {
        return Ok(json!({"ok":true,"cid":cid,"dup":true}));
    }
    if waiting.is_some() {
        return Err(io::Error::other(a2ui::ANSWERED));
    }
    let label = thread.a2ui_answer(surface, &submitted, None)?;
    // `get_mut`, not an index: indexing a skip would add an empty action, and it would read as answered.
    let user_message = submitted
        .get_mut("action")
        .and_then(Value::as_object_mut)
        .and_then(|event| event.remove("userMessage"))
        .and_then(|v| {
            v.as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
        });

    let text = label.or(user_message).unwrap_or_else(|| match raw {
        Some(_) => plain_action_label(submitted["action"]["name"].as_str().unwrap_or("")),
        None => "Skipped".into(),
    });
    let words = thread.a2ui_words(surface, &submitted)?;
    let parts = json!({"parts":[words],"attachmentIds":[],"a2ui":submitted});
    let mut send: Vec<String> = vec![
        "send".into(),
        id.clone(),
        text,
        "--parts".into(),
        parts.to_string(),
        "--cid".into(),
        cid,
    ];
    // Into the turn that runs; with none, or one that can't take it now, as any message goes.
    let turn = thread.status_fold().turn.as_ref();
    if turn.is_some_and(|turn| !turn.stopping) {
        send.push("--steer".into());
    }
    super::send::message(data, &send, false)
}

fn plain_action_label(name: &str) -> String {
    let words = name
        .split(['_', '-'])
        .map(str::trim)
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let mut chars = words.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => "Submitted".into(),
    }
}
