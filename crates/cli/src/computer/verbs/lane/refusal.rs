//! A browser tool's refusal: its shape, the point a covered click aimed at, and its words.

use super::super::Sess;
use serde_json::{Value, json};

/// The driver's refusal in a result, either shape: `status` with the refusal, or the helper's
/// `effect` with its code and words, which drops the detail.
pub(super) fn refusal(done: &Value) -> Option<Value> {
    if done["status"] == "refused" {
        return Some(done["refusal"].clone());
    }
    let message = done["summary"].as_str().unwrap_or("");
    let covered = message.contains("another element covers it");
    (done["effect"] == "refused").then(|| {
        json!({"code": done["error"]["code"], "message": message,
            "detail": {"hit_test": if covered { "covered" } else { "" }}})
    })
}

/// The point a refused click was aimed at when something covered it, from the driver's words:
/// "the ref's trusted input point (250, 275) does not hit…".
pub(super) fn covered_at(r: &Value) -> Option<(f64, f64)> {
    if r["detail"]["hit_test"] != "covered" {
        return None;
    }
    if let (Some(x), Some(y)) = (r["detail"]["x"].as_f64(), r["detail"]["y"].as_f64()) {
        return Some((x, y));
    }
    let m = r["message"].as_str()?;
    let (x, y) = m
        .split_once("point (")?
        .1
        .split_once(')')?
        .0
        .split_once(", ")?;
    Some((x.parse().ok()?, y.parse().ok()?))
}

/// A browser refusal in plain words, with what to do next.
pub(super) fn why(s: &Sess, r: &Value) -> String {
    let (code, message) = (
        r["code"].as_str().unwrap_or(""),
        r["message"].as_str().unwrap_or(""),
    );
    match code {
        "browser_requires_setup"
            if r["detail"]["reason"] == "embedded_application_endpoint_closed" =>
        {
            #[cfg(not(windows))]
            let again = format!("open -a \"{}\" --args --remote-debugging-port=0", s.app);
            #[cfg(windows)]
            let again = format!("\"{}\" --remote-debugging-port=0", s.app);
            format!(
                "{} wasn't started with --remote-debugging-port=0, so its page can't be reached in the background. Ask the user to quit it and reopen it with that flag: {again}",
                s.app
            )
        }
        "browser_ref_stale" | "browser_binding_stale" | "browser_tab_not_found" => {
            "The page changed since your read: read it again.".into()
        }
        // Typing that stopped part way left some of it in the field: never said as not sent.
        "browser_input_incomplete" if r["detail"]["delivered_chars"].as_u64() != Some(0) => {
            format!("Sent, but {message}. Read the field before anything else.")
        }
        _ if r["detail"]["hit_test"] == "covered" => {
            "Something on the page covers it, such as a dialog: read again and answer that first."
                .into()
        }
        _ if !r["detail"]["dialog"].is_null() => alert(&r["detail"]["dialog"]),
        _ => format!("{}'s page refused ({code}): {message}", s.app),
    }
}

pub(super) fn alert(d: &Value) -> String {
    format!(
        "The page's own {} \"{}\" is open, which computer use can't answer: ask the user to.",
        d["type"].as_str().unwrap_or("dialog"),
        d["message"].as_str().unwrap_or("")
    )
}
