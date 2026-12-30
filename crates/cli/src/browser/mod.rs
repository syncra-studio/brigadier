//! The app's browser data commands. Agent actions use separate verbs [D515, D516, D519].

mod certs;
mod dates;
mod history;
mod hub;
mod imports;
mod library;
pub mod passkeys;
mod permissions;
pub(crate) mod profiles;
mod search_engines;
mod store;
pub(crate) mod vault;

use brigadier_core as core;
use serde_json::Value;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::{fs, io};
use store::Store;

pub use hub::kept_pdf;
pub(crate) use hub::{HELP, check, context::on_screen, handoff, who};
pub use hub::{
    agent, gone, leave, page, paused, rewound, row_seen, screen, turn_ended, unless_acting,
};
pub(crate) use imports::imported;

const USAGE: &str = "usage: brigadier browser <session|-> profiles list|create|rename|recolour|move|make-default|delete-mark|forget|session-pick|tab-pick|resolve ... [--json]\n       brigadier browser <session|-> imports sources|origins|read|place|safari-zip|passwords-file | history suggest|sites|top|pin|unpin|record|icon|stats|clear|pages|forget|bookmarks|bookmarked|bookmark|unbookmark | credentials list|view|save|delete|revoke|revoke-all | certs trust|clear | permissions list|set|import|clear | search-engines list|pick ID | dates record|since|clear | downloads record JSON|list|remove ID [--profile ID] [--json]";

/// Opens `url` in a quick look over chat `session` in the app's window; false with none open.
pub(crate) fn peek(url: &str, session: &str) -> bool {
    let push = serde_json::json!({"peek": url, "session": session}).to_string();
    hub::page_for(session).is_some_and(|(_, out)| out.send(push).is_ok())
}

/// Holds a profile through a project pick, in the same lock order as removing the profile.
pub(crate) fn hold_profile(data: &Path, id: &str) -> io::Result<fs::File> {
    let lock = core::projects::lock(&data.join("browser"), "profiles.lock")?;
    profiles::Places::read(data)?.known(id)?;
    Ok(lock)
}

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    // The agents' side: the page's answer to a call, the user's takeover and Continue, and a
    // sign-in that may stop the agent (hub.rs).
    if args.get(1).is_some_and(|a| a == "answer")
        || (args.get(2)).is_some_and(|a| a == "paused" || a == "sign-in")
    {
        return hub::run(data, args);
    }
    for flag in ["--profile", "--tab", "--hue"] {
        if args
            .iter()
            .enumerate()
            .any(|(i, a)| a == flag && args.get(i + 1).is_none_or(|v| v.starts_with("--")))
        {
            return Err(io::Error::other(format!("Expected a value for {flag}")));
        }
    }
    let session = crate::arg(args, 1)?;
    if session != "-" && session != crate::HOME_DRAFT {
        core::check_id(session)?;
    }
    let area = crate::arg(args, 2)?;
    if ![
        "profiles",
        "imports",
        "history",
        "credentials",
        "certs",
        "permissions",
        "search-engines",
        "dates",
        "downloads",
    ]
    .contains(&area)
    {
        return Err(io::Error::other(USAGE));
    }
    let root = data.join("browser");
    if area == "credentials" {
        fs::create_dir_all(&root)?;
        #[cfg(unix)]
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700))?;
        return vault::run(data, session, &args[3..]);
    }
    // Hold profiles.lock only for browser-profiles.json mutations and brief profile resolution;
    // never block history, imports, Keychain prompts, site-storage copies, certs, permissions or dates.
    let profile = {
        let _one = core::projects::lock(&root, "profiles.lock")?;
        #[cfg(unix)]
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700))?;
        let mut places = profiles::Places::read(data)?;
        if area == "profiles" {
            return places.run(data, session, &args[3..]);
        }
        let profile = match crate::flag(args, "--profile") {
            Some(id) => {
                places.known(id)?;
                id.to_string()
            }
            None => places.resolve(data, session, crate::flag(args, "--tab"))?,
        };
        places.known(&profile)?;
        profile
    };
    let folder = root.join(&profile);
    fs::create_dir_all(&folder)?;
    let args = &args[3..];
    if area == "certs" {
        return certs::run(&folder, args);
    }
    if area == "permissions" {
        return permissions::run(&folder, args);
    }
    if area == "search-engines" {
        return search_engines::run(&folder, args);
    }
    if area == "imports" {
        return imports::run(data, &profile, args);
    }
    if area == "history" {
        return history::run(&Store::open(&folder.join("browser.sqlite"))?, args);
    }
    if area == "downloads" {
        let store = Store::open(&folder.join("browser.sqlite"))?;
        match crate::arg(args, 0)? {
            "record" => store.record_download(crate::arg(args, 1)?)?,
            "remove" => store.remove_download(crate::arg(args, 1)?)?,
            "list" => {
                return Ok(serde_json::json!({"ok": true, "downloads": store.all_downloads()?}));
            }
            _ => return Err(io::Error::other(USAGE)),
        }
        return Ok(serde_json::json!({"ok": true}));
    }
    dates::run(&Store::open(&folder.join("browser.sqlite"))?, args)
}

fn web_address(url: &str) -> io::Result<()> {
    crate::tabs::target::check_target("browser", Some(url))
}

fn now() -> i64 {
    brigadier_frames::log::now_ms() as i64
}
