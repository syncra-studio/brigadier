//! Computer use in the user's own browsers: a note in the chat, once, that Brigadier's browser is
//! the better place for web pages [D2032]; and on Windows, what a launch hands an app.

#[cfg(windows)]
use super::apps::windows_policy::Launch;
use super::lock;
#[cfg(windows)]
use serde_json::Value;
use serde_json::json;
use std::collections::HashSet;
use std::path::Path;
use std::sync::{LazyLock, Mutex};

/// Refuses opening or reading another browser while agents browse in Brigadier's (Settings ›
/// Browser), unless the user named it: `--asked` quotes their own words, written in this session
/// or in the chat it works under. A lead's words to its worker aren't theirs.
pub(super) fn elsewhere(data: &Path, me: &str, w: &super::Words) -> Option<String> {
    use brigadier_core::adapters::guard::asked;
    let app: Vec<&str> = (w.rest.iter().copied())
        .take_while(|r| !r.contains("://") && !r.starts_with(['/', '~']))
        .collect();
    let app = app.join(" ");
    if !(matches!(w.verb, "open" | "read")
        && named(&app)
        && crate::settings::get(data, "agent_browser") == "brigadier")
    {
        return None;
    }
    let (chat, _) = crate::workers::place(data, me);
    let theirs = |q: &str| {
        [me, &chat]
            .iter()
            .any(|id| asked::user_asked(&brigadier_core::session_dir(data, id), q))
    };
    let tried = match w.values.get("--asked") {
        Some(q) if theirs(q) => return None,
        Some(_) => asked::NOT_QUOTED,
        None => "",
    };
    Some(format!(
        "Refused: {tried}{app} is another browser, and Settings › Browser has agents browse in Brigadier's. Use `brigadier browser` for web pages, and its `resize <device>` for a phone or tablet size. Only if the user asked for that browser, add --asked and, {}.",
        asked::QUOTE
    ))
}

/// `kept` (a lead's `args` without `--asked`) with the `--asked` it had put back past the verb,
/// wherever it stood, for `elsewhere`.
pub(crate) fn asked_back(args: &[String], mut kept: Vec<String>) -> Vec<String> {
    let at = (args.iter().take_while(|a| *a != "--")).position(|a| a == "--asked");
    let end = kept.len().min(2);
    kept.splice(
        end..end,
        at.into_iter()
            .flat_map(|i| args[i..].iter().take(2).cloned()),
    );
    kept
}

/// Whether `app` is a browser by its name.
// shortcut: browsers by name; an address bar also tells one, once a read has seen it.
pub(super) fn named(app: &str) -> bool {
    const BROWSERS: [&str; 13] = [
        "chrome", "chromium", "safari", "firefox", "edge", "msedge", "brave", "arc", "dia",
        "opera", "vivaldi", "helium", "zen",
    ];
    (app.to_lowercase().split(|c: char| !c.is_alphanumeric())).any(|w| BROWSERS.contains(&w))
}

/// Notes the chat of `me` the first time computer use acts in a browser app, one by its name or
/// whose window has an address bar, once ever, with what's off: agents don't use Brigadier's
/// browser, or they do and no sign-in came over yet. Never waits.
pub(super) fn browser_note(data: &Path, me: &str, app: &str, address: bool) {
    if !(named(app) || address) {
        return;
    }
    // Told once on this computer, the user imported sign-ins already, or said Not now: no note.
    let told = data.join("computer").join("browser-hint");
    let imports = std::fs::read(data.join("browser").join("browser-imports.json"));
    let imports: serde_json::Value = (imports.ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let full = |k: &str| imports[k].as_object().is_some_and(|m| !m.is_empty());
    let has = imports["noticed"] == true || full("sources") || full("browsers");
    let feature = match crate::settings::get(data, "agent_browser") == "brigadier" {
        true if has => return,
        true => "browser-import",
        false => "browser",
    };
    if told.exists() || brigadier_core::offer::declined(data, feature) {
        return;
    }
    let (chat, _) = crate::workers::place(data, me);
    static TOLD: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);
    if !lock(&TOLD).insert(chat.clone()) {
        return;
    }
    // The thread draws it once by its id, a daemon's restart writing it again included.
    let note = json!({"op": "note", "data": {"event": "account", "id": "other_browser", "feature": feature, "app": app}});
    let data = data.to_path_buf();
    std::thread::spawn(move || {
        // Unwritten, the next action tries again.
        match crate::owner::call(&data, &chat, note).is_ok_and(|r| r["ok"] == true) {
            true => drop(std::fs::write(told, "")),
            false => drop(lock(&TOLD).remove(&chat)),
        }
    });
}

#[cfg(windows)]
pub(super) fn launch_args(data: &Path, app: &Launch, target: Option<&str>) -> Result<Value, Value> {
    use super::apps::windows_policy::{absolute_exe, exe_name};
    use super::refuse;
    use super::still::check_path;
    use brigadier_frames::canonical;

    let mut args = json!({"launch_path": app.launch_path});
    let Some(target) = target else {
        return Ok(args);
    };
    let exe = exe_name(&app.path);
    let lower = target.to_ascii_lowercase();
    let path = Path::new(target);
    let argument = if lower.starts_with("https://") || lower.starts_with("http://") {
        if ![
            "chrome.exe",
            "chromium.exe",
            "firefox.exe",
            "msedge.exe",
            "brave.exe",
            "vivaldi.exe",
            "opera.exe",
            "arc.exe",
        ]
        .contains(&exe.as_str())
        {
            return Err(refuse("Give the URL to a named browser."));
        }
        target.to_string()
    } else if path.is_absolute() {
        let path = canonical(path)
            .map_err(|_| refuse("Give an existing file or folder by its full path."))?;
        if let Some(exe) = absolute_exe(&path) {
            check_path(data, &exe, None).map_err(refuse)?;
        }
        if exe == "explorer.exe" && !path.is_dir() {
            return Err(refuse("Give File Explorer a folder path."));
        }
        path.to_string_lossy().into_owned()
    } else {
        return Err(refuse(
            "Give an HTTP or HTTPS URL, or a full file or folder path.",
        ));
    };
    if argument.contains(|c: char| c == '"' || c.is_control()) {
        return Err(refuse(
            "Give a URL or path without quotes or control characters.",
        ));
    }
    // Cua joins additional_arguments unchanged. Keep the target one Windows argument.
    let trailing = argument.len() - argument.trim_end_matches('\\').len();
    let quoted = format!("\"{argument}{}\"", "\\".repeat(trailing));
    args["additional_arguments"] =
        if ["chrome.exe", "msedge.exe", "brave.exe", "chromium.exe"].contains(&exe.as_str()) {
            json!(["--new-window", quoted])
        } else {
            json!([quoted])
        };
    Ok(args)
}
