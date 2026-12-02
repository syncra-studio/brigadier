//! The page lane: a Chromium or Electron app's page through Cua's typed browser tools, over the
//! app's own DevTools endpoint, so clicks, typing and Return reach it in the background, where
//! accessibility input refuses web content.
// Its read is macOS's only (window.rs): elsewhere no page is ever bound.
#![cfg_attr(windows, allow(dead_code))]

use super::act::wait_for_user;
use super::{Sess, Words, call, refuse};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;

/// The page bound to the session's window, and its controls by our numbers.
#[derive(Clone, Default)]
pub(super) struct Page {
    target: String,
    tab: String,
    refs: HashMap<u64, String>,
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
    // The pid keeps the block list's check on it (still::closed); Cua takes extra arguments.
    args["pid"] = s.pid.into();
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
        json!({"window_id": s.window}),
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
        refs: HashMap::new(),
    };
    let mut args =
        json!({"target_id": page.target, "tab_id": page.tab, "snapshot_format": "semantic_v2"});
    if let Some(q) = &s.query {
        args["query"] = q.as_str().into();
    }
    let snap = browser(data, me, s, "get_browser_state", args, here)?;
    // Each control's number goes on its line in the outline, in order; one not found there is
    // listed after it.
    let mut lines: Vec<String> = (snap["outline"].as_str().unwrap_or("").lines())
        .map(String::from)
        .collect();
    let (mut from, mut rest) = (0, vec![]);
    for (i, r) in snap["refs"].as_array().into_iter().flatten().enumerate() {
        let n = i as u64 + 1;
        page.refs.insert(n, r["ref"].as_str().unwrap_or("").into());
        let head = format!("- {}", r["role"].as_str().unwrap_or(""));
        let name = r["name"]
            .as_str()
            .map(|n| serde_json::to_string(n).unwrap_or_default());
        let at = (from..lines.len()).find(|&j| {
            let l = lines[j].trim_start();
            l.starts_with(&head)
                && name
                    .as_ref()
                    .is_none_or(|n| l[head.len()..].trim_start().starts_with(n.as_str()))
        });
        match at {
            Some(j) => {
                let indent = lines[j].len() - lines[j].trim_start().len();
                lines[j].insert_str(indent + 2, &format!("[{n}] "));
                from = j + 1;
            }
            None => rest.push(format!(
                "- [{n}] {}{}",
                &head[2..],
                name.map(|n| format!(" {n}")).unwrap_or_default()
            )),
        }
    }
    lines.extend(rest);
    let title = snap["page"]["title"].as_str().unwrap_or("");
    let mut text = format!(
        "Its page \"{title}\" (read in the background):\n{}",
        lines.join("\n")
    );
    if snap["snapshot"]["complete"] == false {
        text.push_str("\n(Part of the page: --query WORDS for another part.)");
    }
    s.page = Some(page);
    Ok(text)
}

/// A click, typing or scroll on the page the session's window last read.
pub(super) fn act(
    data: &Path,
    me: &str,
    s: &mut Sess,
    w: &Words,
    n: &dyn Fn(usize) -> Result<u64, Value>,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    if w.verb == "key" {
        return Err(refuse(&format!(
            "{} not sent: {}'s page takes typing and Return only. For Return, type into the field with --submit; else click a button or pick a menu item.",
            w.rest.first().copied().unwrap_or("The key"),
            s.app
        )));
    }
    let n = n(0)?;
    let page = s.page.clone().unwrap_or_default();
    let r = (page.refs.get(&n)).ok_or_else(|| {
        refuse(&format!(
            "[{n}] isn't on the page you last read: read it again."
        ))
    })?;
    let base = json!({"target_id": page.target, "tab_id": page.tab, "ref": r});
    let with = |extra: Value| {
        let mut a = base.clone();
        a.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        a
    };
    let (line, steps): (String, Vec<(&str, Value)>) = match w.verb {
        "click" if w.flags.contains("--double") => (
            format!("Double-clicked [{n}]"),
            vec![("browser_pointer", with(json!({"action": "double_click"})))],
        ),
        "click" if w.flags.contains("--right") => (
            format!("Right-clicked [{n}]"),
            vec![("browser_pointer", with(json!({"action": "right_click"})))],
        ),
        "click" => (
            format!("Clicked [{n}]"),
            vec![("browser_click", base.clone())],
        ),
        "type" => {
            let text = (w.values.get("--stdin"))
                .filter(|t| !t.is_empty())
                .ok_or_else(|| {
                    refuse("Pipe the text in: echo \"…\" | brigadier computer type 4")
                })?;
            // shortcut: a page's password field isn't told apart from its other fields, so a
            // window holding one types in none; upgrade once Cua marks them in its refs.
            if !s.secure.is_empty() {
                return Err(refuse(
                    "This window holds a password field: ask the user to type in it.",
                ));
            }
            let mut steps = vec![("browser_type", with(json!({"text": text, "replace": true})))];
            // A newline as a key is a real Return even in a contenteditable, where inserted it's a line break.
            if w.flags.contains("--submit") {
                steps.push((
                    "browser_type",
                    with(json!({"text": "\n", "mode": "keystrokes"})),
                ));
            }
            let did = if w.flags.contains("--submit") {
                "and pressed Return"
            } else {
                ""
            };
            (
                format!("Typed {} characters into [{n}] {did}", text.chars().count()),
                steps,
            )
        }
        "scroll" => {
            let way = w.rest.get(1).copied().unwrap_or("down");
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
            (
                format!("Scrolled [{n}] {way}"),
                vec![(
                    "browser_pointer",
                    with(json!({"action": "scroll", axis: d})),
                )],
            )
        }
        _ => return Err(refuse(&format!("`{}` isn't sent to a page.", w.verb))),
    };
    let line = line.trim_end().to_string();
    wait_for_user(data, s, here)?;
    let mut dialog = false;
    for (name, args) in steps {
        let done = browser(data, me, s, name, args, here)
            .map_err(|e| refuse(&format!("{line}: not done. {e}")))?;
        dialog |= done["dialog"]["present"] == true;
    }
    if dialog {
        return Ok(format!(
            "{line}: the page opened its own alert, which computer use can't answer: ask the user to."
        ));
    }
    if s.batch {
        return Ok(format!("{line}: sent."));
    }
    Ok(match read(data, me, s, here) {
        Ok(page) => format!("{line}: sent. Now:\n{page}"),
        Err(e) => format!("{line}: sent, but the page couldn't be read after it: {e}"),
    })
}
