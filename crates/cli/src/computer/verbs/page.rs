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

/// A native sheet or dialog over the window: what covers it, its own rows first, then the rest of
/// the tree. A dialog window is all its own.
pub(super) fn sheet(found: &Value) -> Option<(String, String)> {
    if !dialog(found) {
        return None;
    }
    let tree = found["tree_markdown"].as_str().unwrap_or("");
    let lines: Vec<&str> = tree.lines().collect();
    let indent = |l: &str| l.len() - l.trim_start().len();
    // A row reads "- AXSheet" or, numbered, "- [86] AXSheet (open)".
    let is_sheet = |l: &str| {
        let r = l.trim_start().trim_start_matches("- ");
        let r = r
            .strip_prefix('[')
            .and_then(|r| r.split_once("] "))
            .map_or(r, |(_, r)| r);
        r.starts_with("AXSheet")
    };
    let (own, rest) = match lines.iter().position(|l| is_sheet(l)) {
        Some(i) => {
            let end = (i + 1..lines.len())
                .find(|&j| indent(lines[j]) <= indent(lines[i]))
                .unwrap_or(lines.len());
            let rest = [&lines[..i], &lines[end..]].concat();
            (lines[i..end].join("\n"), rest.join("\n"))
        }
        None => (tree.to_string(), String::new()),
    };
    Some((
        format!(
            "A native sheet or dialog covers the window, first: answer it with its controls below.\n{own}"
        ),
        rest,
    ))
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

/// A Chromium app's window off screen, minimized or in a hidden app, read through its page, which
/// stays live over DevTools: window `want`, else the first that binds. None where none reads.
#[cfg(not(windows))]
pub(super) fn offscreen(
    data: &std::path::Path,
    me: &str,
    s: &mut super::Sess,
    want: Option<u64>,
    here: &dyn Fn() -> bool,
) -> Option<String> {
    if !super::window::chromium(data, s.pid, here) {
        return None;
    }
    let found = super::call(
        data,
        "list_windows",
        serde_json::json!({"pid": s.pid}),
        here,
    )
    .ok()?;
    let size = |w: &Value, k: &str| w["bounds"][k].as_f64().unwrap_or(0.0) >= 40.0;
    let off = (found["windows"].as_array().into_iter().flatten()).filter(|w| {
        w["layer"] == 0
            && w["is_on_screen"] == false
            && size(w, "width")
            && size(w, "height")
            && want.is_none_or(|id| w["window_id"] == id)
    });
    let was = s.window;
    for w in off {
        s.window = w["window_id"].as_u64().unwrap_or(0);
        if let Ok(page) = super::lane::read(data, me, s, here) {
            return Some(format!(
                "{} (pid {}) · \"{}\" · --window {} · minimized, or {} is hidden: its page reads in the background, and steps on it are sent where the page takes them.\n{page}",
                s.app,
                s.pid,
                w["title"].as_str().unwrap_or(""),
                s.window,
                s.app
            ));
        }
    }
    s.window = was;
    None
}

/// A minimized Chromium window read through its page, which stays live over DevTools.
#[cfg(windows)]
pub(super) fn minimized(
    data: &std::path::Path,
    me: &str,
    s: &mut super::Sess,
    here: &dyn Fn() -> bool,
) -> Option<String> {
    if !super::window::chromium(data, s.pid, here) {
        return None;
    }
    let page = super::lane::read(data, me, s, here).ok()?;
    Some(format!(
        "{} (pid {}) · --window {} · minimized: its page reads in the background, and steps on it are sent where the page takes them.\n{page}",
        roles::quoted(&s.app),
        s.pid,
        s.window
    ))
}

/// A hidden app's window `asked` by --window, or the first that reads when none is: never another.
#[cfg(not(windows))]
pub(super) fn hidden(
    data: &std::path::Path,
    me: &str,
    s: &mut super::Sess,
    asked: Option<&str>,
    here: &dyn Fn() -> bool,
) -> Option<Result<String, String>> {
    let want = asked.and_then(|n| n.parse().ok());
    if let Some(page) = (asked.is_none() || want.is_some())
        .then(|| offscreen(data, me, s, want, here))
        .flatten()
    {
        return Some(Ok(page));
    }
    let asked = asked?;
    // Its windows, hidden or not, so the next call names one of them.
    let found = super::call(
        data,
        "list_windows",
        serde_json::json!({"pid": s.pid}),
        here,
    );
    let all: Vec<String> = (found.iter().flat_map(|f| f["windows"].as_array()).flatten())
        .filter(|w| w["layer"] == 0)
        .map(|w| {
            format!(
                "--window {} \"{}\"",
                w["window_id"],
                w["title"].as_str().unwrap_or("")
            )
        })
        .collect();
    let all = match all.is_empty() {
        true => "none that reads".to_string(),
        false => all.join(", "),
    };
    Some(Err(format!(
        "{} has no window {asked}: its windows are {all}.",
        s.app
    )))
}

/// Text with its clocks blanked ("2m 17s", "1:05"): a clock ticks by itself, so it is no step's effect.
pub(super) fn clockless(text: &str) -> String {
    let clock = |w: &str| {
        let w = w.trim_matches(|c: char| !c.is_alphanumeric());
        let d = w.trim_end_matches(['s', 'm', 'h']);
        !d.is_empty()
            && d.len() + 1 >= w.len()
            && d.chars().all(|c| c.is_ascii_digit() || c == ':')
            && (d.len() < w.len() || d.contains(':'))
    };
    let line = |l: &str| {
        (l.split(' ').map(|w| if clock(w) { "#" } else { w }))
            .collect::<Vec<_>>()
            .join(" ")
    };
    text.lines().map(line).collect::<Vec<_>>().join("\n")
}

#[cfg(all(test, not(windows)))]
mod tests {
    #[test]
    fn a_numbered_sheet_comes_first_with_its_own_rows() {
        let tree = "- [0] AXWindow \"B\"\n  - [1] AXWebArea \"B\"\n    - [2] AXButton \"Home\"\n  - [86] AXSheet (open)\n    - [119] AXButton \"Cancel\"\n- [3] AXButton \"Tail\"";
        let found = serde_json::json!({"tree_markdown": tree, "elements": [{"role": "AXSheet"}, {"role": "AXButton"}]});
        let (cover, rest) = super::sheet(&found).unwrap();
        assert!(
            cover.contains("Cancel") && !cover.contains("Home"),
            "{cover}"
        );
        assert!(
            rest.contains("Home") && rest.contains("Tail") && !rest.contains("Cancel"),
            "{rest}"
        );
    }

    #[test]
    fn a_ticking_clock_is_no_change_but_a_counter_is() {
        let same = |a: &str, b: &str| super::clockless(a) == super::clockless(b);
        assert!(same(
            "- text \"Working for 2m 17s\"",
            "- text \"Working for 2m 20s\""
        ));
        assert!(same("Idle | 41s\n- 0:59", "Idle | 42s\n- 1:00"));
        assert!(!same("Clicks 0", "Clicks 1"));
        assert!(!same("- button \"3 items\"", "- button \"4 items\""));
        assert!(!same("5ms", "6ms"));
    }
}
