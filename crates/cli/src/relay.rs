//! The relay [D89, D100]: what a session's agent pulls through `brigadier` instead of loading it,
//! a naked worker's only way to them: the user's own skills, read only from each agent's own
//! folders, and past sessions.

mod context;
pub(crate) mod guides;
pub mod instructions;
pub(crate) mod mockup;
mod read;
mod show;
pub(crate) mod skills;

pub(crate) use read::{archive, opened, pack_many, read, sender};

use brigadier_core::{self as core, library::described};
use serde_json::{Value, json};
use skills::all as skills;
use std::path::Path;

pub(crate) type Spec = (
    &'static str,
    &'static [&'static str],
    &'static [&'static str],
);

/// Each relay command's help, its value flags and its plain flags.
pub fn spec(cmd: &str) -> Option<Spec> {
    Some(match cmd {
        "notes" => (
            "brigadier notes [<id>] [--json]
brigadier notes add \"<title>\" \"<text>\" [--json]
brigadier notes add \"<title>\" - | --file <path> [--json]

The user's notes in your project, pinned first, then the newest: id, name and first line. With an id, prints that note whole and its file.
`add` (leads only) makes a note in your project, or in none when this chat has none; pass `-` (or pipe stdin) or `--file <path>` for long text. Add or change a note (by editing its file) only when the user asks.",
            &[],
            &[],
        ),
        "skill" => (
            "brigadier skill [<name> [<args>…]] [--json]
brigadier skill run <name> [--on <agent>] [--timeout S] [<args>…]

The user's skills and the agents' own commands: Brigadier's library for this project first, then each
agent's, each marked with the agents it runs on, less those removed or off for it in Settings › Plugins.
With a name, prints that skill to follow, its arguments filled in, and its folder; read its other files there yourself.
`run` runs one on the agent that has it (--on picks one), in your folder, and waits for its result,
up to S seconds (600 by default and at most): give your shell call that long. It runs at your level,
and its prompts and questions come to you: answer with `brigadier send <id>#<request> --allow`, `--deny
\"<reason>\"` or `\"<answer>\"`, then `brigadier wait <id>`. Your stop stops it.",
            &[],
            &[],
        ),
        "search" => (
            "brigadier search \"<words>\" [--in <id>] [--from F] [--file <path>] [--json]

Every session's past, archived ones too; for a worker, only its own, its lead's and the lead's
workers'. Gives the messages, tool calls and errors holding every word, newest first, each with its local time under a reference like s-abc#123 that `brigadier read s-abc#123` opens.
With none and two words or more, the closest by any of them, best first, under a line saying so.
--in keeps one session, --from one sender (user, answer, agent, worker, peer, tool, output, error, brigadier: its own
lines, as a worker's start and end), --file the steps
that touched a file (words may then be left out). A newer message may revise an older one: read on.
A hit naming a worker that has a newer entry from or on it says so: newer: <worker> → <reference>.",
            &["--in", "--from", "--file"],
            &[],
        ),
        "mcp" => (
            "brigadier mcp list | tools <server> [<tool>] | call <server> <tool> ['<json>'] [--json]

The user's MCP servers: Brigadier's library for this project first, then every agent's own config,
the same on every agent: `list` names them, `tools <server>` lists its tools, with a tool's name
its input schema, `call` runs one tool with the JSON object of its arguments (none: {}) and prints what it
answered. One connection per server is kept for you while you use it, so what a call opens stays
good for your next call. A library server uses Brigadier's one sign-in; one whose sign-in ended says
so: `brigadier offer mcp <server>` asks the user to sign in again. Connectors from the user's agent
accounts are off until the user turns them on (`brigadier offer connectors`); one (`list` says so) is
called through a short child of its agent: slower, and what it prints is that child's reply.
A server may ask the user something during a call, which then waits up to 10 minutes for them: give your
shell call that long and don't stop it.
A server that drives its own browser is refused while agents browse in Brigadier's: if the user asked for
it, add --asked \"<their words>\" to each `tools` and `call`.",
            &[],
            &[],
        ),
        "show" => (show::HELP, &[], &["--behind", "--keep"]),
        "now" => (
            "brigadier now [--page N] [--json]\n\nLive factual state of your own session right now: newest message and turn status, every user decision, rule, answer, kept line and worker brief whole, open to-dos, earlier replies and recent talk (words only), recent steps, running/waiting items, git state, and search pointers. Paginates automatically under your CLI's shell output limit; use `--page N` when a page names a next page.",
            &["--page"],
            &[],
        ),
        "context" => (context::HELP, &[], &[]),
        "repo" => (
            "brigadier repo <name> [--json]

This chat's project is a folder of git repos, each named on your map by its path in that folder.
Read and search repos where they are, but never change them there: before your first edit in a
repo, run `brigadier repo <name>`. It gives you your own copy of that repo on a branch of its own
and prints its folder; make every edit, command and commit in that folder. Run it again and you get
the same folder. Claim only a repo you are about to change, never one you are only looking at. A
worker's copy starts from its parent's branch in that repo, when the parent has one. A repo cloned
into the folder since this chat started is on the map from its next start.",
            &[],
            &[],
        ),
        "mockup" => (mockup::HELP, mockup::VALUES, &[]),
        "instructions" => (
            "brigadier instructions [--json]\n\nThe user's global rule files and this project's, from its repo root down to your folder, each whole with the files it names by @path. You start with them; this prints them again.",
            &[],
            &[],
        ),
        "terminal" => (crate::tabs::terminal::agent::HELP, &[], &[]),
        _ => return None,
    })
}

/// `mcp`, `notes` and `terminal`, their own words past the command: its help, or `run`'s reply as asked, JSON or capped text.
pub fn worded(args: &[String], run: impl FnOnce(&[&str]) -> Value) -> Value {
    let json = args.iter().any(|a| a == "--json");
    if args.iter().any(|a| a == "--help") {
        return json!({"ok": true, "text": spec(&args[0]).map_or("", |s| s.0)});
    }
    let words: Vec<&str> = (args.iter().skip(1))
        .map(String::as_str)
        .filter(|a| *a != "--json")
        .collect();
    let mut reply = run(&words);
    if json {
        reply.as_object_mut().map(|o| o.remove("text"));
    } else if reply["ok"] == true {
        // A server's answer is read from its start, as a skill is; a terminal's from its end.
        let text = reply["text"].as_str().unwrap_or("");
        let text = match args[0].as_str() {
            "mcp" => head(text.into(), "ask for less"),
            _ => crate::agent::cap(text),
        };
        reply = json!({"ok": true, "text": text});
    }
    reply
}

/// The caller's side, before the daemon: a page's file or folder, or `--dir`, found in the caller's folder
/// goes as its full path; one not there stays as typed, for the session's folder. Also resolves
/// `notes add` stdin or `--file <path>` in the caller's shell.
pub fn mockup_paths(mut args: Vec<String>) -> Vec<String> {
    if args.first().map(String::as_str) == Some("notes") {
        return crate::attach::note::resolve_input(args);
    }
    if args.first().map(String::as_str) != Some("mockup") {
        return args;
    }
    let Ok(here) = std::env::current_dir() else {
        return args;
    };
    let page = (args.get(1)).is_some_and(|a| matches!(a.as_str(), "look" | "show" | "built"));
    for i in 2..args.len() {
        let found = here.join(&args[i]);
        let ours = (page && i == 2 && found.exists()) || (args[i - 1] == "--dir" && found.is_dir());
        if ours && !args[i].contains("://") {
            args[i] = found.to_string_lossy().into_owned();
        }
    }
    args
}

/// Runs a relay command, or None for another.
pub fn run(
    data: &Path,
    me: &str,
    cmd: &str,
    arg: Option<&str>,
    value: &dyn Fn(&str) -> Option<String>,
    rows: &[Value],
    _here: &dyn Fn() -> bool,
) -> Option<Value> {
    match cmd {
        "skill" => Some(skill(data, me, arg, "")),
        "search" => Some(crate::index::found(
            data,
            me,
            arg.unwrap_or(""),
            value,
            rows,
        )),
        "show" => Some(show::show(
            data,
            me,
            arg.unwrap_or(""),
            value("--behind").is_some(),
            value("--keep").is_some(),
        )),
        "now" => Some({
            let page = value("--page")
                .or_else(|| arg.map(String::from))
                .map_or(Ok(1usize), |v| {
                    v.parse::<usize>()
                        .ok()
                        .filter(|&n| n >= 1)
                        .ok_or_else(|| format!("--page expects a positive page number, got {v:?}."))
                });
            match page {
                Err(e) => json!({"ok": false, "error": e}),
                Ok(page) => core::load(data, me)
                    .and_then(|spec| {
                        let f = core::fold(&spec.dir, true)?.fold;
                        core::handoff::now(&spec, &f, page)
                    })
                    .unwrap_or_else(|e| json!({"ok": false, "error": e.to_string()})),
            }
        }),
        "context" => Some(context::run(data, me)),
        "repo" => Some(
            core::load(data, me)
                .and_then(|spec| core::folder::claim(&spec, arg.unwrap_or("")))
                .map_or_else(
                    |e| json!({"ok": false, "error": e.to_string()}),
                    |text| json!({"ok": true, "text": text}),
                ),
        ),
        _ => None,
    }
}

/// The caller's project's notes: list, read one whole, or (leads only) add one [D913 D921].
pub fn notes(data: &Path, me: &str, words: &[&str]) -> Value {
    use crate::attach::note;
    let wrong = |why: &str| {
        let guide = spec("notes").map_or("", |s| s.0);
        let said: Vec<&str> = (["notes"].iter().chain(words)).copied().collect();
        crate::agent::refuse(&crate::agent::form::taught(why, guide, &said))
    };
    if words.is_empty() {
        let list = note::listed(data, me, None).unwrap_or_default();
        let text: String = (list.iter())
            .map(|n| {
                format!(
                    "{}  {}  {}\n",
                    n["id"].as_str().unwrap_or(""),
                    note::shown_name(n),
                    n["preview"].as_str().unwrap_or("")
                )
            })
            .collect();
        let body = if text.is_empty() {
            "No notes.\n".into()
        } else {
            text
        };
        return json!({"ok": true, "notes": list, "text": body + "`brigadier notes <id>` prints one."});
    }
    if words[0] == "add" {
        if crate::workers::link(data, me).is_some() {
            return crate::agent::refuse("Only a lead adds notes, and only when the user asks.");
        }
        return match &words[1..] {
            [title, "--file", path] if !matches!(*title, "--file" | "-") => {
                crate::agent::refuse(&format!("Couldn't read note file {path:?}."))
            }
            [_, "--stdin", err] => {
                crate::agent::refuse(&format!("Couldn't read note text from stdin: {err}."))
            }
            [title, body] if !matches!(*title, "--file" | "-") && *body != "--file" => {
                match note::add(data, me, title, body) {
                    Ok(mut r) if r["ok"] == true => {
                        let (id, name) = (
                            r["id"].as_str().unwrap_or(""),
                            r["name"].as_str().unwrap_or(""),
                        );
                        r["text"] = format!("Added note {id} \"{name}\".").into();
                        r
                    }
                    Ok(r) => r,
                    Err(e) => crate::agent::refuse(&e.to_string()),
                }
            }
            _ => wrong("It takes a title and a text."),
        };
    }
    if words.len() > 1 || words[0].starts_with('-') {
        return wrong("It takes one note's id, or add.");
    }
    let id = words[0];
    match note::text_of(data, me, id) {
        Ok(Some((path, text))) => {
            let images = note::images_of(&path, &text);
            let mut said = format!("{}\n\n{text}", path.display());
            if !images.is_empty() {
                said += "\n\nIts images, in order; open them by path:\n";
                for (alt, image) in &images {
                    said += &format!("{alt}: {}\n", image.display());
                }
            }
            let images: Vec<Value> = (images.iter())
                .map(|(alt, path)| json!({"alt": alt, "path": path}))
                .collect();
            json!({"ok": true, "path": path, "images": images, "text": said})
        }
        Ok(None) => {
            json!({"ok": false, "error": format!("No note {id:?}. `brigadier notes` lists them.")})
        }
        Err(e) => json!({"ok": false, "error": e.to_string()}),
    }
}

/// `text` cut to 15 KB from its end, saying `rest`.
fn head(mut text: String, rest: &str) -> String {
    if text.len() > 15 << 10 {
        text.truncate(text.floor_char_boundary(15 << 10));
        text += &format!("\n[cut; {rest}]");
    }
    text
}

const FOOT: &str = "`brigadier skill <name>` prints one";
const RUNS: &str = "; `brigadier skill run <name>` runs it on an agent in its [ ]";

/// `skill`: the list, or one whole with `args` filled in.
pub(crate) fn skill(data: &Path, me: &str, name: Option<&str>, args: &str) -> Value {
    let (all, hidden) = skills(data, me);
    let runs = crate::workers::link(data, me).is_none_or(|l| !l.skill_run());
    let read =
        |k: &Value| std::fs::read_to_string(k["path"].as_str().unwrap_or("")).unwrap_or_default();
    let Some(name) = name else {
        let list: Vec<Value> = (all.iter())
            .map(|k| {
                let said = (k["description"].as_str()).filter(|d| !d.is_empty());
                let description = said.map_or_else(|| described(&read(k)), String::from);
                json!({"name": k["name"], "description": description, "path": k["path"], "on": k["on"]})
            })
            .collect();
        let name = |k: &Value| k["name"].as_str().unwrap_or("").to_string();
        let lines = |list: &[Value]| -> String {
            (list.iter())
                .map(|k| {
                    let on: Vec<&str> = (k["on"].as_array().into_iter().flatten())
                        .filter_map(Value::as_str)
                        .collect();
                    let description = k["description"].as_str().unwrap_or("");
                    format!("{}  [{}]  {description}\n", name(k), on.join(", "))
                })
                .collect()
        };
        let mut text = match list.is_empty() {
            true => "No skills.\n".into(),
            false => lines(&list),
        };
        // The reply's cap cuts from the start, so past it the user's own described and the rest by
        // name, else every one by name: none goes unseen.
        // shortcut: thousands of names still pass the cap; page the list if a library gets there.
        let yours = all.iter().take_while(|k| k["yours"] == true).count();
        let foot = format!("{FOOT}{}.", if runs { RUNS } else { "" });
        let cap = crate::agent::cap_for(data, me);
        for described in [yours, 0] {
            if text.len() + foot.len() > cap {
                let (yours, rest) = list.split_at(described);
                let names: Vec<String> = rest.iter().map(name).collect();
                text = format!(
                    "{}{} {}skills; too many to describe here:\n{}\n",
                    lines(yours),
                    names.len(),
                    if yours.is_empty() { "" } else { "more " },
                    names.join(", ")
                );
            }
        }
        return json!({"ok": true, "skills": list, "text": text + &foot});
    };
    // A plugin's skill by its own name too, when one plugin has it: `ponytail` is `ponytail:ponytail`.
    let own = |k: &&Value| {
        k["name"]
            .as_str()
            .is_some_and(|n| n.rsplit_once(':').is_some_and(|(_, s)| s == name))
    };
    let by_own = || {
        Some(all.iter().filter(own))
            .filter(|m| m.clone().count() == 1)?
            .next()
    };
    let Some(k) = all.iter().find(|k| k["name"] == name).or_else(by_own) else {
        let none = || format!("No skill {name:?}. `brigadier skill` lists them.");
        let error = hidden.said(name).unwrap_or_else(none);
        return json!({"ok": false, "error": error});
    };
    let Some(path) = k["path"].as_str() else {
        let then = match runs {
            true => format!("`brigadier skill run {name}` runs it."),
            false => "it can't run here.".into(),
        };
        let text = format!("/{name} is an agent's own command, with no file to read: {then}");
        return json!({"ok": true, "name": name, "text": text});
    };
    let file = Path::new(path);
    let run = core::load(data, me).ok().and_then(|spec| {
        core::allowed::skill(&spec, file);
        let f = core::fold(&spec.dir, true).ok()?.fold;
        Some(core::as_run(
            &spec,
            &f,
            core::rebirth::backend(&spec, &f),
            None,
        ))
    });
    let Some(text) = core::library::skill::text(run.as_ref(), name, file, args) else {
        return json!({"ok": false, "error": format!("Couldn't read {path}.")});
    };
    let asked = match core::library::only_asked(file, &read(k)) {
        true => "Only the user starts this skill: follow it only if they asked for it.\n",
        false => "",
    };
    // The reply's cap cuts from the start; a skill is read from its start.
    let text = head(format!("{asked}{text}"), &format!("the rest is in {path}"));
    json!({"ok": true, "name": name, "path": path, "folder": file.parent(), "text": text})
}
