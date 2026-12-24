//! Scheduled chats from the phone, as the desktop's page sends them (`crates/cli/src/schedules.rs`).
//! Every change is signed afresh, and what a schedule starts passes `start`'s own row, so it never
//! does more than a chat the phone may start. A setup card's schedule stays the computer's (`offer`).

use super::allow::{Ctx, Fail, REFUSED, json_of, plain};
use super::fresh::{self, Need};
use super::rows::{branches, reference};
use serde_json::Value;

const EDIT: [&str; 6] = ["name", "when", "start", "same", "limit", "decide"];

pub(super) fn row(cx: &Ctx, args: &[String]) -> Result<Option<Need>, Fail> {
    let a = |i: usize| args.get(i).map(String::as_str).ok_or(REFUSED);
    match (a(1)?, args.len()) {
        ("list", 2) => Ok(None),
        ("next", 3) => json_of(a(2)?)?.is_object().then_some(None).ok_or(REFUSED),
        ("holds", 3) => plain(a(2)?).map(|()| None),
        ("on" | "off" | "run" | "archive" | "unarchive", 3) => {
            plain(a(2)?)?;
            Ok(fresh::signed(args))
        }
        ("add", 3 | 5) => {
            if args.len() == 5 {
                (a(3)? == "--after").then_some(()).ok_or(REFUSED)?;
                plain(a(4)?)?;
            }
            let given = json_of(a(2)?)?;
            plain(given["id"].as_str().ok_or(REFUSED)?)?;
            given["start"].is_array().then_some(()).ok_or(REFUSED)?;
            form(cx, args, &given, &["id", "on"])
        }
        ("edit", 4) => {
            plain(a(2)?)?;
            form(cx, args, &json_of(a(3)?)?, &[])
        }
        // `delete <id> --chats [--unmerged <chat>]…`
        ("delete", 4..) if a(3)? == "--chats" => {
            plain(a(2)?)?;
            for pair in args[4..].chunks(2) {
                match pair {
                    [flag, chat] if flag == "--unmerged" => plain(chat)?,
                    _ => return Err(REFUSED),
                }
            }
            Ok(fresh::signed(args))
        }
        _ => Err(REFUSED),
    }
}

/// The form's fields and no others; its `start` is checked, and uses the powers, of a new chat's.
fn form(cx: &Ctx, args: &[String], given: &Value, more: &[&str]) -> Result<Option<Need>, Fail> {
    let fields = given.as_object().ok_or(REFUSED)?;
    let known = |key: &String| EDIT.contains(&key.as_str()) || more.contains(&key.as_str());
    fields.keys().all(known).then_some(()).ok_or(REFUSED)?;
    let Some(start) = fields.get("start") else {
        return Ok(fresh::signed(args));
    };
    // A run gets its own id, command id and draft: these stand in for them, so one given twice is refused.
    let mut new: Vec<String> = ["start", "schedule", "--cid", "schedule", "--draft", "{}"]
        .map(String::from)
        .into();
    for word in start.as_array().ok_or(REFUSED)? {
        new.push(word.as_str().ok_or(REFUSED)?.into());
    }
    if new.iter().any(|word| word == "--draft-rev") {
        return Err(REFUSED);
    }
    keep_base(cx, &mut new);
    let mut need = None;
    super::start::start(cx, &new, &mut need, &mut false)?;
    Ok(need.and_then(|chat| fresh::powers(chat.powers, args)))
}

/// A branch a saved schedule of the same project already names may be gone since, and stays as the
/// desktop keeps it: for `start`'s check, one the project has stands in for it.
fn keep_base(cx: &Ctx, new: &mut [String]) {
    let after = |all: &[String], flag: &str| {
        let at = all.iter().position(|word| word == flag)? + 1;
        all.get(at).map(|value| (at, value.clone()))
    };
    let (Some((_, project)), Some((at, base))) = (after(new, "--project"), after(new, "--base"))
    else {
        return;
    };
    let raw = std::fs::read_to_string(cx.data.join("schedules.json")).unwrap_or_default();
    let saved: Value = serde_json::from_str(&raw).unwrap_or_default();
    let named = saved["schedules"].as_array().is_some_and(|all| {
        all.iter().any(|each| {
            let start: Vec<String> =
                serde_json::from_value(each["start"].clone()).unwrap_or_default();
            let is = |flag, value: &String| after(&start, flag).is_some_and(|(_, v)| v == *value);
            is("--project", &project) && is("--base", &base)
        })
    });
    if !named {
        return;
    }
    let repo = branches(cx, &project).unwrap_or_default();
    let mut has = repo["branches"].as_array().into_iter().flatten();
    if let Some(own) = has.find_map(|b| b.as_str().filter(|b| reference(b).is_ok())) {
        new[at] = own.into();
    }
}
