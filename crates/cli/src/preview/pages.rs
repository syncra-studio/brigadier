//! Where a preview answers, and whether a page is one of a session's previews.

use super::{Preview, all, group, valid_name};
use crate::sessions::servers;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

/// A session's preview record matching a local page's port.
pub(crate) struct Served {
    pub session: String,
    pub name: String,
    pub command: String,
    pub cwd: Option<PathBuf>,
}

/// Where it answers: its port, else the first local address its log printed, either only while a
/// process of its own listens there.
pub(super) fn url(p: &Preview) -> Option<String> {
    let log = fs::read(&p.log).unwrap_or_default();
    let printed = servers::addresses(&String::from_utf8_lossy(&log));
    let own = format!("http://localhost:{}", p.port);
    ([own].into_iter().chain(printed)).find(|u| {
        let origin = servers::origin(u);
        servers::answers(origin) && listens(p, port_of(origin))
    })
}

/// The port session `dir`'s preview `name` was given, live or not.
pub(crate) fn given(dir: &Path, name: &str) -> Option<u16> {
    super::read(&brigadier_core::background::tmp(dir).join(format!("previews/{name}.json")))
        .map(|p| p.port)
}

/// The port an origin is on: its own, else its scheme's.
fn port_of(origin: &str) -> u16 {
    (origin.rsplit_once(':'))
        .and_then(|(_, n)| n.parse::<u16>().ok())
        .unwrap_or(if origin.starts_with("https") { 443 } else { 80 })
}

/// Whether its group listens on `port`, and nothing else does: another server may hold the same
/// port on the other loopback, and a page there isn't its.
pub(super) fn listens(p: &Preview, port: u16) -> bool {
    // shortcut: Windows has no lsof; there its own port alone is trusted.
    if cfg!(windows) {
        return port == p.port;
    }
    let tcp = format!("-iTCP:{port}");
    let out = Command::new("lsof")
        .args(["-nP", "-t", "-a", &tcp, "-sTCP:LISTEN"])
        .output();
    let text = out.map_or(String::new(), |o| String::from_utf8_lossy(&o.stdout).into());
    let group = group(p);
    let pids: Vec<i32> = (text.lines().filter_map(|l| l.trim().parse().ok())).collect();
    !pids.is_empty() && (pids.iter()).all(|pid| group.iter().any(|g| g.pid == *pid))
}

/// The port of a page on this computer: localhost, 127.0.0.1 or [::1], by http or https.
fn local_port(url: &str) -> Option<u16> {
    let (scheme, rest) = url.split_once("://")?;
    let https = match scheme.to_ascii_lowercase().as_str() {
        "http" => false,
        "https" => true,
        _ => return None,
    };
    let authority = rest.split(['/', '?', '#']).next()?;
    let at = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    let (host, port) = match at.rsplit_once(':') {
        Some((h, p)) if !p.contains(']') => (h, Some(p)),
        _ => (at, None),
    };
    if !matches!(
        host.to_ascii_lowercase().as_str(),
        "localhost" | "127.0.0.1" | "[::1]"
    ) {
        return None;
    }
    port.map_or(Some(if https { 443 } else { 80 }), |p| p.parse().ok())
}

/// Whether `url` is a page of one of session `wid`'s own live previews, or of its same-project
/// lead's preview while `wid` holds the active turn on that preview: on this computer, on its own
/// port or one its log printed, one of its own processes listening there.
pub(crate) fn serves(data: &Path, wid: &str, url: &str) -> bool {
    let Some(port) = local_port(url) else {
        return false;
    };
    let matches_port = |p: &Preview| {
        let log = fs::read(&p.log).unwrap_or_default();
        let printed = servers::addresses(&String::from_utf8_lossy(&log));
        let on = p.port == port || printed.iter().any(|u| port_of(servers::origin(u)) == port);
        on && listens(p, port)
    };
    if all(data, wid).iter().any(|(_, p)| matches_port(p)) {
        return true;
    }
    super::share::lead_id(data, wid).is_some_and(|lead| {
        let lead_dir = brigadier_core::session_dir(data, &lead);
        all(data, &lead).iter().any(|(name, p)| {
            super::share::active_holder(data, &lead_dir, name, p).is_some_and(|(h, _)| h == wid)
                && matches_port(p)
        })
    })
}

/// Whether preview `p`'s own port or its log's printed addresses match `port`.
fn on_port(p: &Preview, port: u16) -> Option<bool> {
    if p.port == port {
        return Some(true);
    }
    let log = fs::read(&p.log).unwrap_or_default();
    let printed = servers::addresses(&String::from_utf8_lossy(&log));
    printed
        .iter()
        .any(|u| port_of(servers::origin(u)) == port)
        .then_some(false)
}

/// Finds `wid`'s or its lead `owner`'s live preview serving `url`'s port.
pub(crate) fn serving(data: &Path, wid: &str, owner: &str, url: &str) -> Option<Served> {
    let port = local_port(url)?;
    let origin = servers::origin(url);
    let mut best: Option<(bool, Served)> = None;
    for sid in std::iter::once(wid).chain((owner != wid).then_some(owner)) {
        for (name, p) in all(data, sid) {
            if !valid_name(&name) || p.command.trim().is_empty() || group(&p).is_empty() {
                continue;
            }
            let Some(exact) = on_port(&p, port) else {
                continue;
            };
            let ok = if cfg!(windows) {
                servers::answers(origin)
            } else {
                listens(&p, port)
            };
            if !ok {
                continue;
            }
            let item = Served {
                session: sid.into(),
                name,
                command: p.command,
                cwd: p.cwd,
            };
            if exact {
                return Some(item);
            }
            if best.is_none() {
                best = Some((false, item));
            }
        }
    }
    best.map(|(_, s)| s)
}

/// Finds `wid`'s or its lead `owner`'s preview record on disk whose port or log matches `url`,
/// live or not: fallback for older boards created before frames remembered their own server.
pub(crate) fn recorded(data: &Path, wid: &str, owner: &str, url: &str) -> Option<Served> {
    let port = local_port(url)?;
    let mut best: Option<Served> = None;
    for sid in std::iter::once(wid).chain((owner != wid).then_some(owner)) {
        for (name, p) in all(data, sid) {
            if !valid_name(&name) || p.command.trim().is_empty() {
                continue;
            }
            let Some(exact) = on_port(&p, port) else {
                continue;
            };
            let item = Served {
                session: sid.into(),
                name,
                command: p.command,
                cwd: p.cwd,
            };
            if exact {
                return Some(item);
            }
            if best.is_none() {
                best = Some(item);
            }
        }
    }
    best
}
