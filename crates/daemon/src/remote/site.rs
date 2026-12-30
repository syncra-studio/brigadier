//! The phone watches a local page in its tab on the computer (screen.rs). A mockup's page comes
//! as an attachment (files.rs). `run ["site", <session>, "open", <url>]` opens a local page in a
//! browser tab on the computer, answering its id for the phone to watch. Opening needs no Face ID
//! [D19, D20]; each opened tab goes into the device's Activity.

use super::allow::{Ctx, REFUSED};
use super::link;
use super::{STATE, State, lock, powers};
use brigadier_core::agent::{local_address, web_host};
use serde_json::{Value, json};
use std::net::IpAddr;
use std::path::PathBuf;
use std::thread;
use std::time::Instant;

/// A tab the phone opened on the computer, to watch there.
const PHONE_TAB: &str = "phone-";

/// A local development URL the phone opens in the desktop browser (shared/browser.ts).
fn local(url: &str) -> bool {
    local_address(url) || web_host(url).is_some_and(|host| host.ends_with(".test"))
}

/// `run ["site", <session>, "open", <url>]`: a local page, to open behind in a browser tab of the
/// session on the computer, which the phone watches there.
/// The checks pass here; `open_behind` opens it.
pub(super) fn open(cx: &Ctx, args: &[String]) -> Result<Vec<String>, &'static str> {
    let [_, owner, _, url] = args else {
        return Err(REFUSED);
    };
    cx.visible(owner)?;
    if !local(url) {
        return Err(REFUSED);
    }
    let mut n = [0u8; 8];
    getrandom::fill(&mut n).map_err(|_| REFUSED)?;
    let tab = format!("{PHONE_TAB}{:016x}", u64::from_le_bytes(n));
    Ok(["tabs", owner, "open", &tab, "browser", url, "--behind"]
        .map(String::from)
        .into())
}

/// Opens the tab `open` checked off `STATE`, as the session's lock it waits on may be an archive's for a
/// while, then answers request `re` on stream `id`, if it is still the one signed in at `signed`.
pub(super) struct Behind {
    pub data: PathBuf,
    pub device: String,
    pub id: u32,
    pub signed: Instant,
    pub re: Value,
}

pub(super) fn open_behind(at: Behind, args: Vec<String>, argv: Vec<String>) {
    thread::spawn(move || {
        let answer = match brigadier::run(&at.data, &argv) {
            Ok(done) => {
                powers::log(&at.data, &at.device, "site", &args);
                // A page already open keeps its own tab, not the id asked for: answer the one it's in.
                let tab = (done["tabs"].as_array().into_iter().flatten())
                    .find(|t| {
                        t["id"] == argv[3] || (t["kind"] == "browser" && t["target"] == argv[5])
                    })
                    .and_then(|t| t["id"].as_str())
                    .unwrap_or(&argv[3]);
                json!({"ok": done["ok"] == true, "tab": tab, "re": at.re})
            }
            Err(_) => {
                json!({"ok": false, "error": "Couldn't open it on the computer", "re": at.re})
            }
        };
        let mut s = lock(&STATE);
        // A stream id comes again after a restart: never answer another sign-in's request.
        if super::terminal::signed_in(&s, s.streams.get(&at.id)) == Some(at.signed) {
            let _ = link::reply(&mut s, at.id, &answer);
        }
    });
}

/// How this stream reaches the computer, and the relay's month, for the preview's line.
pub(super) fn shown(s: &State, id: u32) -> Value {
    let source = s.streams.get(&id).map_or("", |st| st.source.as_str());
    let via = match () {
        _ if source.starts_with("relay:") => "relay",
        _ if source.starts_with("direct:") || link_local(source) => "direct",
        _ if super::route::tailnet(source) => "tailscale",
        _ => "wifi",
    };
    json!({"via": via, "usage": s.relay.usage})
}

/// Whether a stream comes from a link-local address (`169.254.0.0/16`, `fe80::/10`): a cable
/// (USB, Thunderbolt) or a network with no router, so directly, not over Wi-Fi.
pub(super) fn link_local(source: &str) -> bool {
    let host = source.rsplit_once('%').map_or(source, |(ip, _)| ip);
    match host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .parse::<IpAddr>()
    {
        Ok(IpAddr::V4(v4)) => v4.is_link_local(),
        Ok(IpAddr::V6(v6)) => match v6.to_ipv4_mapped() {
            Some(v4) => v4.is_link_local(),
            None => v6.is_unicast_link_local(),
        },
        Err(_) => false,
    }
}
