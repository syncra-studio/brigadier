//! A worker's start [D3000, D3001, D3007, D2040]: the lead's only, or Brigadier's own; reserved
//! under the family's lock, answered at once, then made off the caller's turn, each step safe to
//! run again under the same ids after a restart [D54].

use super::brief::{edits, fixed_line, land_line, sh};
use super::lead::LEAD_ONLY;
use super::{
    Link, Record, closing, family_lock, git, place, record, refuse, result, save, write_json,
};
use crate::{control, models, owner, routing, settings};
use brigadier_core::{self as core, Spec, adapters, projects};
use brigadier_frames::log;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::Path;
use std::sync::Mutex;
use std::thread;

/// Starts in this daemon now, so its pass never makes one twice at once.
static MAKING: Mutex<Option<HashSet<String>>> = Mutex::new(None);

/// `brigadier start …`: a lead's worker, reserved under its family's lock at once [D3000].
pub fn start(data: &Path, me: &str, brief: &str, flags: &dyn Fn(&str) -> Option<String>) -> Value {
    let lead = || super::brief::lead(data, me, brief, flags, |b| ours(data, me, b, flags));
    let start = || super::link(data, me).map_or_else(lead, |_| refuse(LEAD_ONLY));
    super::review::asked(data, me, flags).unwrap_or_else(start)
}

/// A start Brigadier makes itself, for session `me`: a worker's review for its lead, a held plan's
/// reviewer for its session, a mockup worker for its lead. No count cap [D42, D65 Q17].
pub(crate) fn ours(
    data: &Path,
    me: &str,
    brief: &str,
    flags: &dyn Fn(&str) -> Option<String>,
) -> Value {
    let (root, depth) = place(data, me);
    // A review is reserved once, under `review.lock` [D18].
    let _review = match super::review::hold(data, flags) {
        Ok(l) => l,
        Err(e) => return refuse(&e.to_string()),
    };
    if flags("--again").is_some() && flags("--reviewing").is_none() {
        return refuse("--again goes with --reviewing, when the user asks for a review again.");
    }
    // A review's brief is Rust's: the reviewed task, its commits, then the fixed one [D3026].
    let review = match flags("--reviewing") {
        Some(of) => match super::review::plan(data, me, &of, brief, flags) {
            Ok(r) => Some(r),
            Err(e) => return e,
        },
        None => None,
    };
    let brief = review.as_ref().map_or(brief, |r| r.brief.as_str());
    // A retry's brief is its chain's first and a note; `brief` says what failed [D2037, D342].
    let retry = match flags("--retry") {
        Some(id) => match routing::retry(data, me, &id, brief, flags) {
            Ok(r) => Some(r),
            Err(e) => return e,
        },
        None => None,
    };
    let brief = retry.as_ref().map_or(brief, |r| r.brief.as_str());
    // The switch's reviewer runs at its change's size's effort [plan NH-5.1].
    let sized = review
        .as_ref()
        .and_then(|r| r.mark["effort"].as_str().map(String::from));
    let picked = |k: &str| match k {
        routing::REVIEW_EFFORT => sized.clone(),
        k => retry.as_ref().map_or_else(|| flags(k), |r| r.flag(k)),
    };
    if brief.trim().is_empty() {
        return refuse("`brigadier start` needs a brief: what to do, in quotes.");
    }
    // Only the lead knows what sets a worker apart from its siblings; a brief's first words don't.
    let named = flags("--title").filter(|t| !t.trim().is_empty());
    if named.is_none() && retry.is_none() && review.is_none() {
        return refuse(
            "`brigadier start` needs --title \"<up to three words>\": what this worker does that its siblings don't (\"Fix account labels\"), never the tool it uses. The user tells your workers apart by it.",
        );
    }
    let Ok(parent) = core::load(data, me) else {
        return refuse("Your session can't be read.");
    };
    let f = match core::fold(&parent.dir, true) {
        Ok(f) => f.fold,
        Err(e) => return refuse(&e.to_string()),
    };
    // A review Brigadier itself starts takes the slot of the work that waits on it.
    let own = |r: &super::review::Plan| r.mark["switch"] == true || r.mark["plan"].is_string();
    // Not on the daemon's pass, where Brigadier's own reviews start: it never waits on a probe [C66].
    if !review.as_ref().is_some_and(own) {
        routing::check_unchecked(data, &parent.cwd);
    }
    let held = models::held(data, parent.project.as_deref());
    // A skill run's command and where it runs, Rust's own: agents can't pass --skill [D60].
    let skill = flags("--skill").and_then(|s| serde_json::from_str::<Value>(&s).ok());
    // It works in its caller's own folder: no worktree, branch or merge; a board's designer too.
    let here = skill.is_some() || flags("here").is_some();
    let project = (parent.project.clone()).filter(|p| !here && projects::get(data, p).is_ok());
    // A review of a worker starts at that worker's head.
    let at = review.as_ref().and_then(|r| r.base.clone());
    let base = project.as_ref().and_then(|_| {
        (at.clone())
            .or_else(|| git(&parent.cwd, &["symbolic-ref", "--quiet", "--short", "HEAD"]))
            .or_else(|| git(&parent.cwd, &["rev-parse", "--verify", "HEAD"]))
    });
    let dirty = base.is_some()
        && at.is_none()
        && git(&parent.cwd, &["status", "--porcelain"]).is_some_and(|s| !s.is_empty());
    // `--title` names it; a retry or a review keeps its own [D3029].
    let title = (named.or(retry.as_ref().map(|r| r.title.clone())))
        .or(review.as_ref().map(|r| r.title.clone()))
        .map_or_else(String::new, |t| core::title::worker(&t));
    let mut asked = json!({"job": flags("--job"), "agent": flags("--agent"), "model": flags("--model"),
        "effort": flags("--effort"), "board": flags("board"), "here": flags("here")});
    if let Some(mut s) = skill {
        // No worktree, but its caller's project still scopes its library [D62].
        s["project"] = parent.project.clone().into();
        asked["skill"] = s;
    }
    let reserved = (|| -> Result<Record, Value> {
        let _family = family_lock(data, &root).map_err(|e| refuse(&e.to_string()))?;
        if closing(data, me) || !parent.dir.join("session.json").exists() {
            return Err(refuse(
                "This session is being deleted, so it starts no workers.",
            ));
        }
        if core::session::retired(&parent.dir).is_some() {
            return Err(refuse("This session is archived, so it starts no workers."));
        }
        if let Some(no) = retry.as_ref().and_then(|r| r.taken(data, me)) {
            return Err(no);
        }
        let wid = loop {
            let id = format!("w{}", &adapters::uuid()[..8]);
            if !core::session_dir(data, &id).exists() {
                break id;
            }
        };
        let shown = retry.as_ref().is_some_and(|r| r.ask.is_some());
        let wid_ = if shown { "" } else { wid.as_str() };
        let board = flags("authors").and_then(|a| serde_json::from_str::<Vec<Value>>(&a).ok());
        let authors = (review.as_ref().map(|r| r.authors.as_slice())).or(board.as_deref());
        let mut p = routing::resolve(data, me, &parent, &f, &picked, wid_, authors)?;
        if let Some(rt) = &retry {
            rt.apply(&mut p);
        }
        // Overnight's own has another way to run, so it never waits on a card.
        if asked["skill"]["tries"].is_string()
            && let Some(why) = p.hold["why"].as_str()
        {
            return Err(refuse(why));
        }
        let Some(a) = adapters::get(&p.agent) else {
            return Err(refuse(&format!("{:?} isn't an agent.", p.agent)));
        };
        // The parent's level carries over, Full access too, as the old app's; a held project's is
        // Ask [D187, D313, D316].
        let level = (parent.level.as_deref())
            .filter(|l| (!held || *l == "ask") && a.can().levels.contains(l))
            .or_else(|| models::default_level(a, held, &settings::get(data, "default_level")))
            .map(String::from);
        // Never wider than its lead's, whatever this agent's own default is: a lead with none set
        // runs at its agent's first, as its sends do.
        let cap = (parent.level.as_deref()).or_else(|| {
            adapters::get(&parent.backend).and_then(|l| l.can().levels.first().copied())
        });
        let level = core::agent::within(level, cap, a.can().levels);
        // Every review takes Brigadier's brief, whose form its findings are read in.
        let mark = review.as_ref().map_or(Value::Null, |r| r.mark.clone());
        let brief = routing::brief_of(&p.ran, brief);
        let r = Record {
            wid,
            cid: control::new_cid(),
            title: title.clone(),
            brief,
            at: log::now_ms(),
            depth: depth + 1,
            root: root.clone(),
            state: "starting".into(),
            error: None,
            asked,
            backend: p.agent,
            model: p.model,
            effort: p.effort,
            level,
            account: p.account,
            project,
            base: base.clone(),
            pick: p.ran,
            hold: p.hold,
            retry: retry.as_ref().map_or(Value::Null, |r| r.note.clone()),
            review: mark,
            waits: false,
        };
        save(data, me, &r).map_err(|e| refuse(&e.to_string()))?;
        Ok(r)
    })();
    let r = match reserved {
        Ok(r) => r,
        Err(e) => return e,
    };
    if let Some(rv) = &review {
        super::review::marked(data, rv, &r.wid);
        super::review::reserved(data, me, &r.review, &r.wid);
    }
    let (backend, model, effort) = (&r.backend, &r.model, &r.effort);
    let mut ran = r.pick.clone();
    (ran["agent"], ran["model"]) = (json!(backend), json!(model));
    ran["account"] = json!(r.account);
    let why = routing::why(&r.asked, &ran, &r.retry);
    let receipt = routing::receipt(&ran).unwrap_or_else(|| {
        let ran = [Some(backend.as_str()), model.as_deref(), effort.as_deref()];
        ran.into_iter().flatten().collect::<Vec<_>>().join(" · ")
    });
    super::skill::started(data, me, &r, &receipt);
    begin(data, me, &r.wid);
    let into = r.project.is_none().then(|| edits(data, &r.root)).flatten();
    let place = match (&base, &into) {
        (Some(b), _) => format!("in its own worktree off {b}"),
        (None, Some((dir, _))) => format!(
            "in a folder of its own; when its task changes files, it changes them in {} directly",
            sh(dir)
        ),
        (None, None) => "in a folder of its own".into(),
    };
    let mut text = match r.hold["why"].as_str() {
        Some(why) if r.hold["retry"] == true => format!(
            "Held worker {} ({}): {why}, so the user decides on its card whether it retries on {} · {} or stops here. Go on with your work; its result comes to you if it runs.",
            r.title,
            r.wid,
            backend,
            model.as_deref().unwrap_or("")
        ),
        Some(why) => format!(
            "Held worker {} ({}): {why}, so {}. Go on with your work; its result comes to you when it runs.",
            r.title,
            r.wid,
            match r.hold["use"].is_object() {
                true =>
                    "the user decides on its card whether it runs on a model from another job or waits",
                false => "it waits for the user's answer on its card, which offers only Wait",
            }
        ),
        None => format!(
            "Started worker {} ({}) on {receipt}, {place}. Its result comes to you by itself when it finishes, so end your turn.",
            r.title, r.wid
        ),
    };
    if dirty {
        text +=
            " Your uncommitted edits aren't in its worktree; commit them first if it needs them.";
    }
    // An agent too old for the worker guard starts anyway, and says so.
    if let Some(why) = adapters::get(backend).and_then(|a| a.unguarded(data)) {
        text += &format!(" {why}");
    }
    if review.is_none() {
        text += &routing::on_start_note(data, me);
    }
    json!({"ok": true, "id": r.wid, "title": r.title, "agent": backend, "model": model, "effort": effort,
        "account": r.account, "receipt": receipt, "asked": r.asked, "ran": ran, "why": why, "retry": r.retry,
        "held": r.hold["why"], "base": base, "uncommitted": dirty, "text": text})
}

/// Makes a reserved worker off the caller's thread, once at a time in this daemon.
pub(crate) fn begin(data: &Path, pid: &str, wid: &str) {
    {
        let mut making = MAKING.lock().unwrap_or_else(|e| e.into_inner());
        if !making
            .get_or_insert_with(HashSet::new)
            .insert(wid.to_string())
        {
            return;
        }
    }
    let (data, pid, wid) = (data.to_path_buf(), pid.to_string(), wid.to_string());
    thread::spawn(move || {
        if let Some(mut r) = record(&data, &pid, &wid).filter(|r| r.state == "starting") {
            let made = make(&data, &pid, &r);
            let family = family_lock(&data, &r.root);
            // A stop while it was being made keeps its word: no result, never started.
            if record(&data, &pid, &wid).is_none_or(|now| now.state != "stopped") {
                match made {
                    Ok(()) if !r.hold.is_null() => r.state = "held".into(),
                    Ok(()) => r.state = "started".into(),
                    Err(e) => {
                        r.state = "failed".into();
                        r.error = Some(e.to_string());
                    }
                }
                let _ = save(&data, &pid, &r);
                // Its result, past the family lock: a reviewer's takes `review.lock`, which is
                // never taken under it.
                drop(family);
                if r.state == "failed" {
                    result::failed(&data, &pid, &r);
                }
            } else if let Some(mut l) = super::link(&data, &wid).filter(|l| l.last.is_null()) {
                l.last = json!({"how": "stopped", "at": log::now_ms()});
                let _ = write_json(&core::session_dir(&data, &wid).join("worker.json"), &l);
            }
        }
        MAKING
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_mut()
            .map(|m| m.remove(&wid));
    });
}

/// The making, every step safe to run again under the same ids after a restart: the session, its
/// link, its worktree off the parent's branch, its host, its start outcome, then its brief.
fn make(data: &Path, pid: &str, r: &Record) -> io::Result<()> {
    let parent = core::load(data, pid)?;
    if closing(data, pid) {
        return Err(io::Error::other("Its family is being deleted."));
    }
    let dir = core::session_dir(data, &r.wid);
    let cwd = match &r.project {
        Some(_) => core::worktrees::path(data, &r.wid),
        None if r.asked["skill"].is_object() || r.asked["here"] == "1" => parent.cwd.clone().into(),
        None => dir.join("scratch"),
    };
    // Under the family's lock, so a lead's level change or delete can't fall between read and write [D91].
    let family = family_lock(data, &r.root)?;
    if closing(data, pid) {
        return Err(io::Error::other("Its family is being deleted."));
    }
    // Never wider than its lead is now, a start racing the lead's change included.
    let levels = adapters::get(&r.backend).map_or(&[][..], |a| a.can().levels);
    let level = record(data, pid, &r.wid).map_or_else(|| r.level.clone(), |n| n.level);
    let level = core::agent::within(level, core::load(data, pid)?.level.as_deref(), levels);
    // A reviewer never runs wider than the code's or the plan's author (D150, proposed).
    let author = (r.review["of"].as_str()).filter(|o| *o != "session");
    let author = author.or(r.review["plan_of"].as_str());
    let author = (author.and_then(|o| core::load(data, o).ok())).and_then(|s| s.level);
    let level = core::agent::within(level, author.as_deref(), levels);
    let spec = match dir.join("session.json").exists() {
        true => core::load(data, &r.wid)?,
        false => core::create(
            data,
            &Spec {
                id: r.wid.clone(),
                backend: r.backend.clone(),
                mode: "pipe".into(),
                cwd: cwd.display().to_string(),
                project: r.project.clone(),
                model: r.model.clone(),
                level,
                effort: r.effort.clone(),
                created: log::now_ms(),
                starts_on: r.account.clone(),
                naked: true,
                opts: (r.review["plan"]
                    .is_string()
                    .then(|| ("plan_review".into(), "1".into())))
                .into_iter()
                // With no project, its agent may write where its edits go [C70].
                .chain(
                    (r.project.is_none() && r.asked["skill"].is_null())
                        .then(|| edits(data, &r.root))
                        .flatten()
                        .map(|(d, _)| ("writes".into(), d)),
                )
                .chain(super::skill::opts(r))
                .collect(),
                ..Default::default()
            },
        )?,
    };
    drop(family);
    let mut ran = r.pick.clone();
    for (k, v) in [
        ("agent", json!(r.backend)),
        ("model", json!(r.model)),
        ("account", json!(r.account)),
    ] {
        ran[k] = v;
    }
    if ran["effort"].is_null() {
        ran["effort"] = json!(r.effort);
    }
    if !dir.join("worker.json").exists() {
        let l = Link {
            parent: pid.into(),
            root: r.root.clone(),
            depth: r.depth,
            title: r.title.clone(),
            brief: r.brief.clone(),
            at: r.at,
            report: vec![r.cid.clone()],
            ran: ran.clone(),
            asked: r.asked.clone(),
            last: Value::Null,
            paused: false,
            review: r.review.clone(),
        };
        write_json(&dir.join("worker.json"), &l)?;
        core::write_atomic(&dir.join("title"), r.title.as_bytes())?;
    }
    let mut branch = None;
    match &r.project {
        Some(p) => {
            let (lock, all) = projects::locked(data)?;
            let project = all.into_iter().find(|x| &x.id == p);
            let project = project
                .filter(|x| !x.removing)
                .ok_or_else(|| io::Error::other("Its project is gone or being removed."))?;
            // Its record counts for Remove from here; its git runs outside the lock, as a start's.
            drop(lock);
            // A few checkouts and build clones at a time, however many workers start at once.
            let _gate = core::worktrees::gate::hold();
            super::asks::worktree(data, pid, r, &spec, &project)?;
            branch = core::worktrees::branch(&dir)?;
            // A reviewer starts from its author's finished build on the same snapshot, else its own.
            let of = r.review["of"].as_str().filter(|o| *o != "session");
            if let Some(author) = of.filter(|o| !super::busy(data, o)) {
                let reused = core::load(data, author)
                    .and_then(|from| core::session::reuse_built(data, &from, &spec));
                if let Err(e) = reused {
                    eprintln!(
                        "brigadierd: reviewer {}'s copy of {author}'s build: {e}",
                        r.wid
                    );
                }
            }
        }
        None => fs::create_dir_all(&cwd)?,
    }
    owner::ensure(data, &spec)?;
    // Its row out of quota: it waits on the user's call, its brief unsent [D2028].
    if !r.hold.is_null() {
        return crate::routing::ask(data, &r.wid, &r.hold);
    }
    if core::fold(&dir, true)?.fold.cids.contains_key(&r.cid) {
        return Ok(());
    }
    // A retry's chain and step go in its start note, so the next retry counts from the log [D2037].
    let mut outcome = json!({"event": "outcome", "phase": "start", "asked": r.asked, "ran": ran,
        "why": crate::routing::why(&r.asked, &ran, &r.retry), "parent": pid, "depth": r.depth});
    for (k, v) in r.retry.as_object().into_iter().flatten() {
        outcome[k] = v.clone();
    }
    owner::call(data, &r.wid, json!({"op": "note", "data": outcome}))?;
    // Why it isn't on its Use pick, before its brief; made again after a restart, drawn once [C38].
    let key = format!("start:{}", r.cid);
    crate::accounts::told(data, &r.wid, ran["fell_back"].as_str(), &key)?;
    let merge =
        (branch.as_deref().zip(r.base.as_deref())).map(|(b, base)| (parent.cwd.as_str(), b, base));
    let into = r.project.is_none().then(|| edits(data, &r.root)).flatten();
    let folder = into.as_ref().map(|(dir, of)| (dir.as_str(), of.as_str()));
    let land = land_line(merge, !r.review.is_null(), folder);
    let line = fixed_line(&core::share::title(&parent), pid, &r.root, &land, &r.asked);
    let text = format!("{}\n\n{line}", r.brief.trim_end());
    if record(data, pid, &r.wid).is_some_and(|now| now.state == "stopped") {
        return Err(io::Error::other("It was stopped before it started."));
    }
    let reply = match super::skill::first(r) {
        Some(args) => crate::run(data, &args)?,
        None => say(data, &r.wid, &text, &r.cid)?,
    };
    match reply["result"].as_str() {
        Some("delivered" | "logged" | "sent") => Ok(()),
        _ => Err(io::Error::other(
            reply["message"]
                .as_str()
                .or(reply["error"].as_str())
                .unwrap_or("its brief wasn't taken"),
        )),
    }
}

/// Every message text 4.3 sends goes through here, so wave 3's message payload changes it in one
/// place: a worker's brief, as its parent's (`send`), and a result into its parent (`core::send`).
fn say(data: &Path, id: &str, text: &str, cid: &str) -> io::Result<Value> {
    crate::run(data, &["send", id, text, "--cid", cid].map(String::from))
}

/// The same for a result into its parent: under its own id, with the parent's idle guard in
/// `call`, and its origin naming the worker and how it ended.
pub(super) fn say_result(
    spec: &Spec,
    f: &core::fold::Fold,
    child: core::Running,
    call: core::Call,
    id: &str,
    origin: &str,
    text: &str,
) -> Value {
    let msg = core::message::Message::plain(text);
    let spec = &crate::routing::told(&core::data_of(spec), spec);
    core::send(spec, f, child, call, id, origin, &msg, None, None)
}

/// Whether any of `ids` is being made in this daemon now.
pub(super) fn making(ids: &[String]) -> bool {
    let making = MAKING.lock().unwrap_or_else(|e| e.into_inner());
    making
        .as_ref()
        .is_some_and(|m| ids.iter().any(|id| m.contains(id)))
}
