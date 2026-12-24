//! What a page must pass before the user sees it: it loads, its script runs and it draws.

use crate::browser;
use crate::overnight::png;
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use serde_json::{Value, json};

/// A design a page names, and how tall it is.
pub(super) struct Named {
    pub name: String,
    pub h: f64,
}

/// Takes `url`'s picture and checks it drew: the PNG, and warnings that don't block it. A page
/// just edited may be between two loads, so a failure is looked at once more.
pub(super) fn capture(url: &str, mobile: bool) -> Result<(Vec<u8>, Vec<String>), String> {
    again(url, &size(mobile))
}

/// The same, of the page laid out `width` CSS pixels wide.
pub(super) fn capture_at(url: &str, width: f64) -> Result<Vec<u8>, String> {
    Ok(again(url, &json!(width.round()))?.0)
}

/// The same, as `cmd`'s `tried` says: at a width, after clicks and keys.
pub(super) fn capture_as(url: &str, how: &Value) -> Result<(Vec<u8>, Vec<String>), String> {
    again(url, how)
}

fn size(mobile: bool) -> Value {
    json!(if mobile { "mobile" } else { "desktop" })
}

fn again(url: &str, viewport: &Value) -> Result<(Vec<u8>, Vec<String>), String> {
    captured(url, viewport).or_else(|_| {
        std::thread::sleep(std::time::Duration::from_millis(1200));
        captured(url, viewport)
    })
}

/// The designs a packed page names, in its order. Err: why the page itself doesn't work.
pub(super) fn named(url: &str, mobile: bool) -> Result<Vec<Named>, String> {
    let checked = checked(url, &size(mobile))?;
    let of = |d: &Value| Named {
        name: d["name"].as_str().unwrap_or("").trim().into(),
        h: d["h"].as_f64().unwrap_or(0.0),
    };
    Ok((checked["designs"].as_array().into_iter().flatten())
        .map(of)
        .collect())
}

fn list(checked: &Value, k: &str) -> Vec<String> {
    (checked[k].as_array().into_iter().flatten())
        .filter_map(|v| v.as_str().map(String::from))
        .collect()
}

/// The app's own check of a page. Err: it couldn't be opened, or is broken.
fn checked(url: &str, viewport: &Value) -> Result<Value, String> {
    let checked = browser::check(url, viewport.clone());
    if checked["result"] == "failed" {
        let why = checked["message"].as_str().unwrap_or("no reason given");
        return Err(format!("it could not be rendered: {why}"));
    }
    let fatal = list(&checked, "fatal");
    match fatal.is_empty() {
        true => Ok(checked),
        false => Err(format!("the page is broken: {}", fatal.join("; "))),
    }
}

fn captured(url: &str, viewport: &Value) -> Result<(Vec<u8>, Vec<String>), String> {
    let checked = checked(url, viewport)?;
    let warnings = list(&checked, "errors");
    let png = (checked["png"].as_str().filter(|s| !s.is_empty()))
        .and_then(|b64| B64.decode(b64).ok())
        .ok_or("no picture of the page came back")?;
    drawn(&png).map_err(|e| format!("{e}. {}", warnings.join("; ")))?;
    Ok((png, warnings))
}

/// Refuses a PNG that can't be read or is one color all over; lets valid ones too large to unpack through.
pub(super) fn drawn(bytes: &[u8]) -> Result<(), String> {
    let check = png::inspect(bytes);
    if check.too_large || (check.valid && !check.solid) {
        return Ok(());
    }
    let why = check.reason.unwrap_or("it is one color".into());
    Err(format!("its picture shows nothing: {why}"))
}

/// An http(s) address on this computer, taken apart: its scheme, host, port and path.
pub(super) fn parts(raw: &str) -> Option<(String, String, u16, &str)> {
    if raw.contains(['\\', ' ']) || raw.contains(char::is_control) {
        return None;
    }
    let (scheme, rest) = raw.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    let default = match scheme.as_str() {
        "http" => 80,
        "https" => 443,
        _ => return None,
    };
    let (authority, path) = rest.split_at(rest.find(['/', '?', '#']).unwrap_or(rest.len()));
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) if !p.ends_with(']') => (h, p.parse().ok().filter(|&n| n > 0)?),
        _ => (authority, default),
    };
    let host = host.to_ascii_lowercase();
    matches!(host.as_str(), "localhost" | "127.0.0.1" | "[::1]").then_some((
        scheme,
        host,
        port,
        path.split('#').next().unwrap_or(""),
    ))
}

/// Whether `raw` is an http(s) address on this computer: localhost, 127.0.0.1 or [::1], any port.
pub(super) fn loopback(raw: &str) -> bool {
    parts(raw).is_some()
}
