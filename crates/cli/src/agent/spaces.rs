//! `brigadier spaces`: where the user's spaces, projects, folders and chats are, for any agent; a
//! lead's changes to them, when the user asks, through the app's own `space` and `folder`
//! commands (crate::spaces), so every check, lock and tidy stays in one place. A change answers
//! `changed`, and the daemon pushes the lists before the reply.

use super::{refuse, str_of};
use brigadier_core::projects;
use brigadier_core::spaces::{self, INBOX, Saved};
use serde_json::{Value, json};
use std::path::Path;
use view::View;

mod view;

pub(super) const HELP: &str = include_str!("spaces.txt");

/// The value flags each verb takes; `--chat` and `--project` may repeat.
const VALUES: [&str; 14] = [
    "--icon",
    "--colour",
    "--intensity",
    "--project",
    "--name",
    "--fold",
    "--space",
    "--parent",
    "--live",
    "--chat",
    "--open",
    "--head",
    "--failed",
    "--unresolved",
];

/// The words and flags given, past `spaces`.
struct Args<'a> {
    words: Vec<&'a str>,
    values: Vec<(&'a str, &'a str)>,
}

impl Args<'_> {
    fn one(&self, k: &str) -> Option<&str> {
        self.values.iter().find_map(|&(n, v)| (n == k).then_some(v))
    }
    fn all(&self, k: &str) -> Vec<&str> {
        (self.values.iter())
            .filter_map(|&(n, v)| (n == k).then_some(v))
            .collect()
    }
}

fn parse(args: &[String]) -> Result<Args<'_>, Value> {
    let mut out = Args {
        words: vec![],
        values: vec![],
    };
    let mut rest = args.iter().skip(1).map(String::as_str);
    while let Some(a) = rest.next() {
        if VALUES.contains(&a) {
            let v = rest
                .next()
                .ok_or_else(|| refuse(&format!("{a} needs a value.")))?;
            out.values.push((a, v));
            // `--fold <project> on|off`: its project, then its state.
            if a == "--fold" {
                let on = (rest.next())
                    .filter(|on| matches!(*on, "on" | "off"))
                    .ok_or_else(|| refuse("--fold needs a project and on or off."))?;
                out.values.push(("--fold-on", on));
            }
        } else if a == "--conflicts" {
            out.values.push((a, ""));
        } else if a == "--json" {
        } else if a.starts_with("--") {
            return Err(refuse(&format!(
                "`{a}` isn't an option of `brigadier spaces`. `brigadier spaces --help` shows them."
            )));
        } else {
            out.words.push(a);
        }
    }
    Ok(out)
}

pub(super) fn run(data: &Path, me: &str, args: &[String], rows: &[Value]) -> Value {
    if args.iter().any(|a| a == "--help") {
        return json!({"ok": true, "text": HELP});
    }
    let json = args.iter().any(|a| a == "--json");
    let mut reply = parse(args)
        .and_then(|a| act(data, me, &a, rows))
        .unwrap_or_else(|e| e);
    if json {
        reply.as_object_mut().map(|o| o.remove("text"));
    } else if reply["ok"] == true {
        let text = super::cap(reply["text"].as_str().unwrap_or(""));
        // `changed` stays: the daemon pushes the lists on it.
        reply = json!({"ok": true, "changed": reply["changed"], "text": text});
    }
    reply
}

fn said(e: std::io::Error) -> Value {
    refuse(&e.to_string())
}

fn act(data: &Path, me: &str, a: &Args, rows: &[Value]) -> Result<Value, Value> {
    let saved = spaces::read(data).map_err(said)?;
    let list = projects::list(data).map_err(said)?;
    let view = View::new(&saved, &list, rows, me);
    let verb = a.words.first().copied().unwrap_or("list");
    let mutating = ["create", "edit", "order", "delete", "move", "folder"];
    if !mutating.contains(&verb) && (verb, a.words.len()) != (INBOX, 2) {
        return match (verb, a.words.get(1)) {
            ("list", None) => Ok(view.list()),
            ("show", Some(&INBOX)) | (INBOX, None) => Ok(view.list()),
            ("show", Some(s)) if a.words.len() == 2 => view.show(&view.space(s)?),
            ("show", _) => Err(refuse(
                "`brigadier spaces show` takes one space, by id or name.",
            )),
            (s, None) => view.show(&view.space(s)?),
            _ => Err(refuse("`brigadier spaces --help` shows its commands.")),
        };
    }
    if let Some(l) = crate::workers::link(data, me) {
        let role = if l.review["of"].is_string() {
            "a reviewer"
        } else {
            "a worker"
        };
        return Err(refuse(&format!(
            "You're {role}. Only a lead changes spaces and folders, and only when the user asks; `brigadier spaces` shows them."
        )));
    }
    let word = |i: usize, what: &str| {
        (a.words.get(i).copied()).ok_or_else(|| {
            refuse(&format!(
                "Name the {what}. `brigadier spaces --help` shows how."
            ))
        })
    };
    let mut calls: Vec<Vec<String>> = vec![];
    let mut call = |words: &[&str]| calls.push(words.iter().map(|w| w.to_string()).collect());
    let done = match (verb, a.words.get(1).copied()) {
        ("create", _) => {
            let id = fresh("sp");
            let mut space = json!({"id": id, "name": word(1, "space")?, "folded": false});
            look(a, &mut space)?;
            let moving: Vec<String> = (a.all("--project").into_iter())
                .map(|p| view.project(p))
                .collect::<Result<_, _>>()?;
            let raw = space.to_string();
            let mut w = vec!["space", "add", &raw];
            w.extend(moving.iter().map(String::as_str));
            call(&w);
            format!("Made space {} ({id}).", str_of(&space, "name"))
        }
        (INBOX, Some(on @ ("on" | "off"))) => {
            call(&[
                "space",
                "edit",
                INBOX,
                &json!({"off": on == "off"}).to_string(),
            ]);
            format!("Turned All spaces {on}.")
        }
        (INBOX, _) => return Err(refuse("`brigadier spaces all on|off`.")),
        ("edit", _) => {
            let id = match word(1, "space")? {
                INBOX => INBOX.into(),
                s => view.space(s)?,
            };
            let mut edit = json!({});
            if let Some(n) = a.one("--name") {
                edit["name"] = n.into();
            }
            look(a, &mut edit)?;
            if edit.as_object().is_some_and(|o| !o.is_empty()) {
                call(&["space", "edit", &id, &edit.to_string()]);
            }
            if let (Some(p), Some(on)) = (a.one("--fold"), a.one("--fold-on")) {
                let p = view.project(p)?;
                if saved.of_project(&p) != id {
                    return Err(refuse("That project is in another space."));
                }
                call(&["space", "fold", &p, on]);
            }
            format!("Changed space {id}.")
        }
        ("order", _) => {
            let ids: Vec<String> = (a.words[1..].iter())
                .map(|s| view.space(s))
                .collect::<Result<_, _>>()?;
            let mut w = vec!["space", "order"];
            w.extend(ids.iter().map(String::as_str));
            call(&w);
            "Put the spaces in that order.".into()
        }
        ("delete", _) => {
            let id = view.space(word(1, "space")?)?;
            call(&["space", "delete", &id]);
            format!("Deleted space {id}; what it held went to the space beside it.")
        }
        ("move", Some(kind @ ("project" | "chat"))) => {
            let what = match kind {
                "project" => view.project(word(2, "project")?)?,
                _ => word(2, "chat")?.to_string(),
            };
            let to = view.space(word(3, "space")?)?;
            call(&["space", "put", &to, kind, &what]);
            format!("Moved {kind} {what} to space {to}.")
        }
        ("move", _) => return Err(refuse("`brigadier spaces move project|chat <id> <space>`.")),
        (_, Some("create")) => {
            let id = fresh("f");
            let here = view.here()["space"].as_str().map(String::from);
            let mut new = spot(a, &view, &saved, here)?;
            new["id"] = id.clone().into();
            new["name"] = word(2, "folder")?.into();
            new["live"] = match a.one("--live") {
                None => Value::Null,
                Some("pulls") => json!({"kind": "pulls"}),
                Some(l) if l.starts_with("runs:") => json!({"kind": "runs", "schedule": &l[5..]}),
                Some(_) => return Err(refuse("--live takes pulls or runs:<schedule-id>.")),
            };
            if new["live"].is_null() {
                new.as_object_mut().map(|o| o.remove("live"));
            }
            let raw = new.to_string();
            let mut w = vec!["folder", "add", &raw];
            w.extend(a.all("--chat"));
            call(&w);
            format!("Made folder {} ({id}).", str_of(&new, "name"))
        }
        (_, Some("edit")) => {
            let id = word(2, "folder")?;
            let mut edit = json!({});
            if let Some(n) = a.one("--name") {
                edit["name"] = n.into();
            }
            match a.one("--open") {
                Some(o @ ("true" | "false")) => edit["open"] = (o == "true").into(),
                Some(_) => return Err(refuse("--open takes true or false.")),
                None => {}
            }
            call(&["folder", "edit", id, &edit.to_string()]);
            format!("Changed folder {id}.")
        }
        (_, Some("move")) => {
            let id = word(2, "folder")?;
            let spot = spot(a, &view, &saved, None)?;
            call(&["folder", "move", id, &spot.to_string()]);
            format!("Moved folder {id}.")
        }
        (_, Some("delete")) => {
            let id = word(2, "folder")?;
            call(&["folder", "delete", id]);
            format!("Deleted folder {id}; its chats and folders went up a level.")
        }
        (_, Some("pulls")) => {
            let id = word(2, "space or folder")?;
            let mut w = vec!["folder", "pulls"];
            w.extend(&a.words[2..]);
            for &(flag, value) in &a.values {
                w.push(flag);
                w.extend((flag != "--conflicts").then_some(value));
            }
            call(&w);
            format!("Changed the pull requests {id} lists.")
        }
        (_, Some(put @ ("put" | "remove"))) => {
            let mut w = vec!["folder", "put"];
            let from = if put == "put" { 3 } else { 2 };
            w.push(if put == "put" {
                word(2, "folder")?
            } else {
                "--out"
            });
            w.extend(a.words.iter().skip(from));
            if w.len() == 3 {
                return Err(refuse("Name the chats by id."));
            }
            call(&w);
            match put {
                "put" => format!("Put {} chat(s) in folder {}.", w.len() - 3, w[2]),
                _ => format!("Took {} chat(s) out of their folders.", w.len() - 3),
            }
        }
        _ => {
            return Err(refuse(
                "`brigadier spaces --help` shows the folder commands.",
            ));
        }
    };
    if calls.is_empty() {
        return Err(refuse(
            "Nothing to change: `brigadier spaces --help` shows the options.",
        ));
    }
    let mut rev = Value::Null;
    for c in &calls {
        rev = crate::spaces::run(data, c).map_err(said)?["rev"].clone();
    }
    Ok(json!({"ok": true, "changed": true, "rev": rev, "text": done}))
}

/// A space by id, else by its one name, either case.
pub(super) fn space_id(saved: &Saved, word: &str) -> Result<String, Value> {
    if word == INBOX {
        return Err(refuse(
            "All spaces shows what every space holds and has nothing of its own: name one space.",
        ));
    }
    if let Some(s) = saved.spaces.iter().find(|s| s.id == word) {
        return Ok(s.id.clone());
    }
    let named: Vec<_> = (saved.spaces.iter())
        .filter(|s| s.name.eq_ignore_ascii_case(word))
        .collect();
    match named.as_slice() {
        [one] => Ok(one.id.clone()),
        [] => Err(refuse(&format!(
            "No space {word:?}. `brigadier spaces` lists them."
        ))),
        _ => Err(refuse(&format!(
            "More than one space is named {word:?}: name it by id."
        ))),
    }
}

/// `sp-<ms>-<rand>`, as the app makes them.
fn fresh(kind: &str) -> String {
    let ms = brigadier_frames::log::now_ms();
    format!("{kind}-{ms}-{}", &brigadier_core::adapters::uuid()[..4])
}

/// A space's look from its flags: an emoji or one of the app's icons, never a file.
fn look(a: &Args, space: &mut Value) -> Result<(), Value> {
    if let Some(i) = a.one("--icon") {
        if !(i.is_empty() || i.starts_with("emoji:") || i.starts_with("glyph:")) {
            return Err(refuse("--icon takes emoji:<emoji> or glyph:<name>."));
        }
        space["icon"] = i.into();
    }
    for (flag, key) in [("--colour", "colour"), ("--intensity", "intensity")] {
        if let Some(v) = a.one(flag) {
            let n: u8 = v
                .parse()
                .map_err(|_| refuse(&format!("{flag} takes a whole number.")))?;
            space[key] = n.into();
        }
    }
    Ok(())
}

/// Where a folder goes, at the top of its list: `--space`, else its parent's, else its
/// project's, else `at` (a new one's caller's space).
fn spot(a: &Args, view: &View, saved: &Saved, at: Option<String>) -> Result<Value, Value> {
    let project = a.one("--project").map(|p| view.project(p)).transpose()?;
    let parent = a.one("--parent");
    let space = match (
        a.one("--space"),
        parent.and_then(|p| saved.folder(p)),
        &project,
    ) {
        (Some(s), ..) => view.space(s)?,
        (_, Some(p), _) => p.space.clone(),
        (_, _, Some(p)) => saved.of_project(p).to_string(),
        _ => at.ok_or_else(|| refuse("Name its --space, --project or --parent."))?,
    };
    let place = brigadier_frames::log::now_ms();
    Ok(json!({"space": space, "project": project, "parent": parent, "place": place}))
}
