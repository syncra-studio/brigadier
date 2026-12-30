//! What `claude update` would install, as the old app read it: npm's version on its release
//! channel, within what its settings allow.

use super::settings;
use crate::adapters::{own_home, setup::npm_latest};
use brigadier_frames::system::newer;
use serde_json::Value;

/// Managed settings first, then the user's: the channel (`autoUpdatesChannel`, "stable" or
/// "latest"); none where `DISABLE_UPDATES` turns updates off or `requiredMaximumVersion` caps them
/// below it.
pub(super) fn latest() -> Option<String> {
    let user = own_home(".claude").join("settings.json");
    let both = [settings::managed(), settings::read(&user)];
    let off = |v: &Value| {
        v["env"]["DISABLE_UPDATES"]
            .as_str()
            .is_some_and(|v| !matches!(v, "" | "0" | "false"))
    };
    if both.iter().any(off) {
        return None;
    }
    let tag = match both.iter().find_map(|v| v["autoUpdatesChannel"].as_str()) {
        Some("stable") => "stable",
        _ => "latest",
    };
    let latest = npm_latest("@anthropic-ai/claude-code", tag)?;
    let cap = both[0]["requiredMaximumVersion"].as_str();
    (!cap.is_some_and(|max| newer(&latest, max))).then_some(latest)
}
