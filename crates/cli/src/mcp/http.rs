//! MCP's Streamable HTTP transport, one POST at a time.

use serde_json::{Map, Value};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

/// A server's refusal of what it was sent with; a library one's sign-in is retried once on it.
pub(super) const REFUSED: &str = "it needs a sign-in that only its own agent holds";
pub(super) const SIGN_IN: &str = " needs sign-in: ";

/// One Streamable HTTP POST through the system's curl (its TLS; no client of our own): the answers
/// in its JSON or event-stream body, its session id kept.
fn post(
    url: &str,
    headers: Option<&Path>,
    session: &mut Option<String>,
    msg: &Value,
    wait: Duration,
    stateless: Option<&Value>,
) -> Result<Vec<Value>, String> {
    let mut c = brigadier_frames::spawn::windowless(brigadier_frames::curl());
    c.args([
        "-sS",
        "--suppress-connect-headers",
        "-X",
        "POST",
        "-D",
        "-",
        "--max-time",
        &wait.as_secs().to_string(),
    ])
    .args([
        "-H",
        "Content-Type: application/json",
        "-H",
        "Accept: application/json, text/event-stream",
    ])
    .args(["--data-binary", "@-"]);
    if let Some(h) = headers {
        c.args(["-H".into(), format!("@{}", h.display())]);
    }
    if let Some(s) = session.as_ref() {
        c.args(["-H".into(), format!("Mcp-Session-Id: {s}")]);
    }
    // The revision's headers: its version, the method, the tool or resource it names, and each argument
    // its schema marks with `x-mcp-header` (2026-07-28 Streamable HTTP).
    if let Some(schema) = stateless {
        let method = msg["method"].as_str().unwrap_or("");
        c.args([
            "-H".into(),
            format!("MCP-Protocol-Version: {}", super::STATELESS),
        ]);
        c.args(["-H".into(), format!("Mcp-Method: {method}")]);
        let named = match method {
            "tools/call" => &msg["params"]["name"],
            "resources/read" => &msg["params"]["uri"],
            _ => &Value::Null,
        };
        if let Some(name) = named.as_str() {
            c.args(["-H".into(), format!("Mcp-Name: {}", field(name))]);
            let mut mirrored = vec![];
            mirror(schema, &msg["params"]["arguments"], &mut mirrored);
            for h in mirrored {
                c.args(["-H".into(), h]);
            }
        }
    }
    let mut child = (c
        .arg(url)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn())
    .map_err(|e| e.to_string())?;
    let _ = child
        .stdin
        .take()
        .unwrap()
        .write_all(msg.to_string().as_bytes());
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    // Past any interim `100 Continue` head.
    let mut rest = text.as_str();
    let (head, body) = loop {
        let (head, body) = rest.split_once("\r\n\r\n").unwrap_or((rest, ""));
        match head.starts_with("HTTP/1.1 100") {
            true => rest = body,
            false => break (head, body),
        }
    };
    let status: u16 = head
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    if status == 401 || status == 403 {
        return Err(REFUSED.into());
    }
    if status >= 400 {
        return Err(format!(
            "HTTP {status}: {}",
            body.chars().take(300).collect::<String>()
        ));
    }
    for line in head.lines() {
        if let Some((k, v)) = line.split_once(':')
            && k.eq_ignore_ascii_case("mcp-session-id")
        {
            *session = Some(v.trim().to_string());
        }
    }
    let data = body.lines().filter_map(|l| l.strip_prefix("data:"));
    let found: Vec<Value> = match serde_json::from_str::<Value>(body.trim()) {
        Ok(Value::Array(all)) => all,
        Ok(v) => vec![v],
        Err(_) => data
            .filter_map(|d| serde_json::from_str(d.trim()).ok())
            .collect(),
    };
    Ok(found)
}

/// A header value as the revision takes it: plain ASCII as it is, else its UTF-8 in base64.
fn field(v: &str) -> String {
    let plain = v.bytes().all(|b| b == b' ' || b.is_ascii_graphic());
    match plain && v.trim() == v && !v.starts_with("=?base64?") {
        true => v.to_string(),
        false => format!("=?base64?{}?=", brigadier_frames::base64(v.as_bytes())),
    }
}

/// `Mcp-Param-<name>` for each argument whose schema property, through `properties` only, names
/// a header; an absent or null one has none.
// shortcut: a tool whose annotations break the rules isn't dropped from its list; upgrade if one appears.
fn mirror(schema: &Value, args: &Value, out: &mut Vec<String>) {
    for (k, p) in schema["properties"].as_object().into_iter().flatten() {
        let v = &args[k];
        let text = match v {
            Value::String(s) => Some(s.clone()),
            Value::Bool(_) | Value::Number(_) => Some(v.to_string()),
            _ => None,
        };
        if let (Some(name), Some(text)) = (p["x-mcp-header"].as_str(), text) {
            out.push(format!("Mcp-Param-{name}: {}", field(&text)));
        }
        if v.is_object() {
            mirror(p, v, out);
        }
    }
}

/// One POST; a library server's (`signed`: its data folder, key and the Authorization last sent)
/// with its current key or token each time, so a sign-out or sign-in holds at once, and on a
/// refusal one refresh by the daemon and one retry [D417].
pub(super) fn send(
    url: &str,
    headers: &Option<PathBuf>,
    session: &mut Option<String>,
    signed: &mut Option<(PathBuf, String, Option<String>)>,
    msg: &Value,
    wait: Duration,
    stateless: Option<&Value>,
) -> Result<Vec<Value>, String> {
    // A server re-added at another address: its credentials never go to the old one.
    let reach = |data: &PathBuf, key: &str, stale: Option<&str>| {
        let (now, h, title) = crate::signin::reach(data, key, stale)?;
        match now == url {
            true => Ok((h, title)),
            false => Err("its address changed; call it again".to_string()),
        }
    };
    if let Some((data, key, used)) = signed.as_mut() {
        renew(headers, used, &reach(data, key, None)?.0)?;
    }
    let r = post(url, headers.as_deref(), session, msg, wait, stateless);
    let refused = r.as_ref().is_err_and(|e| e == REFUSED);
    let Some((data, key, used)) = signed.as_mut().filter(|_| refused) else {
        return r;
    };
    let (h, title) = reach(data, key, used.as_deref())?;
    renew(headers, used, &h)?;
    post(url, headers.as_deref(), session, msg, wait, stateless).map_err(|e| match e == REFUSED {
        true => {
            format!("{title}{SIGN_IN}`brigadier offer mcp \"{title}\" --why \"…\"` asks the user.")
        }
        false => e,
    })
}

/// Rewrites a library server's headers file when its Authorization changed.
fn renew(
    file: &Option<PathBuf>,
    used: &mut Option<String>,
    h: &Map<String, Value>,
) -> Result<(), String> {
    let now = h
        .get("Authorization")
        .and_then(Value::as_str)
        .map(String::from);
    if now != *used {
        if let Some(path) = file {
            std::fs::write(path, lines(h)).map_err(|e| e.to_string())?;
        }
        *used = now;
    }
    Ok(())
}

/// Headers as curl's `@file` takes them.
pub(super) fn lines(h: &Map<String, Value>) -> String {
    h.iter()
        .map(|(k, v)| format!("{k}: {}\n", v.as_str().unwrap_or("")))
        .collect()
}
