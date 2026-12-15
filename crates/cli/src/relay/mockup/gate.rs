//! What a mockup must pass before the user sees it: the real app's components where there is an
//! app, and a page that drew. And whether a live option's server still answers.

use super::detect::App;
use crate::browser;
use crate::overnight::png;
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use brigadier_core::mockup::Viewport;
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

/// How long a live option's server has to answer.
const ALIVE: Duration = Duration::from_millis(1200);

/// Why a standalone page is refused where `app` has a UI kit of its own.
pub(super) fn standalone(app: &App) -> String {
    format!(
        "This project already has a UI kit ({}) in {}, so a standalone HTML mockup would not look like the app. Draw it with the real components instead:
1. Run `brigadier mockup setup`.
2. Start the app's dev server: `brigadier preview web -- '<its dev command>'`.
3. Build each option in the fixtures folder from the app's own components and theme.
4. Post each option's localhost URL with `brigadier mockup`.
Pass --standalone only when the user asked for a brand-new look that leaves this app's design behind.",
        app.kit,
        app.root.display()
    )
}

/// Takes `url`'s picture and checks it drew: the PNG, and warnings that don't block it.
pub(super) fn capture(url: &str, viewport: Viewport) -> Result<(Vec<u8>, Vec<String>), String> {
    let checked = browser::check(
        url,
        match viewport {
            Viewport::Desktop => "desktop",
            Viewport::Mobile => "mobile",
        },
    );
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

/// An http(s) address on this computer, taken apart: its scheme, host, port and path.
fn parts(raw: &str) -> Option<(String, String, u16, &str)> {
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

/// Whether the page at `url`, on this computer, still answers. Over https, only that its port does.
pub(super) fn alive(url: &str) -> bool {
    let Some((scheme, host, port, path)) = parts(url) else {
        return false;
    };
    // `localhost` is both loopbacks, and a dev server may listen on either alone.
    let at = (host.trim_matches(['[', ']']), port).to_socket_addrs();
    at.into_iter().flatten().any(|at| {
        let Ok(mut to) = TcpStream::connect_timeout(&at, ALIVE) else {
            return false;
        };
        scheme == "https" || head(&mut to, &host, port, path).is_some_and(answers)
    })
}

/// A page that's there, or a server that takes no HEAD.
fn answers(status: u16) -> bool {
    matches!(status, 200..=399 | 405)
}

/// The status a HEAD of `path` gets.
fn head(to: &mut TcpStream, host: &str, port: u16, path: &str) -> Option<u16> {
    let slash = if path.starts_with('/') { "" } else { "/" };
    to.set_write_timeout(Some(ALIVE)).ok()?;
    // A dev server gives an app's route its page only to one that takes HTML.
    write!(
        to,
        "HEAD {slash}{path} HTTP/1.1\r\nHost: {host}:{port}\r\nAccept: text/html,*/*\r\nConnection: close\r\n\r\n"
    )
    .ok()?;
    let until = Instant::now() + ALIVE;
    let mut said = Vec::new();
    // `HTTP/1.1 200`
    while said.len() < 12 {
        let left = until.checked_duration_since(Instant::now())?;
        to.set_read_timeout(Some(left.max(Duration::from_millis(1))))
            .ok()?;
        let mut some = [0; 64];
        match to.read(&mut some).ok()? {
            0 => return None,
            n => said.extend_from_slice(&some[..n]),
        }
    }
    let said = std::str::from_utf8(&said[..12]).ok()?;
    said.strip_prefix("HTTP/1.")?.get(2..)?.parse().ok()
}
