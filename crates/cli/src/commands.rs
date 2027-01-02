//! `commands <id>` or `commands @home --backend B [--project P]`: the / menu's list, the agent's own
//! commands as it last listed them. Kept per agent and project, so Home's draft and a session the
//! agent hasn't started in yet show it without starting a CLI [D2009, D2022]; never listed, its fixed ones
//! [D2098]. `commands <id> reveal <name>`
//! shows a listed one's file in Finder; `commands <id> picked <pick>` keeps a pick of the composer's `/` or `@`
//! menu, which the menus' likely picks come from;
//! `commands <id> server <name>` names the server a listed prompt comes from.

use super::{HOME_DRAFT, arg, flag};
use brigadier_core::message::kept;
use brigadier_core::{self as core, adapters, projects};
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let owner = arg(args, 1)?;
    if args.get(2).map(String::as_str) == Some("picked") {
        return keep_pick(data, arg(args, 3)?);
    }
    // Whichever agent listed it: a chip outlives its list, and its chat's agent.
    if args.get(2).map(String::as_str) == Some("server") {
        let name = arg(args, 3)?;
        let server = adapters::all().iter().find_map(|a| a.prompt_server(name));
        return Ok(json!({"ok": true, "server": server}));
    }
    let mut login_picked = false;
    let (backend, project, listed, run, keep) = if owner == HOME_DRAFT {
        let backend = flag(args, "--backend").unwrap_or_default().to_string();
        (
            backend,
            flag(args, "--project").map(String::from),
            None,
            None,
            false,
        )
    } else {
        let spec = core::load(data, owner)?;
        let f = core::fold(&spec.dir, true)?;
        // The agent its next turn goes to: one picked, else the one it runs on now [D90, D210].
        let backend = core::rebirth::next(&spec, &f.fold).to_string();
        // Another login picked: its own home's commands, not the running login's list [D226].
        let login = core::rebirth::next_login(&f.fold, &backend);
        let run = core::as_run(&spec, &f.fold, &backend, login);
        let mut listed = f
            .fold
            .commands
            .get(&backend)
            .cloned()
            .filter(|_| login.is_none());
        // A picked agent isn't running yet: this list isn't the one kept for the project.
        login_picked = login.is_some();
        let picked = backend != core::rebirth::backend(&spec, &f.fold) || login_picked;
        if let (Some(list), Some(a)) = (
            listed.as_mut().and_then(Value::as_array_mut),
            adapters::get(&backend),
        ) {
            a.locate(&run, list);
        }
        // An empty list reads the kept one, and only a lead's is kept for the project: a worker's
        // would wipe what Home shows [D60].
        let listed = listed.filter(|l| l.as_array().is_some_and(|l| !l.is_empty()));
        // Nor is one in a scratch folder's, which has none of its project's.
        let keep = !spec.naked && !picked && !core::share::apart(&spec);
        (backend, spec.project, listed, Some(run), keep)
    };
    // The project's kept list is the running login's: another login picked reads its own [D226].
    let at = kept(data, &backend, project.as_deref()).filter(|_| !login_picked);
    let mut commands = match (listed, &at) {
        (Some(mut list), Some(at)) if keep => {
            // shortcut: written as it's asked for; a list no composer asks for stays stale until one does.
            fs::create_dir_all(at.parent().unwrap())?;
            if let Some(l) = list.as_array_mut() {
                core::library::unique(l);
            }
            // By its path in the checkout: the project's other checkouts read the list too.
            let mut inside = list.clone();
            relative(&mut inside, run.as_ref().map_or("", |run| &run.cwd));
            core::write_atomic(at, &serde_json::to_vec(&inside)?)?;
            list
        }
        (Some(list), _) => list,
        (None, at) => (at.as_ref())
            .and_then(|at| fs::read(at).ok())
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_else(|| {
                // Never listed here: the agent's fixed ones, as the old app's menu before a CLI ran; Home's
                // reads its project's folder only once trusted, as the old app did [D2098].
                let cwd = match &run {
                    Some(run) => Some(PathBuf::from(&run.cwd)),
                    None => (project.as_deref())
                        .and_then(|p| projects::get(data, p).ok())
                        .filter(|p| p.trusted == Some(true))
                        .map(|p| PathBuf::from(p.folder)),
                };
                let fixed =
                    adapters::get(&backend).map(|a| a.fixed_commands(cwd.as_deref(), run.as_ref()));
                json!(fixed.unwrap_or_default())
            }),
    };
    // Each name once, its first, a list kept before this held too: the menu keys rows by name.
    if let Some(l) = commands.as_array_mut() {
        core::library::unique(l);
    }
    // One added to an agent since is in the library first, without Settings opened.
    crate::plugins::sync_now(data);
    // The user's skills removed or not on for the project, whichever agent lists them; Brigadier's
    // own controls, whose CLI text never goes; servers, which are `/mcp`'s, not rows [D54].
    let at = core::library::Place {
        project: project.as_deref(),
        agent: Some(&backend),
    };
    let hidden = core::library::hidden(data, at);
    if let Some(l) = commands.as_array_mut() {
        l.retain(|each| {
            let name = each["name"].as_str().unwrap_or("");
            !hidden.has(each) && !OWN.contains(&name) && each["kind"] != "mcp"
        });
    }
    // The library's skills on for the project, at once, before any CLI ran, under their own
    // heading [D409, D6]; then its servers, each with its sign-in as last known, never a slow
    // check [D58].
    let reads = (run.as_ref()).map_or_else(Vec::new, |run| core::library::skills(run, &backend));
    for i in core::library::on_for(data, at) {
        let Some(l) = commands.as_array_mut() else {
            break;
        };
        if i["kind"] == "server" {
            let entry = crate::plugins::catalog::entry(&i);
            let state = match i["sign_in"].as_str() {
                Some("cli") => "only_agents",
                Some(_) => crate::signin::status(data, i["key"].as_str().unwrap_or("")),
                None => "",
            };
            l.push(
                json!({"name": i["name"], "kind": "mcp", "instant": false, "path": null,
                "title": entry.map_or(&i["name"], |e| &e["name"]),
                "description": entry.map_or(&i["description"], |e| &e["line"]),
                "state": state}),
            );
        } else if let Some(own) = l.iter_mut().find(|l| l["name"] == i["name"]) {
            own["library"] = true.into();
            if own["description"].as_str().is_none_or(str::is_empty) {
                own["description"] = i["description"].clone();
            }
        } else if i["kind"] == "skill" {
            // As the chat reads it: its project's own copy, where it has one.
            let read = reads.iter().find(|k| k["name"] == i["name"]);
            let path = Path::new(i["path"].as_str().unwrap_or("")).join("SKILL.md");
            let (path, said) = read.map_or((json!(path), &i["description"]), |k| {
                (k["path"].clone(), &k["description"])
            });
            l.push(json!({"name": i["name"], "description": said,
                "kind": "skill", "path": path, "instant": false, "library": true}));
        }
    }
    // Then the rest its chat can read, another agent's folder's too: `/` puts any in the message.
    let mine = json!(backend);
    for mut k in reads {
        let Some(l) = commands.as_array_mut() else {
            break;
        };
        // Another agent's bundled ones run on it alone.
        let theirs = k["bundled"] == true && k["agent"] != mine;
        if theirs || l.iter().any(|l| l["name"] == k["name"]) {
            continue;
        }
        if k["description"].as_str().is_none_or(str::is_empty) {
            let text = fs::read_to_string(k["path"].as_str().unwrap_or(""));
            k["description"] = core::library::described(&text.unwrap_or_default()).into();
        }
        l.push(json!({"name": k["name"], "description": k["description"],
            "kind": "skill", "path": k["path"], "instant": false}));
    }
    // Then the other agents' short list that runs there [D54, D60].
    let cwd = run.as_ref().map(|run| PathBuf::from(&run.cwd));
    if let Some(l) = commands.as_array_mut() {
        elsewhere(data, &backend, project.as_deref(), cwd.as_deref(), l);
    }
    if let Some(run) = &run {
        relative(&mut commands, &run.cwd);
    }
    // `servers`: `/mcp`'s list, each server with the connection this chat uses [#904].
    if args.get(2).map(String::as_str) == Some("servers") {
        let run = run.ok_or_else(|| io::Error::other("Home's draft has no servers yet"))?;
        return Ok(
            json!({"ok": true, "servers": crate::plugins::servers(data, &backend, &run, project.as_deref())}),
        );
    }
    // `reveal <name>`: a listed file outside the checkout shows in Finder, as the old app's file links [D2098].
    if args.get(2).map(String::as_str) == Some("reveal") {
        let name = arg(args, 3)?;
        let path = (commands.as_array().into_iter().flatten())
            .find(|each| each["name"] == name)
            .and_then(|each| each["path"].as_str())
            .filter(|path| path.starts_with('/'))
            .ok_or_else(|| io::Error::other(format!("/{name} has no file to show")))?;
        let shown = crate::reveal(path)?;
        return match shown.success() {
            true => Ok(json!({"ok": true})),
            false => Err(io::Error::other(format!("Couldn't reveal {path}"))),
        };
    }
    Ok(
        json!({"ok": true, "commands": commands, "picks": picks(data),
        "tools_off": core::standing::extensions::off_commands(data)}),
    )
}

/// The most picks kept.
const PICKS: usize = 50;
const MENU_PICKS: &str = "menu-picks.json";

/// The user's latest picks in the composer's `/` and `@` menus, newest first: a command by its id
/// (`skill:triage`), a mention as `<type>:<id>`.
pub(crate) fn picks(data: &Path) -> Vec<String> {
    (fs::read(data.join(MENU_PICKS)).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Keeps `pick` as the newest; a file or folder is never a likely pick, so none is kept.
// shortcut: two picks at the same moment may keep only one; lock it if a pick ever matters more than as a hint.
fn keep_pick(data: &Path, pick: &str) -> io::Result<Value> {
    let path = pick.starts_with("file:") || pick.starts_with("folder:");
    if !path && pick.len() <= 300 {
        let mut kept = picks(data);
        kept.retain(|each| each != pick);
        kept.insert(0, pick.into());
        kept.truncate(PICKS);
        core::write_atomic(&data.join(MENU_PICKS), &serde_json::to_vec(&kept)?)?;
    }
    Ok(json!({"ok": true}))
}

/// Brigadier's own controls in every chat, with Claude's aliases for them: the CLI's rows of these
/// names never show, so their text never goes [D54]. Nor does `compact`: Brigadier
/// renews the conversation itself.
const OWN: [&str; 12] = [
    "model",
    "effort",
    "fast",
    "new",
    "clear",
    "reset",
    "rename",
    "name",
    "mcp",
    "resume",
    "permissions",
    "compact",
];

/// Each other installed agent's report-style skills (`relayed`) its own list shares, as rows that
/// run there through `brigadier skill run`, a name the chat's agent lists showing once; its
/// built-in commands never [D54, D60, D160].
fn elsewhere(data: &Path, me: &str, project: Option<&str>, cwd: Option<&Path>, l: &mut Vec<Value>) {
    // shortcut: the test agent is no agent to run a skill on, as `relay/skills.rs`.
    let others = adapters::all()
        .into_iter()
        .filter(|a| a.name() != me && a.name() != "fake");
    for a in others.filter(|a| !a.relayed().is_empty() && a.exe().is_some()) {
        let theirs = listed(data, a, project, cwd, None);
        for name in a.relayed() {
            // A list kept before it had the command (Codex's mapped ones) reads its fixed one.
            let found = |l: Vec<Value>| a.lent(l).into_iter().find(|c| c["name"] == *name);
            let Some(c) = found(theirs.clone()).or_else(|| found(a.fixed_commands(cwd, None)))
            else {
                continue;
            };
            if !l.iter().any(|own| own["name"] == *name) {
                l.push(json!({"name": name, "description": c["description"], "hint": c["hint"],
                    "kind": c["kind"], "path": null, "instant": false, "on": a.name(), "from": a.label()}));
            }
        }
    }
}

/// An agent's list as last kept for the project, else its fixed one, `run`'s account's where given.
fn listed(
    data: &Path,
    a: &dyn adapters::Adapter,
    project: Option<&str>,
    cwd: Option<&Path>,
    run: Option<&core::Run>,
) -> Vec<Value> {
    let kept = kept(data, a.name(), project).and_then(|at| fs::read(at).ok());
    (kept.and_then(|b| serde_json::from_slice(&b).ok()))
        .unwrap_or_else(|| a.fixed_commands(cwd, run))
}

/// `text` as another installed agent's own built-in command the chat's agent (`on`, else the one
/// it runs now) doesn't have: why it isn't sent there, as a refusal's `error` and message [D160, D175]. A command
/// no list names (Claude's terminal-only ones) isn't known here; the shell guard stops its CLI.
/// The agent picked for the next turn is the chat's, as `core::send` takes it: when idle, or for a `queued` message.
pub(crate) fn others_own(
    data: &Path,
    spec: &core::Spec,
    on: Option<&str>,
    text: &str,
    queued: bool,
) -> Option<(&'static str, String)> {
    let name = core::message::context::command(text)?;
    if name == "compact" {
        let why = "Nothing to compact: Brigadier keeps long chats going by itself.";
        return Some(("elsewhere", why.into()));
    }
    if OWN.contains(&name) {
        return None;
    }
    let f = core::fold(&spec.dir, true).ok()?;
    let picked = (f.fold.picked.as_ref()).filter(|_| queued || f.fold.turn.is_none());
    let me = on
        .or(picked.map(|p| p.backend.as_str()))
        .or(Some(f.fold.backend.as_str()).filter(|b| !b.is_empty()))
        .unwrap_or(&spec.backend);
    let login = (picked.filter(|p| p.backend == me)).and_then(|p| p.account.as_deref());
    let run = core::as_run(spec, &f.fold, me, login);
    let cwd = PathBuf::from(&run.cwd);
    // By its name or an alias (Claude's `/review` is its `/code-review`).
    let named = |c: &Value| {
        c["name"] == name
            || c["aliases"]
                .as_array()
                .is_some_and(|a| a.iter().any(|a| a == name))
    };
    let (project, has) = (spec.project.as_deref(), |l: &[Value]| l.iter().any(named));
    let mine = (f
        .fold
        .commands
        .get(me)
        .and_then(Value::as_array)
        .filter(|l| !l.is_empty() && login.is_none())
        .cloned())
    .or_else(|| {
        // A picked login's own home, past the running login's and the project's kept lists [D226].
        let a = adapters::get(me)?;
        Some(match login {
            Some(_) => a.fixed_commands(Some(&cwd), Some(&run)),
            None => listed(data, a, project, Some(&cwd), Some(&run)),
        })
    });
    // The library's skills on for the project are the chat's own too, listed by its CLI or not yet.
    let at = core::library::Place {
        project,
        agent: Some(me),
    };
    let library = core::library::on_for(data, at);
    if mine.is_none_or(|l| has(&l))
        || library
            .iter()
            .any(|i| i["kind"] == "skill" && i["name"] == name)
    {
        return None;
    }
    let others = adapters::all()
        .into_iter()
        .filter(|a| a.name() != me && a.name() != "fake");
    others.filter(|a| a.exe().is_some()).find_map(|a| {
        let theirs = listed(data, a, project, Some(&cwd), None);
        let label = a.label();
        (has(&theirs) && !has(&a.lent(theirs.clone()))).then(|| {
            (
                "elsewhere",
                format!("/{name} is {label}'s own command: it runs only in {label} chats."),
            )
        })
    })
}

/// A file in the checkout opens in Files' viewer by its path there; one outside it keeps its whole path [D146].
fn relative(list: &mut Value, cwd: &str) {
    for each in list.as_array_mut().into_iter().flatten() {
        let path = Path::new(each["path"].as_str().unwrap_or(""));
        if let Ok(inside) = path.strip_prefix(cwd) {
            each["path"] = inside.to_string_lossy().into();
        }
    }
}
