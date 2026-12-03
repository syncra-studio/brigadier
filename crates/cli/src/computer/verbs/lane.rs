//! The page lane: an Electron app's page through Cua's typed browser tools, over the app's own
//! DevTools endpoint, so clicks, typing and Return reach it in the background, where
//! accessibility input refuses web content.
// Its read is macOS's only (window.rs): elsewhere no page is ever bound.
#![cfg_attr(windows, allow(dead_code))]

use super::act::wait_for_user;
use super::window::state_args;
use super::{SECURE, Sess, Words, call, refuse};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;

/// The page bound to the session's window, and its controls by our numbers: Cua's ref and role.
#[derive(Clone, Default)]
pub(super) struct Page {
    target: String,
    tab: String,
    refs: HashMap<u64, (String, String)>,
    pub(super) names: HashMap<u64, String>,
}

/// One driver call; a browser refusal comes back as a result, so it's turned into its words here.
fn browser(
    data: &Path,
    me: &str,
    s: &Sess,
    name: &str,
    mut args: Value,
    here: &dyn Fn() -> bool,
) -> Result<Value, String> {
    // The block list holds by pid, which these calls don't carry (browser_select takes no more).
    if let Some(why) = super::still::closed(name, &json!({"pid": s.pid})) {
        return Err(why);
    }
    args["session"] = me.into();
    let done = call(data, name, args, here).map_err(|e| {
        e["error"]
            .as_str()
            .unwrap_or("The driver refused.")
            .to_string()
    })?;
    if done["status"] == "refused" {
        return Err(why(s, &done["refusal"]));
    }
    Ok(done)
}

/// A browser refusal in plain words, with what to do next.
fn why(s: &Sess, r: &Value) -> String {
    let (code, message) = (
        r["code"].as_str().unwrap_or(""),
        r["message"].as_str().unwrap_or(""),
    );
    match code {
        "browser_requires_setup"
            if r["detail"]["reason"] == "embedded_application_endpoint_closed" =>
        {
            format!(
                "{} wasn't started with --remote-debugging-port=0, so its page can't be reached in the background. Ask the user to quit it and reopen it with that flag: open -a \"{}\" --args --remote-debugging-port=0",
                s.app, s.app
            )
        }
        "browser_ref_stale" | "browser_binding_stale" | "browser_tab_not_found" => {
            "The page changed since your read: read it again.".into()
        }
        _ if r["detail"]["hit_test"] == "covered" => {
            "Something on the page covers it, such as a dialog: read again and answer that first."
                .into()
        }
        _ => format!("{}'s page refused ({code}): {message}", s.app),
    }
}

fn snapshot(
    data: &Path,
    me: &str,
    s: &Sess,
    page: &Page,
    extra: Value,
    here: &dyn Fn() -> bool,
) -> Result<Value, String> {
    let mut args =
        json!({"target_id": page.target, "tab_id": page.tab, "snapshot_format": "semantic_v2"});
    args.as_object_mut()
        .unwrap()
        .extend(extra.as_object().cloned().unwrap_or_default());
    browser(data, me, s, "get_browser_state", args, here)
}

/// The page of the session's window, its controls numbered, or why the lane can't reach it.
pub(super) fn read(
    data: &Path,
    me: &str,
    s: &mut Sess,
    here: &dyn Fn() -> bool,
) -> Result<String, String> {
    s.page = None;
    let bound = browser(
        data,
        me,
        s,
        "get_browser_state",
        json!({"pid": s.pid, "window_id": s.window}),
        here,
    )?;
    if bound["mutation_allowed"] != true {
        return Err(format!(
            "{}'s page matches this window only by its title, so nothing is sent to it.",
            s.app
        ));
    }
    let tabs = bound["tabs"].as_array().cloned().unwrap_or_default();
    let tab = match tabs.iter().find(|t| t["active"] == true) {
        Some(t) => t,
        None if tabs.len() == 1 => &tabs[0],
        None => {
            return Err(format!(
                "{}'s window shows no one page that can be told apart.",
                s.app
            ));
        }
    };
    let mut page = Page {
        target: bound["target_id"].as_str().unwrap_or("").into(),
        tab: tab["tab_id"].as_str().unwrap_or("").into(),
        ..Page::default()
    };
    let query = s.query.as_ref().map_or(json!({}), |q| json!({"query": q}));
    let snap = snapshot(data, me, s, &page, query, here)?;
    // The outline is the page's text; its controls, in Cua's order, are numbered below it, as
    // nothing in the outline ties a line to a ref.
    let mut rows = vec![];
    for (i, r) in snap["refs"].as_array().into_iter().flatten().enumerate() {
        let n = i as u64 + 1;
        let role = r["role"].as_str().unwrap_or("");
        page.names
            .insert(n, r["name"].as_str().unwrap_or("").into());
        page.refs
            .insert(n, (r["ref"].as_str().unwrap_or("").into(), role.into()));
        let mut row = format!("[{n}] {role}");
        if let Some(name) = r["name"].as_str() {
            row.push_str(&format!(
                " {}",
                serde_json::to_string(name).unwrap_or_default()
            ));
        }
        if let Some(v) = r["value"].as_str().filter(|v| r["name"] != *v) {
            row.push_str(&format!(
                " = {}",
                serde_json::to_string(v).unwrap_or_default()
            ));
        }
        if r["states"]["focused"] == true {
            row.push_str(" (focused)");
        }
        rows.push(row);
    }
    let title = snap["page"]["title"].as_str().unwrap_or("");
    let mut text = format!(
        "Its page \"{title}\" (read in the background):\n{}\nIts controls:\n{}",
        snap["outline"].as_str().unwrap_or(""),
        rows.join("\n")
    );
    if snap["snapshot"]["complete"] == false {
        text.push_str("\n(Part of the page: --query WORDS for another part.)");
    }
    s.page = Some(page);
    Ok(text)
}

/// A click, typing, scroll or Return on the page the session's window last read.
pub(super) fn act(
    data: &Path,
    me: &str,
    s: &mut Sess,
    w: &Words,
    n: &dyn Fn(usize) -> Result<u64, Value>,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    let page = s.page.clone().unwrap_or_default();
    let pick = |n: u64| -> Result<(String, String), Value> {
        (page.refs.get(&n).cloned()).ok_or_else(|| {
            refuse(&format!(
                "[{n}] isn't on the page you last read: read it again."
            ))
        })
    };
    let with = |r: &str, extra: Value| {
        let mut a = json!({"target_id": page.target, "tab_id": page.tab, "ref": r});
        a.as_object_mut()
            .unwrap()
            .extend(extra.as_object().cloned().unwrap_or_default());
        a
    };
    // A newline as a key is a real Return even in a contenteditable, where inserted it's a line break.
    let enter = |s: &Sess, r: &str| {
        let args = with(r, json!({"text": "\n", "mode": "keystrokes"}));
        browser(data, me, s, "browser_type", args, here)
    };
    let send = |s: &Sess, line: &str, name: &str, args: Value| {
        browser(data, me, s, name, args, here)
            .map_err(|e| refuse(&format!("{line}: not done. {e}")))
    };
    let line = match w.verb {
        "key" => {
            let key = w.rest.first().copied().unwrap_or("");
            if !["return", "enter"].contains(&key.to_lowercase().as_str()) {
                let no = refuse(&format!(
                    "{key} not sent: {}'s page takes typing and Return only. Click a button or pick a menu item instead.",
                    s.app
                ));
                return super::front::key(data, me, s, key, no, here);
            }
            let snap = snapshot(data, me, s, &page, json!({}), here).map_err(|e| refuse(&e))?;
            let focused = (snap["refs"].as_array().into_iter().flatten())
                .find(|r| r["states"]["focused"] == true)
                .and_then(|r| r["ref"].as_str().map(String::from))
                .ok_or_else(|| {
                    refuse("Return not sent: nothing on the page has focus. Type into the field with --submit.")
                })?;
            wait_for_user(data, s, here)?;
            let line = format!("Pressed {key}");
            enter(s, &focused).map_err(|e| refuse(&format!("{line}: not done. {e}")))?;
            line
        }
        "click" => {
            let n = n(0)?;
            let (r, _) = pick(n)?;
            let (line, name, args) =
                match (w.flags.contains("--double"), w.flags.contains("--right")) {
                    (true, _) => (
                        format!("Double-clicked [{n}]"),
                        "browser_pointer",
                        with(&r, json!({"action": "double_click"})),
                    ),
                    (_, true) => (
                        format!("Right-clicked [{n}]"),
                        "browser_pointer",
                        with(&r, json!({"action": "right_click"})),
                    ),
                    _ => (
                        format!("Clicked [{n}]"),
                        "browser_click",
                        with(&r, json!({})),
                    ),
                };
            wait_for_user(data, s, here)?;
            if send(s, &line, name, args)?["dialog"]["present"] == true {
                return Ok(format!(
                    "{line}: the page opened its own alert, which computer use can't answer: ask the user to."
                ));
            }
            line
        }
        "type" => {
            let n = n(0)?;
            let (r, role) = pick(n)?;
            // A trailing newline would press Return on a one-line field: only --submit does.
            let text = (w
                .values
                .get("--stdin")
                .map(|t| t.trim_end_matches(['\n', '\r'])))
            .filter(|t| !t.is_empty())
            .ok_or_else(|| refuse("Pipe the text in: echo \"…\" | brigadier computer type 4"))?;
            // shortcut: Cua's refs don't mark a password field, so the window is read again now and
            // any one in it closes the page to typing; upgrade once Cua marks them.
            let found = call(data, "get_window_state", state_args(s, me), here)?;
            if !s.secure.is_empty()
                || found["tree_markdown"]
                    .as_str()
                    .is_some_and(|t| t.contains(SECURE))
            {
                return Err(refuse(
                    "This window holds a password field: ask the user to type in it.",
                ));
            }
            wait_for_user(data, s, here)?;
            // A native dropdown picks the option so named; Cua refuses any other before changing it.
            if role == "combobox"
                && browser(
                    data,
                    me,
                    s,
                    "browser_select",
                    with(&r, json!({"label": text})),
                    here,
                )
                .is_ok()
            {
                format!("Picked \"{text}\" in [{n}]")
            } else {
                let mut line = format!("Typed {} characters into [{n}]", text.chars().count());
                send(
                    s,
                    &line,
                    "browser_type",
                    with(&r, json!({"text": text, "replace": true})),
                )?;
                if w.flags.contains("--submit") {
                    // Return only once the field shows the text: a page can turn typing away.
                    let first = text.lines().next().unwrap_or(text).trim();
                    let field = snapshot(data, me, s, &page, json!({"scope_ref": r}), here)
                        .ok()
                        .filter(|f| f["outline"].as_str().is_some_and(|o| o.contains(first)));
                    let Some(field) = field else {
                        return Ok(format!(
                            "{line}: not submitted, as [{n}] doesn't show the text. Read it again."
                        ));
                    };
                    let r = field["refs"][0]["ref"].as_str().unwrap_or(&r).to_string();
                    enter(s, &r)
                        .map_err(|e| refuse(&format!("{line}, but Return wasn't pressed: {e}")))?;
                    line.push_str(" and pressed Return");
                }
                line
            }
        }
        "scroll" => {
            let n = n(0)?;
            let (r, _) = pick(n)?;
            let way = (w.rest.get(1).copied())
                .filter(|d| ["up", "down", "left", "right"].contains(d))
                .ok_or_else(|| refuse("Say which way: up, down, left or right."))?;
            let pages: f64 = (w.values.get("--pages"))
                .and_then(|p| p.parse().ok())
                .unwrap_or(1.0f64)
                .clamp(1.0, 10.0);
            // shortcut: a page is taken as 600 CSS px; read its viewport once Cua returns it on scroll.
            let d = 600.0
                * pages
                * if ["up", "left"].contains(&way) {
                    -1.0
                } else {
                    1.0
                };
            let axis = if ["left", "right"].contains(&way) {
                "delta_x"
            } else {
                "delta_y"
            };
            let line = format!("Scrolled [{n}] {way}");
            wait_for_user(data, s, here)?;
            send(
                s,
                &line,
                "browser_pointer",
                with(&r, json!({"action": "scroll", axis: d})),
            )?;
            line
        }
        _ => return Err(refuse(&format!("`{}` isn't sent to a page.", w.verb))),
    };
    if s.batch {
        return Ok(format!("{line}: sent."));
    }
    Ok(format!("{line}: sent. {}", now(data, me, s, here)))
}

/// The window read again after an action, as `read` reads it: the page in the lane's numbers, or
/// accessibility's rows where a native sheet covers it or the page can't be read. When nothing
/// can be read, no number of an older read is acted on.
pub(super) fn now(data: &Path, me: &str, s: &mut Sess, here: &dyn Fn() -> bool) -> String {
    // The last read's --query and --full hold.
    let mut args = vec!["computer".to_string(), "read".to_string()];
    args.extend(s.full.then(|| "--full".to_string()));
    args.extend(
        s.query
            .iter()
            .flat_map(|q| ["--query".to_string(), q.clone()]),
    );
    match super::words(&args).and_then(|w| super::window::read(data, me, s, &w, here)) {
        Ok(text) => format!("Now:\n{text}"),
        Err(e) => {
            (s.page, s.snapshot) = Default::default();
            format!(
                "The window couldn't be read after it ({}): read it again before acting by number.",
                e["error"].as_str().unwrap_or("it failed")
            )
        }
    }
}
