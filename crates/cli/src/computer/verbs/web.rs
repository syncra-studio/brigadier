//! The arguments a Windows launch hands an app: a URL to a named browser, or a file or folder.

use super::apps::windows_policy::Launch;
use serde_json::Value;
use std::path::Path;

pub(super) fn launch_args(data: &Path, app: &Launch, target: Option<&str>) -> Result<Value, Value> {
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
