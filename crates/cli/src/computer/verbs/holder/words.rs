//! A call's step and app for its Live work strip row, in words.

use super::super::{Sess, apps, lane};

/// A call's step in words for its row, "clicking Send": its verb, and its control's name in the
/// last read. A typed text is never said.
pub(super) fn words(s: &Sess, step: &str) -> String {
    let rest: Vec<&str> = step.split(' ').skip(1).collect();
    let name = (rest.first())
        .and_then(|r| r.trim_matches(['[', ']']).parse::<u64>().ok())
        .and_then(|n| match (&s.page, lane::paged(s)) {
            (Some(p), true) => p
                .shown
                .get((n as usize).wrapping_sub(1))
                .map(|c| c.name.clone()),
            _ => (s.controls.iter().find(|c| c.n == n).map(|c| c.name.clone()))
                .or_else(|| s.items.get(&n).cloned()),
        })
        .filter(|n| !n.trim().is_empty())
        .map_or(String::new(), |n| format!(" {}", n.trim()));
    match step.split(' ').next().unwrap_or("") {
        "click" => format!("clicking{name}"),
        "type" if name.is_empty() => "typing".into(),
        "type" => format!("typing into{name}"),
        "scroll" => format!("scrolling{name}"),
        "drag" => "dragging".into(),
        "key" => format!("pressing {}", rest.join(" ")),
        "menu" => format!("choosing {}", rest.join(" ")),
        "read" => "reading the window".into(),
        "open" => "opening the app".into(),
        "apps" => "listing the apps".into(),
        "screenshot" => "looking at the window".into(),
        "run" => step.replacen("run of", "running", 1),
        _ => step.into(),
    }
}

/// The app's bundle for the process `pid` (its file on Windows), for its icon.
pub(super) fn path_of(pid: i64) -> String {
    (pid != 0)
        .then(|| apps::app_of(pid).ok())
        .flatten()
        .map_or(String::new(), |p| p.display().to_string())
}
