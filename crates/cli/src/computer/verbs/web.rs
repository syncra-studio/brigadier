//! Web pages in Brigadier's browser [D2032]: a browser app closed to computer use while the switch
//! is on, unless the user named it.

use super::lock;
use std::collections::HashSet;
use std::path::Path;
use std::sync::{LazyLock, Mutex};

/// Why a browser app is closed to computer use, or `None` where it isn't: while Settings › Computer
/// use › Web pages in Brigadier's browser is on, web pages go to `brigadier browser`, unless the
/// user named this browser in the chat, this session's or its lead's [D2032]. `address`: its
/// window has an address bar.
pub(super) fn web_page(data: &Path, me: &str, app: &str, address: bool) -> Option<String> {
    // shortcut: browsers by name; an address bar also tells one, once a read has seen it.
    const BROWSERS: [&str; 11] = [
        "chrome", "chromium", "safari", "firefox", "edge", "brave", "arc", "dia", "opera",
        "vivaldi", "helium",
    ];
    let words = |t: &str| -> Vec<String> {
        (t.to_lowercase().split(|c: char| !c.is_alphanumeric()))
            .filter(|w| !w.is_empty())
            .map(String::from)
            .collect()
    };
    let named = words(app);
    #[cfg(windows)]
    let named = if named.iter().any(|w| w == "edge" || w == "msedge") {
        vec!["edge".to_string(), "msedge".to_string()]
    } else {
        named
    };
    let browser = address || named.iter().any(|w| BROWSERS.contains(&w.as_str()));
    if !browser || crate::settings::get(data, super::super::WEB) != "true" {
        return None;
    }
    // The user's own words, here and in the chat that started this worker; once named, it stays so.
    static NAMED: LazyLock<Mutex<HashSet<(String, String)>>> = LazyLock::new(Mutex::default);
    let key = (me.to_string(), app.to_string());
    if lock(&NAMED).contains(&key) {
        return None;
    }
    let (root, _) = crate::workers::place(data, me);
    let said = [me, root.as_str()].iter().any(|id| {
        (crate::relay::archive(data, id, false).iter())
            // A `!` command's output isn't the user's words.
            .filter(|e| e.from == "user" && e.who.is_empty())
            .any(|e| {
                let theirs = words(&e.text);
                // A name that is a word too counts only capitalised: "the edge of the card" isn't Edge.
                let capital = |w: &str| {
                    let w = format!("{}{}", w[..1].to_uppercase(), &w[1..]);
                    (e.text.split(|c: char| !c.is_alphanumeric())).any(|t| t == w)
                };
                (named.iter())
                    .filter(|w| {
                        !["google", "microsoft", "browser", "for", "testing"].contains(&w.as_str())
                    })
                    .any(
                        |w| match ["edge", "arc", "brave", "opera"].contains(&w.as_str()) {
                            true => capital(w),
                            false => theirs.contains(w),
                        },
                    )
            })
    });
    if said {
        lock(&NAMED).insert(key);
    }
    (!said).then(|| format!(
        "{app} is a browser, and web pages go to Brigadier's browser: `brigadier browser open <url>`, then `brigadier browser snapshot`. \
         Reading {app} stays open to you. The user's sign-ins come over in Settings › Import Browser Data, from {app}'s profile: ask them to bring them there. \
         Computer use acts in {app} only once the user names it in the chat, or turns off Settings › Computer use › Web pages in Brigadier's browser."
    ))
}

#[cfg(windows)]
use super::apps::windows_policy::Launch;
#[cfg(windows)]
use serde_json::Value;

#[cfg(windows)]
pub(super) fn launch_args(
    data: &Path,
    me: &str,
    app: &Launch,
    target: Option<&str>,
) -> Result<Value, Value> {
    use super::apps::windows_policy::{absolute_exe, exe_name};
    use super::refuse;
    use super::still::check_path;
    use brigadier_frames::canonical;
    use serde_json::json;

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
        if let Some(why) = web_page(data, me, &app.name, true) {
            return Err(refuse(&why));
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
