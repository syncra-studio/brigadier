//! The steps that sign in on another page: a code host's, a server's or an extension's.

use super::go::{At, Job};
use super::setup::{entry, no, said, server, waits, why};
use brigadier_core::{self as core, library};
use serde_json::{Value, json};
use std::io;
use std::sync::PoisonError;

/// The server a sign-in step is for.
pub(super) fn signs(job: &Job, id: &str) -> Option<Value> {
    let data = &job.card.data;
    match id {
        "mcp" => server(data, &job.target),
        _ => {
            let key = entry(data, &job.target)?["installed"].clone();
            library::items(data).into_iter().find(|i| i["key"] == key)
        }
    }
}

pub(super) fn connects(f: &Value, acted: bool) -> At {
    let label = f["label"].as_str().unwrap_or("");
    let setup = &f["setup"];
    if f["logins"].as_array().is_some_and(|l| !l.is_empty()) {
        return At::Done;
    }
    if f["cli"] != true {
        let cli = f["cli_name"].as_str().unwrap_or("");
        return waits(
            &format!("Install {label}'s own tool, {cli}. This goes on by itself."),
            "url",
            f["docs"].as_str().unwrap_or(""),
            &format!("Get {cli}"),
        );
    }
    if setup["running"] == true {
        let mut at = json!({"state": "running"});
        if let (Some(code), Some(page)) =
            (setup["device_code"].as_str(), setup["code_page"].as_str())
        {
            at = json!({
                "state": "waiting",
                "detail": format!("Type this code on {label}'s page."),
                "code": code,
                "open": {"kind": "url", "target": page, "label": format!("Open {label}")},
            });
        }
        return At::Going(at);
    }
    let bad = setup["code"].as_i64().is_some_and(|c| c != 0) || !setup["signal"].is_null();
    match acted && bad {
        true => At::Failed(
            setup["reason"]
                .as_str()
                .unwrap_or("The sign-in didn't finish.")
                .into(),
        ),
        false => At::Todo,
    }
}

pub(super) fn signed(job: &Job, item: &Value, acted: bool) -> At {
    let data = job.card.data.as_path();
    let live = job
        .live
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone();
    let page = |detail: &str| match live["url"].as_str() {
        Some(url) => At::Going(json!({
            "state": "waiting",
            "detail": detail,
            "code": live["code"],
            "open": {"kind": "url", "target": url, "label": "Open the sign-in page"},
        })),
        None => At::Unsure,
    };
    match item["sign_in"].as_str() {
        None => At::Done,
        Some("cli") => {
            let through = crate::mcp::through::page(data, item);
            // Said once only, as the page closes the run that failed: kept for the next look.
            if acted && through["failed"].is_string() {
                let mut live = job.live.lock().unwrap_or_else(PoisonError::into_inner);
                live["error"] = through["failed"].clone();
            }
            let failed = through["failed"].as_str().or(live["error"].as_str());
            match (through["through"].is_string(), failed) {
                (true, _) => At::Done,
                (_, Some(e)) if acted => At::Failed(e.into()),
                _ if !acted => At::Todo,
                _ if live["url"].is_string() => {
                    page("Sign in on that page. This goes on by itself.")
                }
                _ => At::Going(
                    json!({"state": "waiting", "detail": "Sign in on the page that opened."}),
                ),
            }
        }
        _ if crate::signin::signed_in(data, item["key"].as_str().unwrap_or("")) => At::Done,
        _ if !acted => At::Todo,
        _ => match live["error"].as_str() {
            Some(e) => At::Failed(e.into()),
            None => page("Sign in on that page. This goes on by itself."),
        },
    }
}

pub(super) fn sign_in(job: &Job, item: &Value) -> io::Result<Value> {
    let data = job.card.data.clone();
    let key = item["key"].as_str().unwrap_or("").to_string();
    let live = |v: Value| *job.live.lock().unwrap_or_else(PoisonError::into_inner) = v;
    if item["sign_in"] == "cli" {
        let steps = crate::mcp::through::steps(item);
        let own = core::load(&data, &job.card.chat)?.backend;
        let here = || steps.iter().filter(|s| s["here"] == true);
        let by = (here()
            .find(|s| s["agent"] == own.as_str())
            .or_else(|| here().next()))
        .and_then(|s| s["agent"].as_str())
        .ok_or_else(|| no("None of your agents can sign in to it."))?;
        let r = said(crate::mcp::through::sign_in(&data, item, by))?;
        live(json!({"url": r["open"], "agent": by}));
        return Ok(Value::Null);
    }
    let r = said(Ok(crate::signin::run(&data, &["signin", &key])))?;
    live(json!({"url": r["url"], "code": r["code"]}));
    let (heard, wait) = (job.live.clone(), key.clone());
    std::thread::spawn(move || {
        let r = crate::signin::run(&data, &["wait", &wait]);
        if r["ok"] != true {
            heard.lock().unwrap_or_else(PoisonError::into_inner)["error"] = why(&r["error"]).into();
        }
    });
    Ok(json!({"key": key}))
}
