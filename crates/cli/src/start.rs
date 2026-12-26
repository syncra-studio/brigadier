//! `start <id> …`: a new session and its first message [D30, D160, D388]. Every way it fails before
//! its host is asked to take the message is marked so (`unsent`), so a new chat Home's book keeps
//! (`--home`) and refused that way is given back [C65].

// Its options as the book reads them: words that look like one (`--cid`) stay `--text`'s [C65].
use crate::attach::book::{has_opt as has, opt as flag};
use crate::attach::{self, book::unsent};
use crate::{accounts, arg, control, models, overnight, owner, plugins, settings, tabs, title};
use brigadier_core::{self as core, Spec, adapters};
use brigadier_frames::log;
use serde_json::{Value, json};
use std::path::Path;
use std::{fs, io};

/// A book error cannot say whether the session exists or the message went. Read each from the
/// session, even when the book's own path couldn't be resolved.
pub(crate) fn from_home(data: &Path, args: &[String], key: &str) -> io::Result<Value> {
    let id = arg(args, 1)?;
    attach::place(data, key, None)
        .and_then(|place| attach::book::going(&place, args, |a| start(data, a)))
        .or_else(|error| book_error(data, id, flag(args, "--cid"), error, None))
}

/// The reply to a book error, including a verdict the attempt has already confirmed.
pub(crate) fn book_error(
    data: &Path,
    id: &str,
    cid: Option<&str>,
    error: io::Error,
    confirmed: Option<Value>,
) -> io::Result<Value> {
    core::check_id(id)?;
    let session = core::load(data, id)
        .ok()
        .filter(|spec| !spec.dir.join(core::SWEPT).exists());
    let mut reply = match (confirmed, &session) {
        (Some(reply), _) => reply,
        (None, Some(spec)) if cid.is_some_and(|cid| attach::book::present(&spec.dir, cid)) => {
            json!({"ok": true, "result": "went"})
        }
        (None, Some(_)) => json!({"ok": false, "error": error.to_string()}),
        (None, None) => return Err(error),
    };
    if session.is_some() {
        reply["session"] = id.into();
    }
    if let Some(cid) = cid {
        reply["cid"] = cid.into();
    }
    Ok(reply)
}

pub(crate) fn start(data: &Path, args: &[String]) -> io::Result<Value> {
    // A chat opened ahead is this start's once it takes the mark, which the daemon's sweep takes
    // the same way: one of them only [D202]. One the sweep took is being deleted: refused, its
    // words given back. Refused a sign-in, before anything moved in, it's marked again.
    let dir = arg(args, 1)
        .map(|id| core::session_dir(data, id))
        .map_err(unsent)?;
    // The mark holds the GitHub login its agent was launched with; renaming it claims the warm
    // session atomically while keeping its stale warm spec hidden until `core::create` replaces it.
    let gh = fs::read_to_string(dir.join(core::WARM)).unwrap_or_default();
    let warm_account = core::load(data, arg(args, 1).unwrap_or(""))
        .ok()
        .and_then(|s| s.starts_on);
    let warmed = fs::rename(dir.join(core::WARM), dir.join(core::CLAIMED)).is_ok();
    if !warmed && dir.join(core::SWEPT).exists() {
        return Err(unsent(io::Error::other(
            "That chat was closed. Send it again.",
        )));
    }
    let ready = ready(data, args, warmed).map_err(unsent);
    if warmed && !matches!(ready, Ok(Ok(_))) {
        let _ = fs::rename(dir.join(core::CLAIMED), dir.join(core::WARM));
    }
    let (spec, parts) = match ready? {
        Ok(ready) => ready,
        // No account it could start on: refused before any host [C36].
        Err(refused) => return Ok(refused),
    };
    match flag(args, "--text") {
        Some(text) => {
            // Codex runs a `/review` or `/goal` on its thread's own folder, not the turn's: the agent
            // opened in the project's folder starts again, in the worktree [D202].
            // Nor did it run setup scripts the project was given since: started again, they run.
            let parts_of = parts["parts"].as_array().into_iter().flatten();
            let project = (spec.project.as_deref()).and_then(|p| core::projects::get(data, p).ok());
            // A command picked, or typed out in full (D219).
            let command = parts_of.clone().any(|p| p["kind"] == "command")
                || core::message::typed_in(&spec, text, &parts)?;
            // Nor does its child have the token of a GitHub login or agent account picked since.
            let login = login_of(data, project.as_ref());
            let moved = login != gh || warm_account != spec.starts_on;
            if warmed && (command || moved || project.as_ref().is_some_and(scripts)) {
                let unknown = json!({"event": "retuned", "setup": {"unknown": true}});
                owner::call(data, &spec.id, json!({"op": "note", "data": unknown}))?;
            }
            let cid = flag(args, "--cid").map_or_else(control::new_cid, String::from);
            let draft = (!parts.is_null()).then(|| parts.to_string());
            let reply = control::send(data, &spec, text, parts, Some(&cid), None, None, false)?;
            // A fork's first command goes after its hand-off, as a send's does [D219].
            if reply["handed_off"] == true {
                return crate::send::queued(data, &spec.id, text, &cid, draft.as_deref(), None);
            }
            Ok(core::applied(&spec.dir, &cid, reply))
        }
        None => Ok(json!({"ok": true, "id": spec.id})),
    }
}

/// The GitHub account a launch in `project` takes, as the `WARM` mark keeps it; "" for none.
fn login_of(data: &Path, project: Option<&core::projects::Project>) -> String {
    let pick = project.and_then(|p| core::projects::account(data, p).ok()?);
    pick.map(|(login, _)| login).unwrap_or_default()
}

/// Whether a new worktree's first launch runs the project's setup or background script first.
fn scripts(p: &core::projects::Project) -> bool {
    p.trusted == Some(true) && !(p.setup.trim().is_empty() && p.background.trim().is_empty())
}

/// `warm <id> <start's options>`: a new chat in a new worktree, its agent opened in the project's
/// folder while its first message is typed, listed nowhere till `start <id>` takes it; a project
/// with setup scripts isn't, for they run before the agent's first launch [D186, D202].
pub(crate) fn warm(data: &Path, args: &[String]) -> io::Result<Value> {
    let (spec, _) = match ready(data, args, false)? {
        Ok(ready) => ready,
        Err(refused) => return Ok(refused),
    };
    // With the Routing rules a launch carries, as a message's [D376].
    let spec = crate::routing::told(data, &spec);
    let folder = (spec.project.as_deref()).and_then(|p| core::projects::get(data, p).ok());
    let f = core::fold(&spec.dir, true)?;
    let call = |req| owner::call(data, &spec.id, req);
    Ok(core::warm(
        &spec,
        &f.fold,
        &call,
        &folder.map(|p| p.folder).unwrap_or_default(),
    ))
}

/// The session made, or loaded on a retry, with its files and worktree, and its host up; else the
/// reply refusing it for want of a signed-in account.
fn ready(data: &Path, args: &[String], warmed: bool) -> io::Result<Result<(Spec, Value), Value>> {
    let id = arg(args, 1)?;
    if [core::SETUP, core::TERM].iter().any(|p| id.starts_with(p)) {
        let kept = format!("{id:?} is kept for setup runs and terminals");
        return Err(io::Error::other(kept));
    }
    let mut opts: std::collections::BTreeMap<_, _> = args
        .windows(2)
        .filter(|w| w[0] == "--opt")
        .filter_map(|w| w[1].split_once('='))
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    // New schedule's chat keeps its own start, which `brigadier schedule add` saves as the schedule's.
    if let Some(start) = opts.get_mut("scheduling") {
        *start = serde_json::to_string(&args[2..])?;
    }
    models::prepare_start(data, args, warmed)?;
    // New project sessions have their own worktree unless Local checkout is chosen [D160].
    let (projects_lock, projects) = core::projects::locked(data)?;
    let project = flag(args, "--project")
        .map(|p| {
            let found = projects.into_iter().find(|r| r.id == p);
            found.ok_or_else(|| io::Error::other(format!("no project {p}")))
        })
        .transpose()?;
    if project.as_ref().is_some_and(|p| p.removing) {
        return Err(io::Error::other("This project is being removed."));
    }
    // A worktree gone since it was picked (or saved as the project's) is said, never worked in.
    if let Some(dir) = flag(args, "--cwd").filter(|_| project.is_some() && has(args, "--local"))
        && !Path::new(dir).is_dir()
    {
        return Err(io::Error::other(format!(
            "The worktree {dir} is gone. Pick another place to work in."
        )));
    }
    let backend = models::start_backend(args, project.as_ref());
    let account = models::start_account(data, args, project.as_ref(), backend);
    if adapters::get(backend).is_none() {
        return Err(io::Error::other(format!("unknown backend {backend}")));
    }
    let worktree = project.is_some() && !has(args, "--local") && !has(args, "--scratch");
    let warm = args[0] == "warm";
    let warms = adapters::get(backend).is_some_and(|a| a.warms());
    if warm && (!warms || !worktree || project.as_ref().is_some_and(scripts) || has(args, "--text"))
    {
        return Err(io::Error::other(
            "Only a new worktree's chat with no setup script, on an agent that can, opens ahead.",
        ));
    }
    // A chat with no project, or one that needs no checkout of its own, works in a folder of its
    // own, gone with the session [D35, D388].
    let scratch = has(args, "--scratch").then(|| core::session_dir(data, id).join("scratch"));
    let cwd = models::start_cwd(data, args, project.as_ref());
    let (model, effort) = models::saved_model(data, args, project.as_ref(), backend, account, &cwd);
    let spec = Spec {
        project: project.as_ref().map(|p| p.id.clone()),
        id: id.into(),
        backend: backend.into(),
        mode: "pipe".into(),
        cwd,
        model,
        // Unpicked, Rust's default for the agent and the project's trust [D187, D239].
        level: flag(args, "--level").map(String::from).or_else(|| {
            let held = models::held(data, project.as_ref().map(|p| p.id.as_str()));
            let chosen = settings::get(data, "default_level");
            adapters::get(backend)
                .and_then(|a| models::default_level(a, held, &chosen).map(String::from))
        }),
        effort,
        fast: has(args, "--fast"),
        opts,
        created: log::now_ms(),
        ..Default::default()
    };
    if let Some(a) = adapters::get(backend) {
        core::level(&spec, a, core::projects::held(data, &spec)).map_err(io::Error::other)?;
    }
    let dir = core::session_dir(data, id);
    // One opened ahead (`warm`) is made again by Enter's start, which takes it.
    let fresh = !dir.join("session.json").exists() || warmed;
    let mut told = None;
    let spec = if fresh {
        let spec = if let Some(id) = account {
            Spec {
                starts_on: (!id.is_empty()).then(|| id.to_string()),
                start_account: Some(id.to_string()),
                ..spec
            }
        } else {
            match accounts::placed(data, spec, "chat") {
                Ok((spec, why)) => {
                    told = why;
                    spec
                }
                Err(why) => {
                    return Ok(Err(
                        json!({"ok": false, "error": "sign_in", "message": why}),
                    ));
                }
            }
        };
        models::check_start(data, &spec, project.as_ref(), account)?;
        // Said before anything is made: a chat that can't go overnight isn't started at all.
        if has(args, "--overnight") {
            overnight::can(data, &spec, &spec.backend)?;
        }
        plugins::sync(data);
        for old in core::share::archiving_local(data, project.as_ref(), &spec) {
            crate::sessions::freed::finish_now(data, &old);
        }
        core::share::one_local(data, project.as_ref(), &spec)?;
        // Marked before its record is written, so no list ever shows it.
        if warm {
            fs::create_dir_all(&dir)?;
            let login = login_of(data, project.as_ref());
            fs::write(dir.join(core::WARM), login)?;
        }
        // A loose chat's space goes first, so its row never shows in another: `--space`'s, else the
        // first (spaces.ts). Never holds up its start.
        if spec.project.is_none() {
            let _ = core::spaces::begin(data, id, flag(args, "--space"));
        }
        let spec = core::create(data, &spec).inspect_err(|_| {
            let _ = core::spaces::drop_session(data, id);
        })?;
        // A chat the user started in an app (`--home`): where their next new chat there starts.
        if let Some(model) = spec
            .model
            .as_deref()
            .filter(|_| !warm && has(args, "--home"))
        {
            models::chose(
                data,
                &spec,
                &spec.backend,
                model,
                spec.effort.as_deref(),
                spec.fast,
            );
        }
        if warmed {
            let _ = fs::remove_file(dir.join(core::CLAIMED));
        }
        spec
    } else {
        core::load(data, id)?
    };
    // Its record is written, so Remove project counts it from here: the lock goes before its
    // worktree's git and copy, which would hold up every other add, pin and start.
    drop(projects_lock);
    // One made already, started again: its space as it says now.
    if !fresh && spec.project.is_none() {
        let _ = core::spaces::begin(data, id, flag(args, "--space"));
    }
    // Before its first message, which tells its agent.
    if fresh && has(args, "--overnight") {
        overnight::on(data, &spec, None)?;
    }
    let parts = flag(args, "--parts").map_or(Ok(Value::Null), serde_json::from_str)?;
    {
        // Remove project may have deleted it since: under its lock, as its delete, the files go
        // only into a session that's still there, never a folder made again around them.
        let _one = core::worktrees::lock(&spec.dir)?;
        if !spec.dir.join("session.json").exists() {
            return Err(io::Error::other("This chat was deleted."));
        }
        core::message::take(data, &spec.dir, &parts, flag(args, "--from"))?;
    }
    // The tabs are extras: a failure here never stops the session from starting.
    if fresh && has(args, "--carry-tabs") {
        let _ = tabs::carry(data, id);
        if let Some(home) = flag(args, "--home") {
            crate::panel::carry(data, home, id);
            crate::sim::views::carry(data, home, id);
        }
    }
    if let Some(dir) = &scratch {
        fs::create_dir_all(dir)?;
    }
    let own = Path::new(&spec.cwd) == core::worktrees::path(data, id);
    if let Some(project) = project.filter(|_| worktree && own && !warm) {
        let had_host = brigadier_frames::lock_held(&spec.dir.join("owner.lock"));
        // Start the session host alongside worktree creation: it touches only `spec.dir`, never
        // the worktree folder, so both finish together instead of serially.
        let (made, hosted) = std::thread::scope(|s| {
            let host = s.spawn(|| owner::ensure(data, &spec));
            // A base behind its upstream starts fresh; `--carry-changes` brings the checkout's own work.
            let carry = has(args, "--carry-changes");
            let all = std::cell::OnceCell::new();
            let busy = |id: &str| {
                let all = all.get_or_init(brigadier_frames::procs::all);
                crate::sessions::working(data, id, all)
            };
            let folder = Path::new(&project.folder);
            let base =
                core::worktrees::update::fresh(data, &busy, folder, flag(args, "--base"), carry);
            let title = flag(args, "--text").map_or_else(
                || title::from(&fs::read_to_string(spec.dir.join("title")).unwrap_or_default()),
                title::from,
            );
            let made = core::folder::ensure(&spec, &project, base.as_deref(), &title, carry);
            let hosted = host
                .join()
                .unwrap_or_else(|_| Err(io::Error::other("host startup panicked")));
            (made, hosted)
        });
        // A fresh session it undid goes too, what it took back with its draft; on a retry it
        // keeps its log and first message [D35]. Home's book undoes its own, its chat's draft
        // taken first [C80].
        let undone = fresh && !warmed && !has(args, "--home");
        if made.is_err() {
            let released = if !had_host || undone {
                owner::release(data, id)
            } else {
                Ok(())
            };
            if undone && released.is_ok() && !spec.dir.join(core::worktrees::RECORD).exists() {
                attach::back(data, &spec, &parts, has(args, "--carry-tabs"))?;
                fs::remove_dir_all(&spec.dir)?;
            }
        }
        made?;
        hosted?;
    } else {
        owner::ensure(data, &spec)?;
    }
    if !warm {
        accounts::tell(data, id, told);
    }
    Ok(Ok((spec, parts)))
}

/// How long a chat opened ahead may wait for Enter before the daemon deletes it: Home drops its own
/// sooner; this is for one the app left (quit, crashed) [D202].
const WARM_FOR: std::time::Duration = std::time::Duration::from_secs(600);

/// The daemon's pass, once a minute: each chat opened ahead and left past `WARM_FOR` is deleted,
/// and each one a sweep took and a restart cut short.
pub fn sweep_warm(data: &Path) {
    static LAST: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);
    let mut last = LAST.lock().unwrap();
    if last.is_some_and(|at| at.elapsed().as_secs() < 60) {
        return;
    }
    *last = Some(std::time::Instant::now());
    static GOING: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
    for id in core::ids(data) {
        let dir = core::session_dir(data, &id);
        let stale = |file: &str| {
            fs::metadata(dir.join(file))
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age > WARM_FOR)
                && fs::rename(dir.join(file), dir.join(core::SWEPT)).is_ok()
        };
        let swept = stale(core::WARM) || stale(core::CLAIMED) || dir.join(core::SWEPT).exists();
        if swept && !GOING.lock().unwrap().contains(&id) {
            GOING.lock().unwrap().push(id.clone());
            let data = data.to_path_buf();
            std::thread::spawn(move || {
                let _ = crate::run(&data, &["delete".into(), id.clone()]);
                GOING.lock().unwrap().retain(|g| *g != id);
            });
        }
    }
}
