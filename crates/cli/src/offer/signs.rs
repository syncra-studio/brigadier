//! The steps that sign in on another page: a code host's, a server's or an extension's.

use super::go::{At, Job};
use super::setup::{entry, held, said, server, waits, why};
use serde_json::{Value, json};
use std::io;
use std::sync::PoisonError;

/// The server a sign-in step is for.
pub(super) fn signs(job: &Job, id: &str) -> Option<Value> {
    let data = &job.card.data;
    match id {
        "mcp" => server(data, &job.target),
        _ => held(data, &entry(data, &job.target)?["installed"]),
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
        Some("cli") => At::Failed(crate::signin::ONLY_AGENTS.into()),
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
