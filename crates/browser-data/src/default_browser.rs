//! Detects the system's default web browser so import lists can highlight and pre-select it.

use std::path::Path;

/// On macOS, returns the lowercased bundle identifier of the default `https` (or `http`) handler
/// from LaunchServices preferences, without spawning a subprocess.
#[cfg(target_os = "macos")]
pub fn default_browser_bundle_id(home: &Path) -> Option<String> {
    let path = home.join(
        "Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist",
    );
    let plist = plist::Value::from_file(&path).ok()?;
    let handlers = plist
        .as_dictionary()?
        .get("LSHandlers")?
        .as_array()?;
    let mut http_fallback = None;
    for entry in handlers {
        let Some(dict) = entry.as_dictionary() else {
            continue;
        };
        let scheme = dict.get("LSHandlerURLScheme").and_then(plist::Value::as_string);
        let bundle = dict
            .get("LSHandlerRoleAll")
            .and_then(plist::Value::as_string)
            .filter(|id| !id.is_empty());
        match (scheme, bundle) {
            (Some(s), Some(id)) if s.eq_ignore_ascii_case("https") => {
                return Some(id.to_ascii_lowercase());
            }
            (Some(s), Some(id)) if s.eq_ignore_ascii_case("http") && http_fallback.is_none() => {
                http_fallback = Some(id.to_ascii_lowercase());
            }
            _ => {}
        }
    }
    // macOS defaults to Safari when no custom handler is stored in LaunchServices.
    http_fallback.or_else(|| Some("com.apple.safari".to_owned()))
}

#[cfg(not(target_os = "macos"))]
pub fn default_browser_bundle_id(_home: &Path) -> Option<String> {
    None
}

/// Reads the lowercased `CFBundleIdentifier` of a macOS `.app` bundle, if present.
pub fn app_bundle_id(app: &Path) -> Option<String> {
    let info = plist::Value::from_file(app.join("Contents/Info.plist")).ok()?;
    info.as_dictionary()?
        .get("CFBundleIdentifier")?
        .as_string()
        .filter(|id| !id.is_empty())
        .map(str::to_ascii_lowercase)
}
