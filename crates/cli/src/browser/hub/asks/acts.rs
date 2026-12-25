//! The acts on a page that take more than one control: a click and its ways, a drag, a choice of
//! several, a file and a scroll inside a panel, each with its words on the user's card.

use crate::agent::refuse;
use crate::browser::hub::Words;
use crate::browser::hub::keys::key_of;
use serde_json::{Value, json};

/// What each takes, said when its words are too few or too many.
const CLICK: &str = "`brigadier browser click` takes a ref, as a snapshot gave it, or a place in your last screenshot as X,Y.";
const DRAG: &str = "`brigadier browser drag` takes what to drag, then where to drop it, each a ref or a place in your last screenshot as X,Y.";
const SELECT: &str =
    "`brigadier browser select` takes a ref and one or more options, each in quotes.";
const UPLOAD: &str = "`brigadier browser upload` takes a file field's ref and one or more files, each by its whole path, in quotes.";
const SCROLL: &str = "`brigadier browser scroll` takes down, up, left or right, with --in REF for a panel, or a ref to bring into view.";

/// The op of one of these acts, its tab and gates left to the caller; None for every other verb.
pub(super) fn op(w: &Words, declared: &Value) -> Result<Option<Value>, Value> {
    let (confirm, answer) = (w.flags.contains("--confirm"), w.values.get("--answer"));
    // OK to the page's confirm box, or an answer to its prompt, asks as a delete would, unless the
    // agent said what it is [D781].
    let declared = match declared {
        Value::Null if confirm || answer.is_some() => "delete".into(),
        d => d.clone(),
    };
    Ok(Some(match (w.action, w.rest.as_slice()) {
        ("click", [target]) => {
            let (double, right) = (w.flags.contains("--double"), w.flags.contains("--right"));
            if double && right {
                return Err(refuse("Use --double or --right, one at a time."));
            }
            json!({"op": "click", "target": place(target)?, "declared": declared, "confirm": confirm, "answer": answer,
                "count": if double { 2 } else { 1 }, "button": if right { "right" } else { "left" },
                "modifiers": held(w.values.get("--with").copied())?})
        }
        ("click", _) => return Err(refuse(CLICK)),
        ("drag", [from, to]) => {
            json!({"op": "drag", "target": place(from)?, "to": place(to)?, "declared": declared, "confirm": confirm, "answer": answer})
        }
        ("drag", _) => return Err(refuse(DRAG)),
        ("select", [target, options @ ..]) if !options.is_empty() => {
            json!({"op": "type", "target": target, "text": options.join(", "), "options": options, "submit": false, "declared": declared})
        }
        ("select", _) => return Err(refuse(SELECT)),
        ("upload", [target, files @ ..]) if !files.is_empty() => {
            let files = files
                .iter()
                .map(|f| file(f))
                .collect::<Result<Vec<_>, _>>()?;
            json!({"op": "upload", "target": target, "files": files, "declared": declared})
        }
        ("upload", _) => return Err(refuse(UPLOAD)),
        ("scroll", [way @ ("down" | "up" | "left" | "right")]) => {
            let panel = w.values.get("--in").map(|t| place(t)).transpose()?;
            json!({"op": "scroll", "way": way, "target": panel})
        }
        ("scroll", [target]) if !w.values.contains_key("--in") => {
            json!({"op": "scroll", "target": target})
        }
        ("scroll", _) => return Err(refuse(SCROLL)),
        _ => return Ok(None),
    }))
}

/// A ref, or a place in the last screenshot in one form: "300, 200" as "300,200".
fn place(target: &str) -> Result<String, Value> {
    let Some((x, y)) = target.split_once(',') else {
        return Ok(target.into());
    };
    match (x.trim().parse::<u32>(), y.trim().parse::<u32>()) {
        (Ok(x), Ok(y)) => Ok(format!("{x},{y}")),
        _ => Err(refuse(&format!(
            "{target:?} isn't a place: give it as X,Y, in pixels of your last screenshot."
        ))),
    }
}

/// The keys held through a click, from "Shift" or "Meta+Shift".
fn held(with: Option<&str>) -> Result<Vec<&'static str>, Value> {
    with.map_or(Ok(vec![]), |m| {
        (key_of(&format!("{m}+A")).ok())
            .map(|(_, held)| held)
            .filter(|held| !held.is_empty())
            .ok_or_else(|| {
                refuse("--with takes Shift, Meta, Alt or Control, joined as Meta+Shift.")
            })
    })
}

/// A file to upload by its real path, so the card names what the site gets and not a link to it.
fn file(path: &str) -> Result<String, Value> {
    let at = std::path::Path::new(path);
    (at.is_absolute().then(|| at.canonicalize().ok()).flatten())
        .filter(|real| real.is_file())
        .and_then(|real| real.to_str().map(String::from))
        .ok_or_else(|| {
            refuse(&format!(
                "There is no file {path:?} to upload: give each by its whole path, from the disk's root."
            ))
        })
}

/// The words of `op[k]`, a list.
fn list<'a>(op: &'a Value, k: &str) -> Vec<&'a str> {
    (op[k].as_array().into_iter().flatten())
        .filter_map(Value::as_str)
        .collect()
}

/// The card's question where one of these acts has its own; `name` is the control's, if it has one.
pub(super) fn question(
    op: &Value,
    sensitive: &str,
    name: Option<&str>,
    site: &str,
) -> Option<String> {
    let on = name.unwrap_or("this");
    match (op["op"].as_str()?, sensitive) {
        // Written escaped, so a name can't change how the card reads.
        ("upload", "send" | "action") => {
            let names: Vec<String> = (list(op, "files").iter())
                .map(|f| format!("{:?}", f.rsplit(['/', '\\']).next().unwrap_or(f)))
                .collect();
            Some(format!("Upload {} to {site}?", names.join(", ")))
        }
        ("drag", "action") => Some(format!("Drag {on} on {site}?")),
        ("type", "action") if op["options"].is_array() => Some(match name {
            Some(name) => format!("Choose in {name} on {site}?"),
            None => format!("Choose from a list on {site}?"),
        }),
        ("click", "action") if op["button"] == "right" => {
            Some(format!("Right-click {on} on {site}?"))
        }
        ("click", "action") if op["count"] == 2 => Some(format!("Double-click {on} on {site}?")),
        _ => None,
    }
}

/// What one of these acts would do, for its card; None where a plain one's words do.
pub(super) fn details(op: &Value, sensitive: &str, what: &str) -> Option<String> {
    let answers = match (op["answer"].as_str(), op["confirm"] == true) {
        (Some(a), _) => format!(", and answers \u{201c}{a}\u{201d} when the page asks for text"),
        (None, true) => ", and answers OK when the page asks to confirm".into(),
        _ => String::new(),
    };
    match op["op"].as_str()? {
        "click" => {
            let does = match (op["button"] == "right", op["count"] == 2) {
                (true, _) => "Right-clicks",
                (_, true) => "Double-clicks",
                _ => "Clicks",
            };
            let with = match list(op, "modifiers").join(" and ") {
                m if m.is_empty() => m,
                m => format!(" with {m} held"),
            };
            Some(format!("{does} {what}{with}{answers}."))
        }
        "drag" => Some(format!(
            "Drags on the page; it starts or ends on {what}{answers}."
        )),
        "upload" => {
            let files: Vec<String> = (list(op, "files").iter())
                .map(|f| format!("{f:?}"))
                .collect();
            Some(format!(
                "Gives the site {} through {what}.",
                files.join(", ")
            ))
        }
        "type"
            if op["options"].is_array()
                && !matches!(sensitive, "credentials" | "card" | "oneTimeCode") =>
        {
            Some(format!(
                "Chooses \u{201c}{}\u{201d} in {what}.",
                op["text"].as_str().unwrap_or("")
            ))
        }
        _ => None,
    }
}
