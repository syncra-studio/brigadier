//! Whether a read holds the page it should: a browser's web area, a dialog with none by design.

#[cfg(windows)]
use super::window::roles;
use serde_json::Value;

pub(super) fn unresolved(found: &Value) -> bool {
    (found["degraded_reason"].as_str()).is_some_and(|r| r.starts_with("ax_window_unresolved"))
}

/// The read's rows as the driver gives them, numbered or not: a tree's text may hold what reads as
/// a row. The one it leaves out is a window's or a sheet's with no name.
fn rows_of(found: &Value) -> impl Iterator<Item = &Value> {
    let all = |k: &str| found[k].as_array().into_iter().flatten();
    all("elements").chain(all("observations"))
}

/// Whether the read holds a page: its web area, or something in one.
pub(super) fn paged(found: &Value) -> bool {
    #[cfg(windows)]
    return rows_of(found).any(|e| e["role"] == "Document" || e["in_web_content"] == true);
    #[cfg(not(windows))]
    rows_of(found).any(|e| e["role"] == "AXWebArea" || e["in_web_content"] == true)
}

/// Whether a Chromium window lacks the page it should hold.
pub(super) fn page_missing(found: &Value) -> bool {
    !paged(found) && !dialog(found)
}

/// A window drawn by the app itself, with no page by design: a dialog or a sheet, with a button
/// beside its title bar's.
/// shortcut: an app's own window that isn't a dialog reads as a page that can't be read; a dialog
/// with its own buttons round an unread page, or a sheet over one, reads as whole. Nothing in a read
/// tells them apart; a sheet is answered before the page under it can be used.
#[cfg(not(windows))]
pub(super) fn dialog(found: &Value) -> bool {
    const BAR: [&str; 4] = [
        "AXCloseButton",
        "AXMinimizeButton",
        "AXZoomButton",
        "AXFullScreenButton",
    ];
    let has = |role: &str, like: &dyn Fn(&str) -> bool| {
        rows_of(found).any(|e| e["role"] == role && like(e["subrole"].as_str().unwrap_or("")))
    };
    let sheet = || {
        let tree = found["tree_markdown"].as_str().unwrap_or("");
        has("AXSheet", &|_| true) || tree.lines().any(|l| l.trim_start() == "- AXSheet")
    };
    (has("AXWindow", &|s| s == "AXDialog" || s == "AXSystemDialog") || sheet())
        && has("AXButton", &|s| !BAR.contains(&s))
}

#[cfg(windows)]
pub(super) fn dialog(found: &Value) -> bool {
    found["window_id"].as_u64().is_some_and(roles::dialog)
}

/// Why a Chromium window may hold no page, and what to do instead [D2032].
#[cfg(not(windows))]
pub(super) fn no_page(app: &str) -> String {
    format!(
        "A page that loads, or is first read, while its window is covered or on another Space can't be read: open a web page with `brigadier browser open <url>` instead. If {app}'s window is on screen, wait 3 seconds, then read again: reads closer together put its page off."
    )
}

#[cfg(windows)]
pub(super) fn no_page(app: &str) -> String {
    format!(
        "If {app}'s window is minimized, ask the user to restore it. If the page is still loading, wait a few seconds and read again."
    )
}
