//! The helper’s JSON replies and events.

use serde_json::{Value, json};
use std::io::Write;

pub(super) fn line(v: &Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{v}");
    let _ = out.flush();
}

pub(super) fn reply(req: &Value, done: Result<Value, String>) {
    let mut body = match done {
        Ok(mut body) => {
            body["ok"] = true.into();
            body
        }
        Err(e) => json!({"ok": false, "error": e}),
    };
    if req["id"].is_null() {
        if req["view"].is_string() && (body["ok"] == false || req["confirm"] == true) {
            body["ev"] = "input".into();
            body["view"] = req["view"].clone();
            body["op"] = req["op"].clone();
            line(&body);
        }
    } else {
        body["id"] = req["id"].clone();
        line(&body);
    }
}
