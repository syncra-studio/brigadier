//! The relay [D89, D100]: what a session's agent pulls through `brigadier` instead of loading it,
//! a naked worker's only way to them: the user's own skills, read only from each agent's own
//! folders, and past sessions.

pub mod instructions;
pub(crate) mod mockup;
mod show;
pub(crate) mod skills;

use brigadier_core as core;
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
            "brigadier notes [<id>] [--json]\n\nThe user's notes in your project, pinned first, then the newest: id, name and first line. With an id, prints that note whole and its file. Read only: change a note only when the user asks, by editing its file.",
            &[],
            &[],
        ),
        "skill" => (
            "brigadier skill [<name>] [--json]
brigadier skill run <name> [--on claude|codex|opencode] [--timeout S] [<args>…]

The user's skills and the agents' own commands: Brigadier's library for this project first, then each
agent's, each marked with the agents it runs on, less those removed or off for it in Settings › Plugins.
With a name, prints that skill's SKILL.md whole and its folder; read its other files there yourself.
`run` runs one on the agent that has it (--on picks one), in your folder, and waits for its result,
up to S seconds (600 by default and at most): give your shell call that long. It runs at your level,
and its prompts and questions come to you: answer with `brigadier send <id> --allow`, `--deny
\"<reason>\"` or `\"<answer>\"`, then `brigadier wait <id>`. Your stop stops it.",
            &[],
            &[],
        ),
        "search" => (
            "brigadier search \"<words>\" [--in <id>] [--from F] [--file <path>] [--json]

Every session's past, yours and archived ones too (a worker's: its own session tree only): the messages, tool calls and errors holding every
word, newest first, each with its local time under a reference like s-abc#123 that `brigadier read s-abc#123` opens.
With none and two words or more, the closest by any of them, best first, under a line saying so.
--in keeps one session, --from one sender (user, agent, worker, peer, tool, error, brigadier: its own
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
so, and the user signs in again in Brigadier (Settings › Plugins). An account's connector (`list` says
so) is called through a short child of its agent: slower, and what it prints is that child's reply.",
            &[],
            &[],
        ),
        "show" => (
            "brigadier show [<file>[:<line>] | <url>] [--json]

Shows the user a file of your checkout in the file viewer, at its line, or a web page (http or https,
such as your dev server's) in a browser tab of your session, one already on that page reused. A
file:// or other address isn't shown: to show an .html file rendered, serve it and show its address.
A worker's tab opens behind; the user sees it in your session's tabs. Alone, `brigadier show` lists
your session's tabs (files at their line, pages, terminals, previews, the device view) and says which
one is in front; it changes nothing.",
            &[],
            &[],
        ),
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
        "mockup" => (
            "brigadier mockup \"<what>\" --title \"<two or three words>\" [--count N] [--direction] [--ref <link|image>]… [--another] [--reuse <session>] [--json]

Before a big UI change (a new screen, a redesign, a layout across screens), before you build it or ask
design questions about it, and never for a small fix, offer the user a mockup on a card: \"Want a
mockup first?\" 3 variants / 2 variants / 1 variant and an open free text field for a count, directions, or asking to skip mockups and just build.
<what> is the change, in a line the user reads; --title, the feature's short name (\"Notes empty state\"), names its tab, card and worker. It waits up to 5 minutes and prints
what the pick did. On a count, a mockup worker draws that many variants and the user compares them in its own tab;
the variant they pick there is wired in by that worker, so don't build the change yourself. Brigadier gives that worker
the user's latest message about it as they wrote it, apart from your line, so keep <what> short and never rewrite their words into a spec.
--direction: only when the user's own words ask for a new look, style, direction or redesign. Each variant is then
a different direction free of the repo's components, one key screen each; the one they go with is drawn as the whole flow
next, and only that is wired in. Without it, the variants are drawn from the app's own components.
--ref <link|image file>, once for each link or image the user gave: the worker anchors the variants on it.
The field's words come back: if they ask to skip mockups, build it; otherwise start the mockup from them
with the --answer <id> and --count (their number, else 3) that message gives. Outside that field, --count N (1 to 6) only when the user's own message names how many
variants (\"show me 3 options\"): no card, it starts at once. \"A mockup\" names none: offer the card. --reuse <session>: another session already drew this
change; the card offers its mockup.
One mockup per change: while one of yours is open (starting, drawing, ready or waiting on notes), another is refused.
Everything the user says about it goes to the open one: when they name their pick in your chat, pass it on with
--use A [--note \"<their changes>\"], never as a message, so its tab follows; anything else they say about it, a change, a
new look, \"none of these\", with --note \"<their words>\" [--ref <link|image>]… alone: it draws the next round, and you never
build it. Only for a different change, pass --another. --of <worker> says which mockup when several wait, and which of the session's with --reuse.
`brigadier mockup status [--of <id|worker>] --json`: the mockup as the user sees it now, its one
record: status, kind, rounds (a new direction's each a direction or a flow round) and variants, pick, review, the sessions that show it and its cards.
A mockup worker reports each variant: --round N --variant A…F --name \"<name>\" --why \"<line>\"
--url <page> (or --file <one html file>) [--shot <png>], each step it starts with
--doing \"<a few words>\", and --real <url> once the pick is wired in. Brigadier loads each page itself before the user sees it.",
            &["--title", "--count", "--answer", "--reuse", "--of", "--round", "--variant", "--name", "--why", "--url", "--file", "--shot", "--real", "--doing", "--use", "--note", "--ref"],
            &["--direction", "--another"],
        ),
        "instructions" => (
            "brigadier instructions [--json]\n\nThe user's global rule files (Claude Code's CLAUDE.md, Codex's AGENTS.md, and OpenCode's for an OpenCode agent) and this project's CLAUDE.md and AGENTS.md from its repo root down to your folder, each whole with the files it names by @path. Run it before your first step on a task and follow them as if written in your instructions.",
            &[],
            &[],
        ),
        "terminal" => (crate::tabs::terminal::agent::HELP, &[], &[]),
        _ => return None,
    })
}

/// `mcp` and `terminal`, their own words past the command: its help, or its reply as asked, JSON or capped text.
pub fn worded(data: &Path, me: &str, args: &[String]) -> Value {
    let json = args.iter().any(|a| a == "--json");
    if args.iter().any(|a| a == "--help") {
        return json!({"ok": true, "text": spec(&args[0]).map_or("", |s| s.0)});
    }
    let words: Vec<&str> = (args.iter().skip(1))
        .map(String::as_str)
        .filter(|a| *a != "--json")
        .collect();
    let mut reply = match args[0].as_str() {
        "terminal" => crate::tabs::terminal::agent::run(data, me, &words),
        _ => crate::mcp::run(data, me, &words),
    };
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

/// Runs a relay command, or None for another.
pub fn run(
    data: &Path,
    me: &str,
    cmd: &str,
    arg: Option<&str>,
    value: &dyn Fn(&str) -> Option<String>,
    rows: &[Value],
    here: &dyn Fn() -> bool,
) -> Option<Value> {
    match cmd {
        "mockup" => Some(mockup::run(data, me, arg, value, here)),
        "skill" => Some(skill(data, me, arg)),
        "notes" => Some(notes(data, me, arg)),
        "search" => Some(crate::index::found(
            data,
            me,
            arg.unwrap_or(""),
            value,
            rows,
        )),
        "show" => Some(show::show(data, me, arg.unwrap_or(""))),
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

/// The caller's project's notes, or one whole, read only [D913 D921].
fn notes(data: &Path, me: &str, id: Option<&str>) -> Value {
    use crate::attach::note;
    let Some(id) = id else {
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
        let text = if text.is_empty() {
            "No notes.\n".into()
        } else {
            text
        };
        return json!({"ok": true, "notes": list, "text": text + "`brigadier notes <id>` prints one."});
    };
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

/// The `description:` of a SKILL.md's front matter, on one line; a `>` or `|` block's lines joined.
pub(crate) fn described(text: &str) -> String {
    let front = text
        .strip_prefix("---")
        .and_then(|t| t.split("\n---").next());
    let mut lines = front.into_iter().flat_map(str::lines);
    let Some(first) = lines.find_map(|l| l.strip_prefix("description:")) else {
        return String::new();
    };
    let first = first.trim();
    let d = match first.starts_with(['>', '|']) {
        true => (lines
            .take_while(|l| l.starts_with([' ', '\t']))
            .map(str::trim))
        .collect::<Vec<_>>()
        .join(" "),
        false => first.trim_matches(['"', '\'']).to_string(),
    };
    d.chars().take(200).collect()
}

/// `text` cut to 15 KB from its end, saying `rest`.
fn head(mut text: String, rest: &str) -> String {
    if text.len() > 15 << 10 {
        let mut at = 15 << 10;
        while !text.is_char_boundary(at) {
            at -= 1;
        }
        text.truncate(at);
        text += &format!("\n[cut; {rest}]");
    }
    text
}

const FOOT: &str = "`brigadier skill <name>` prints one; `brigadier skill run <name>` runs it on an agent in its [ ].";

/// `skill`: the list, or one whole.
fn skill(data: &Path, me: &str, name: Option<&str>) -> Value {
    let (all, hidden) = skills(data, me);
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
        let mut text: String = match list.is_empty() {
            true => "No skills.\n".into(),
            false => (list.iter())
                .map(|k| {
                    let on: Vec<&str> = (k["on"].as_array().into_iter().flatten())
                        .filter_map(Value::as_str)
                        .collect();
                    let description = k["description"].as_str().unwrap_or("");
                    format!("{}  [{}]  {description}\n", name(k), on.join(", "))
                })
                .collect(),
        };
        // The reply's cap cuts from the start, so past it the names alone: none goes unseen.
        // shortcut: thousands of names still pass the cap; page the list if a library gets there.
        if text.len() + FOOT.len() > crate::agent::CAP {
            let names: Vec<String> = list.iter().map(name).collect();
            text = format!(
                "{} skills; too many to describe here:\n{}\n",
                names.len(),
                names.join(", ")
            );
        }
        return json!({"ok": true, "skills": list, "text": text + FOOT});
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
        let error = match hidden.why(name) {
            Some(why) => format!("The skill {name:?} is {why} in Settings › Plugins."),
            None => format!("No skill {name:?}. `brigadier skill` lists them."),
        };
        return json!({"ok": false, "error": error});
    };
    let Some(path) = k["path"].as_str() else {
        let text = format!(
            "/{name} is an agent's own command, with no file to read: `brigadier skill run {name}` runs it."
        );
        return json!({"ok": true, "name": name, "text": text});
    };
    let folder = Path::new(path)
        .parent()
        .map(|p| p.display().to_string())
        .unwrap_or_default();
    // The reply's cap cuts from the start; a skill is read from its start.
    let text = head(read(k), &format!("the rest is in {path}"));
    json!({"ok": true, "name": name, "path": path, "folder": folder,
        "text": format!("{text}\n\n[Its folder: {folder}]")})
}

/// An archive entry's sender as `read` names it.
pub(crate) fn sender(e: &core::archive::Entry) -> String {
    match e.from {
        "worker" => format!("result from {}", e.who),
        "peer" => format!("message from {}", e.who),
        "tool" if e.who.is_empty() => "files changed".into(),
        "tool" => format!("tool {}", e.who),
        "summary" => format!("summary written by {}", e.who),
        "answer" => format!("answer given by {}, not the user", e.who),
        "decided" => "decided by Overnight, not the user".into(),
        "brigadier" if e.who.is_empty() => "Brigadier".into(),
        "brigadier" => format!("Brigadier on {}", e.who),
        f => f.into(),
    }
}

/// The session's archive, oldest first: a fork's inherited copy, then its own active branch [D103].
/// Without `steps`, only the messages: the user's, other senders' and its agent's texts.
pub(crate) fn archive(data: &Path, id: &str, steps: bool) -> Vec<core::archive::Entry> {
    let mut all = core::archive::read(&core::session_dir(data, id)).unwrap_or_default();
    all.retain(|e| steps || matches!(e.from, "user" | "agent" | "worker" | "peer"));
    all
}

/// `row` is the session's own index row: its agent and project head what's read.
pub(crate) fn read(
    data: &Path,
    id: &str,
    row: &Value,
    at: Option<&str>,
    last: u64,
    user: bool,
) -> Value {
    // A step's reference from a hand-off opens its whole output, from the log [D485].
    let dir = core::session_dir(data, id);
    if let Some((at, (tool, out))) = at.and_then(|at| Some((at, core::archive::output(&dir, at)?)))
    {
        // The text is cut once, from its start, as any reply's; the JSON's copy here.
        let text = format!("[{id}#{at} output of {tool}]\n{}\n", out.trim_end());
        let out = crate::agent::cap(out.trim_end());
        let list = vec![
            json!({"ref": format!("{id}#{at}"), "from": format!("output of {tool}"), "text": out, "files": []}),
        ];
        return opened(data, id, row, text, list, 0);
    }
    let mut all = archive(data, id, at.is_some());
    // An answer's, in its place among the rest.
    if let Some(e) = at
        .filter(|at| all.iter().all(|e| e.at != *at))
        .and_then(|at| core::archive::answered(&dir, at))
    {
        // Log order: a fork's inherited lines, then its own frames.
        let key = |e: &core::archive::Entry| match e.at.strip_prefix('i') {
            Some(n) => (0, n.parse().unwrap_or(0u64)),
            None => (1, e.at.parse().unwrap_or(0)),
        };
        all.insert(all.partition_point(|x| key(x) < key(&e)), e);
    }
    if user {
        all.retain(|e| e.from == "user");
    }
    // Around a reference: `last` entries on each side of it.
    let (from, to) = match at {
        Some(at) => {
            let Some(i) = all.iter().position(|e| e.at == at) else {
                return crate::agent::refuse(&format!(
                    "{id} has no #{at}. `brigadier search` gives references."
                ));
            };
            let j = all.iter().rposition(|e| e.at == at).unwrap_or(i);
            (
                i.saturating_sub(last as usize),
                (j + 1 + last as usize).min(all.len()),
            )
        }
        None => (all.len().saturating_sub(last as usize), all.len()),
    };
    let shown = &all[from..to];
    let mut text: String = (shown.iter())
        .map(|e| crate::agent::read::shown(data, id, e))
        .collect();
    if from > 0 && at.is_none() {
        let flag = if user { " --user" } else { "" };
        let (want, most) = (last + from as u64, crate::agent::LAST_MOST);
        let n = want.min(most);
        let more = (n > last).then(|| format!("; brigadier read {id} --last {n}{flag}"));
        let older = (want > most).then_some("; `brigadier search` finds older ones");
        let (more, older) = (more.unwrap_or_default(), older.unwrap_or_default());
        text = format!("[{from} earlier{more}{older}]\n\n{text}");
    }
    let list: Vec<Value> = (shown.iter())
        .map(|e| json!({"ref": format!("{id}#{}", e.at), "from": sender(e), "ts": e.ts, "asked": e.asked, "text": e.text, "files": crate::agent::read::files(data, id, e)}))
        .collect();
    opened(data, id, row, text, list, from)
}

/// What `read` opened, under a line naming the session's agent and project.
pub(crate) fn opened(
    data: &Path,
    id: &str,
    row: &Value,
    text: String,
    list: Vec<Value>,
    from: usize,
) -> Value {
    let agent = row["backend"].as_str().unwrap_or("");
    let project = (row["project"].as_str())
        .and_then(|p| {
            core::projects::list(data)
                .ok()?
                .into_iter()
                .find(|x| x.id == p)
        })
        .map(|p| p.name);
    let place = project
        .as_ref()
        .map_or("no project".into(), |p| format!("project {p}"));
    let text = format!("[{id}: {agent}, {place}]\n\n{text}");
    json!({"ok": true, "agent": agent, "project": project, "messages": list, "earlier": from, "text": text})
}
