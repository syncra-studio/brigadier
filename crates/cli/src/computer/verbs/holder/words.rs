//! A call's step and app for its Live work strip row, in words.

use super::super::{Sess, Words, apps, lane};
use super::Doing;
use std::path::Path;

/// A call's step in words for its row, "clicking Send": its verb, and its control's name in the
/// last read. A typed text is never said.
fn words(s: &Sess, step: &str) -> String {
    let rest: Vec<&str> = step.split(' ').skip(1).collect();
    // A control named rather than numbered is said by that name.
    let named = (rest.first()).filter(|r| r.trim_matches(['[', ']']).parse::<u64>().is_err());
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
        .or_else(|| named.map(|r| r.to_string()))
        .filter(|n| !n.trim().is_empty())
        .map_or(String::new(), |n| format!(" {}", n.trim()));
    match step.split(' ').next().unwrap_or("") {
        "click" => format!("clicking{name}"),
        "type" if name.is_empty() => "typing".into(),
        "type" => format!("typing into{name}"),
        "scroll" => format!("scrolling{name}"),
        "drag" => "dragging".into(),
        "pick" => format!("picking{name}"),
        // A wait's words are said only when they name a control of the last read: else they may
        // be a text just typed.
        "wait" => match rest[..] {
            ["gone", n] if known(s, n) => format!("waiting for {n} to go"),
            ["gone", _] => "waiting for text to go".into(),
            ["enabled", n] if known(s, n) => format!("waiting for {n} to be enabled"),
            ["enabled", _] => "waiting for a control to be enabled".into(),
            // Its word is a text, never a control's number.
            [n] if known(s, n) => format!("waiting for {n}"),
            _ => "waiting for the page".into(),
        },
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

/// The call sends input to its app: a read, a screenshot, the app list or an open sends none, so
/// it leaves another chat's numbers as they were. A run's steps say it as they go.
pub(super) fn acts(w: &Words) -> bool {
    !["apps", "open", "read", "screenshot"].contains(&w.verb)
}

/// `name` is an interactive control's in the last read, a page's, the accessibility tree's or a
/// menu's item: anything else may be text on the page, a reply quoting what was typed. Digits
/// alone are never said.
fn known(s: &Sess, name: &str) -> bool {
    const CONTROLS: [&str; 18] = [
        "button",
        "popupbutton",
        "menubutton",
        "link",
        "textbox",
        "textfield",
        "textarea",
        "searchbox",
        "searchfield",
        "checkbox",
        "radio",
        "radiobutton",
        "tab",
        "menuitem",
        "combobox",
        "switch",
        "slider",
        "spinbutton",
    ];
    let name = name.replace('\u{a0}', " ");
    if name.chars().all(|c| c.is_numeric() || c.is_whitespace()) {
        return false;
    }
    let control = |role: &str, n: &str| {
        let role = role.to_lowercase().replace([' ', '_', '-'], "");
        n == name && CONTROLS.contains(&role.strip_prefix("ax").unwrap_or(&role))
    };
    let page = (s.page.iter()).any(|p| p.shown.iter().any(|c| control(&c.role, &c.name)));
    page || s.controls.iter().any(|c| control(&c.role, &c.name))
        || s.items.values().any(|i| *i == name)
}

/// The app's name in its bundle (a renamed bundle keeps it), else its file's.
fn bundle_name(path: &str) -> Option<String> {
    let plist = Path::new(path).join("Contents/Info.plist");
    let out = std::process::Command::new("/usr/bin/plutil")
        .args(["-extract", "CFBundleName", "raw", "-o", "-"])
        .arg(plist)
        .output();
    let out = out.ok().filter(|o| o.status.success());
    out.map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|n| !n.is_empty())
        .or_else(|| Some(Path::new(path).file_stem()?.to_str()?.to_string()))
}

/// The app's bundle for the process `pid` (its file on Windows), for its icon.
fn path_of(pid: i64) -> String {
    (pid != 0)
        .then(|| apps::app_of(pid).ok())
        .flatten()
        .map_or(String::new(), |p| p.display().to_string())
}

/// What `s`'s call is about to do, as its row says it.
pub(in super::super) fn doing(s: &Sess, step: String) -> Doing {
    let window = s.wins.iter().find(|w| w.0 == s.window);
    let mut step = words(s, &step);
    if step.chars().count() > 60 {
        step = format!("{}…", step.chars().take(59).collect::<String>());
    }
    Doing {
        app: s.app.clone(),
        window: window.map_or(s.title.clone(), |w| w.1.clone()),
        step,
        path: path_of(s.pid),
    }
}

/// `d`, for a `read` or `open` that names its app: that app, whose window isn't read yet; the
/// pid of the app `s` read keeps it as it is.
pub(in super::super) fn naming(s: &Sess, mut d: Doing, w: &Words) -> Doing {
    if w.verb == "run" {
        let n = w.rest.len();
        d.step = format!("running {n} step{}", if n == 1 { "" } else { "s" });
    }
    if let (true, Some(app)) = (["read", "open"].contains(&w.verb), w.rest.first()) {
        let pid = app.parse::<i64>().ok();
        if pid.is_some_and(|p| p == s.pid && !d.app.is_empty()) {
            return d;
        }
        d.path = pid.map_or(String::new(), path_of);
        // A pid is said by its app's name, as once its call runs.
        d.app = pid
            .and(bundle_name(&d.path))
            .unwrap_or_else(|| app.to_string());
        d.window.clear();
    }
    d
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_read_acts_in_no_app() {
        let acts = |args: &[&str]| {
            let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
            super::acts(&super::super::super::words(&args).unwrap_or_else(|e| panic!("{e}")))
        };
        assert!(acts(&["computer", "click", "28"]));
        assert!(!acts(&["computer", "read", "4242"]));
    }

    #[test]
    fn a_wait_names_what_it_waits_for() {
        let mut s = Sess::default();
        s.items.insert(1, "Loading".into());
        s.items.insert(2, "Send".into());
        assert_eq!(words(&s, "wait gone Loading"), "waiting for Loading to go");
        assert_eq!(
            words(&s, "wait enabled Send"),
            "waiting for Send to be enabled"
        );
        // A text that names no control, one just typed maybe, is never said.
        assert_eq!(
            words(&s, "wait ok\u{a0}strip-proof-9157"),
            "waiting for the page"
        );
        assert_eq!(words(&s, "wait gone secret"), "waiting for text to go");
        assert_eq!(words(&s, "wait Send"), "waiting for Send");
        // A number is a text to wait for, not control 1's name.
        assert_eq!(words(&s, "wait 1"), "waiting for the page");
        // Text on the page, a reply quoting what was typed, names no control.
        let mut page = lane::Page::default();
        let said = |role: &str| lane::Ctl {
            role: role.into(),
            name: "ok proof-9157".into(),
            ..Default::default()
        };
        page.shown = vec![said("StaticText")];
        s.page = Some(page.clone());
        let gone = "wait gone ok\u{a0}proof-9157";
        assert_eq!(words(&s, gone), "waiting for text to go");
        page.shown = vec![said("button")];
        s.page = Some(page.clone());
        assert_eq!(words(&s, gone), "waiting for ok\u{a0}proof-9157 to go");
        // Only a control with an interactive role is named: not a row, a cell or a list item.
        page.shown = vec![said("row"), said("listitem")];
        s.page = Some(page.clone());
        assert_eq!(words(&s, gone), "waiting for text to go");
        // Nor a number, though a control is so named.
        page.shown = vec![lane::Ctl {
            role: "button".into(),
            name: "44871".into(),
            ..Default::default()
        }];
        s.page = Some(page);
        assert_eq!(words(&s, "wait gone 44871"), "waiting for text to go");
        assert_eq!(words(&s, "wait 44871"), "waiting for the page");
        assert_eq!(words(&s, "wait gone ４４８７１"), "waiting for text to go");
    }
}
