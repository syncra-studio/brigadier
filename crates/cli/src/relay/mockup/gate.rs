//! What a mockup must pass before the user sees it: the real app's components where there is an
//! app, and a page that drew.

use super::detect::App;
use crate::browser;
use crate::overnight::png;
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use std::fs;
use std::path::Path;

/// Why a standalone page is refused where `app` has a UI kit of its own.
pub(super) fn standalone(app: &App) -> String {
    format!(
        "This project already has a UI kit ({}) in {}, so a standalone HTML mockup would not look like the app. Draw it with the real components instead:
1. Run `brigadier mockup setup`.
2. Start the app's dev server: `brigadier preview web -- '<its dev command>'`.
3. Build your page in the fixtures folder from the app's own components and theme.
4. Show its localhost address with `brigadier mockup page`.",
        app.kit,
        app.root.display()
    )
}

/// Takes `url`'s picture and checks it drew: the PNG, and warnings that don't block it. A page
/// just edited may be between two loads, so a failure is looked at once more.
pub(super) fn capture(url: &str, mobile: bool) -> Result<(Vec<u8>, Vec<String>), String> {
    captured(url, mobile).or_else(|_| {
        std::thread::sleep(std::time::Duration::from_millis(1200));
        captured(url, mobile)
    })
}

fn captured(url: &str, mobile: bool) -> Result<(Vec<u8>, Vec<String>), String> {
    let checked = browser::check(url, if mobile { "mobile" } else { "desktop" });
    if checked["result"] == "failed" {
        let why = checked["message"].as_str().unwrap_or("no reason given");
        return Err(format!("it could not be rendered: {why}"));
    }
    let list = |k: &str| -> Vec<String> {
        (checked[k].as_array().into_iter().flatten())
            .filter_map(|v| v.as_str().map(String::from))
            .collect()
    };
    let warnings = list("errors");
    let fatal = list("fatal");
    if !fatal.is_empty() {
        return Err(format!("the page is broken: {}", fatal.join("; ")));
    }
    // An app from before `fatal` says only whether it drew.
    if checked["fatal"].is_null() && checked["ok"] != true {
        return Err(format!("the page drew nothing. {}", warnings.join("; ")));
    }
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

/// Refuses an HTML file on disk that still holds Brigadier's starter placeholders.
pub(super) fn placeholders(path: Option<&str>) -> Result<(), String> {
    if let Some(html) = path
        .filter(|p| {
            Path::new(p)
                .extension()
                .is_some_and(|e| e == "html" || e == "htm")
        })
        .and_then(|p| fs::read_to_string(p).ok())
        && (html.contains("<p>Planning its sections…</p>") || html.contains("<p>Drawn next</p>"))
    {
        return Err("its page still shows starter placeholders".into());
    }
    Ok(())
}

/// Refuses a PNG that can't be read, is one color all over, or is nearly empty (>= 99.5% one color).
pub(super) fn ready_png(bytes: &[u8]) -> Result<(), String> {
    drawn(bytes)?;
    let check = png::inspect(bytes);
    if !check.too_large && check.blank {
        return Err("its picture is nearly empty".into());
    }
    Ok(())
}

/// The stricter gate for a ready page: refuses starter placeholders left on disk, uncaught script
/// throws, or a nearly empty viewport (>= 99.5% one color).
pub(super) fn ready(
    url: &str,
    mobile: bool,
    path: Option<&str>,
) -> Result<(Vec<u8>, Vec<String>), String> {
    placeholders(path)?;
    let (png, warnings) = capture(url, mobile)?;
    if let Some(w) = warnings
        .iter()
        .find(|w| w.starts_with("Uncaught ") && !w.starts_with("Uncaught (in promise)"))
    {
        return Err(format!("its script threw as it loaded: {w}"));
    }
    ready_png(&png)?;
    Ok((png, warnings))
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
