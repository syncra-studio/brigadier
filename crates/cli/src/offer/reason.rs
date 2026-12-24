//! What needed a setup card the user's own press put up, in words, from what its chat's log shows.

use brigadier_core::{archive, library, offer::Feature, session_dir, thread};
use serde_json::Value;
use std::path::Path;

/// One line on the newest step or note that needed it; empty where nothing tells, and the card
/// says what the feature does instead.
pub(super) fn needed(data: &Path, chat: &str, f: &Feature, target: &str, name: &str) -> String {
    let mut found = String::new();
    let _ = archive::each(&session_dir(data, chat), |item, _| {
        if let Some(why) = told(item, f.id, target, name) {
            found = why;
        }
    });
    found
}

fn told(item: &Value, feature: &str, target: &str, name: &str) -> Option<String> {
    let used = |surface: &str| thread::uses(item).filter(|u| u["surface"] == surface);
    let device = match target {
        "ios" => "an iPhone simulator",
        _ => "an Android emulator",
    };
    match feature {
        "computer" => {
            let used = used("computer")?;
            let app = app(used["rest"].as_str()?);
            Some(match (used["verb"].as_str()?, app.as_str()) {
                ("open", app) if !app.is_empty() => format!("An agent tried to open {app}."),
                ("read", app) if !app.is_empty() => format!("An agent tried to look at {app}."),
                _ => "An agent tried to use an app on this computer.".into(),
            })
        }
        "sim" if item["id"] == "other_sim" && item["target"] == target => {
            Some(format!("An agent ran {device} outside Brigadier."))
        }
        "sim" => used("sim").map(|_| format!("An agent tried to use {device}.")),
        "browser" | "browser-import" if item["id"] == "other_browser" => {
            let app = item["app"].as_str().filter(|a| !a.is_empty())?;
            Some(format!("An agent used {app} for a web page."))
        }
        "mcp" => (library::key(item["server"].as_str()?) == target)
            .then(|| format!("An agent tried to use {name}.")),
        _ => None,
    }
}

/// The app a `computer open|read` names: its words up to a page, a path or a flag.
fn app(rest: &str) -> String {
    let words = rest.split_whitespace().take_while(|w| {
        !w.contains("://") && !w.starts_with(['/', '~', '-', '>', '<', '$']) && !w.contains('=')
    });
    let app = words.collect::<Vec<_>>().join(" ");
    let app = app.trim_matches(['"', '\'', ')']);
    // A pid says nothing to the user.
    match app.bytes().all(|b| b.is_ascii_digit()) {
        true => String::new(),
        false => app.into(),
    }
}
