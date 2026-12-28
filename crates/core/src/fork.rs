//! Fork [D1063]: a new session from one of a session's answers, in a new worktree with the files
//! as they were at that answer [D1068], or a chat's conversation only. One check per answer says
//! what the menu offers and what the command does (proposed). The crash record is the source's
//! `fork.json`, in rewind's phases, finished or rolled back by rewind's settle [D35, D54, D1089].

use crate::adapters;
use crate::fold::Fold;
use crate::rewind::{fork as rf, now_of, write_shot};
use crate::{CallIn, Ready, Spec, as_run, projects, session, session_dir, worktrees, write_atomic};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::Path;
use std::{fs, io};

mod repos;

/// The fork's own record: where it came from and what it holds.
const RECORD: &str = "forked.json";
/// The source's thread up to the answer, normalised items, one per line [D35].
const COPY: &str = "inherited.jsonl";
/// There while the fork is being made: it takes no work until its record is written.
pub const FORKING: &str = "forking";

/// Where an answer's conversation and files come from: `src`, the session whose turn it is, or,
/// with `gone`, the clicked session's own inherited copy, its source being gone [D1079].
pub struct Source {
    pub src: Ready,
    pub gone: bool,
}

/// What the command was asked: the new session's id and title, the answer (its turn's message
/// id), the place (else the one rule's), the menu's fingerprint, and the agent, model, effort
/// and fast tier it goes on with when another was picked [D1081].
pub struct Ask<'a> {
    pub fork: &'a str,
    pub title: &'a str,
    pub at: &'a str,
    pub place: Option<&'a str>,
    pub fingerprint: Option<&'a str>,
    pub to: Option<(&'a str, &'a str, Option<&'a str>, bool)>,
    pub account: Option<&'a str>,
}

pub fn record(dir: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(dir.join(RECORD)).ok()?).ok()
}

/// A fork's inherited copy; empty for any other session.
pub fn inherited(dir: &Path) -> Vec<Value> {
    let text = fs::read_to_string(dir.join(COPY)).unwrap_or_default();
    text.lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect()
}

/// Whether the fork's conversation begins from the hand-off, built from its inherited copy.
pub fn summary(dir: &Path) -> bool {
    record(dir).is_some_and(|r| r["summary"] == true)
}

/// A native fork that fell to the hand-off: its record says so from now on, so a rewind of its
/// first turn starts from the hand-off again [D90].
pub fn fell_back(dir: &Path) -> io::Result<()> {
    let Some(mut r) = record(dir) else {
        return Ok(());
    };
    r["summary"] = true.into();
    write_atomic(&dir.join(RECORD), &serde_json::to_vec(&r)?)
}

/// Whether the fork's next turn on `backend` begins from the hand-off, without asking [D90]: it
/// holds no conversation of its own, or its first launch was to fork one that no longer has the
/// answer, its source deleted first [D1089].
pub fn handoff(spec: &Spec, f: &Fold, backend: &str) -> bool {
    if !f.resume.contains_key(backend) {
        return summary(&spec.dir) || f.branching.contains(backend);
    }
    let at = (f.boundaries.iter()).find(|b| b.origin == "fork" && b.backend == backend);
    let native = at.zip(adapters::get(backend).and_then(|a| a.forking()));
    let run = || as_run(spec, f, backend, None);
    f.branching.contains(backend)
        && !native.is_some_and(|(at, a)| a.fork(&run(), at, None, Path::new(&spec.cwd)).is_ok())
}

/// The session's latest answer, the one its row menu's Fork forks from [D3105].
pub fn latest(spec: &Spec) -> Option<String> {
    let f = crate::fold(&spec.dir, true).ok()?.fold;
    let own = (f.boundaries.iter().rev()).find(|b| b.origin != "fork");
    let copied = || {
        record(&spec.dir)?["inherited"]
            .as_array()?
            .last()?
            .as_str()
            .map(String::from)
    };
    own.map(|b| b.cid.clone()).or_else(copied)
}

fn inherits(dir: &Path, at: &str) -> bool {
    record(dir)
        .is_some_and(|r| (r["inherited"].as_array()).is_some_and(|a| a.iter().any(|c| c == at)))
}

/// Whose turn `at` is: an inherited answer forks from its source while that's there [D1079].
pub fn source(data: &Path, spec: &Spec, at: &str) -> io::Result<Source> {
    let (mut cur, mut seen) = (spec.clone(), std::collections::HashSet::new());
    loop {
        seen.insert(cur.id.clone());
        let f = crate::fold(&cur.dir, true)?.fold;
        let own = f
            .boundaries
            .iter()
            .any(|b| b.cid == at && b.origin != "fork");
        if own || !inherits(&cur.dir, at) {
            return Ok(Source {
                src: (&cur).into(),
                gone: false,
            });
        }
        let from = record(&cur.dir).and_then(|r| r["source"].as_str().map(String::from));
        let next = from.filter(|id| !seen.contains(id) && seen.len() < 64);
        match next.map(|id| crate::load(data, &id)) {
            Some(Ok(src)) if session::retired(&src.dir).is_none() => cur = src,
            _ => {
                return Ok(Source {
                    src: (&cur).into(),
                    gone: true,
                });
            }
        }
    }
}

fn refused(error: &str, message: &str) -> Value {
    json!({"ok": false, "error": error, "message": message})
}

/// The one check for an answer [D1068]: the worktree row's files (`snapshot`, `none`, `gone`,
/// `sourceGone`; null in a chat with no project), the place the one rule picks, and a fingerprint
/// the command compares (proposed). A project folder that isn't a git repository has no fork
/// [D3107].
pub fn offer(data: &Path, spec: &Spec, s: &Source, at: &str) -> Value {
    if session::lifecycle(&spec.dir).0.is_some() {
        return refused("archived", "Restore this chat to fork from it.");
    }
    // The agent whose conversation the answer is in: picking it forks natively [D1081].
    let agent = if s.gone {
        inherits(&s.src.dir, at).then_some(None)
    } else {
        crate::fold(&s.src.dir, true).ok().and_then(|f| {
            (f.fold.boundaries.into_iter())
                .find(|b| b.cid == at && b.origin != "fork")
                .map(|b| Some(b.backend))
        })
    };
    let Some(agent) = agent else {
        return refused("gone", "This answer can't be forked any more.");
    };
    // A folder chat forks into copies of the repos it claimed [D3105].
    if crate::folder::chat(&s.src) {
        let f = crate::fold(&s.src.dir, true)
            .map(|f| f.fold)
            .unwrap_or_default();
        let each = repos::of(&s.src, s.gone, &order(&s.src.dir, &f), at);
        let (worktree, each, print) = repos::offer(&each, s.gone);
        return json!({"ok": true, "worktree": worktree, "repos": each,
            "default": "worktree", "agent": agent, "fingerprint": hashed(&format!("{}:{at}{print}", s.src.id))});
    }
    let project = (s.src.project.as_deref()).and_then(|p| projects::get(data, p).ok());
    let git = project
        .as_ref()
        .is_some_and(|p| Path::new(&p.folder).join(".git").exists());
    if project.is_some() && !git {
        return refused(
            "place",
            "This folder isn't a git repository, so it can't be forked.",
        );
    }
    let mut print = format!("{}:{at}", s.src.id);
    let worktree = match crate::rewind::end_of(&s.src, at) {
        _ if !git => None,
        _ if s.gone => Some("sourceGone"),
        Some(shot) => {
            print += &format!(":{}:{:?}", shot.tree, shot.head);
            Some(if shot.head.is_some() {
                "snapshot"
            } else {
                "gone"
            })
        }
        None => Some("none"),
    };
    let place = worktree.map_or("chat", |_| "worktree");
    print += &format!(":{worktree:?}");
    json!({"ok": true, "worktree": worktree, "default": place, "agent": agent,
        "fingerprint": hashed(&print)})
}

fn hashed(print: &str) -> String {
    let mut hash = DefaultHasher::new();
    print.hash(&mut hash);
    format!("{:016x}", hash.finish())
}

/// The turns `f`'s session holds, oldest first: inherited, its own, then one running.
fn order(dir: &Path, f: &Fold) -> Vec<String> {
    let inherited = record(dir)
        .map(|r| r["inherited"].clone())
        .unwrap_or_default();
    let mut order: Vec<String> = (inherited.as_array().into_iter().flatten())
        .filter_map(|c| c.as_str().map(String::from))
        .collect();
    order.extend(
        (f.boundaries.iter())
            .filter(|b| b.origin != "fork")
            .map(|b| b.cid.clone()),
    );
    order.extend(f.turns().map(|t| t.id.clone()));
    order
}

/// The thread up to the end of turn `at`'s answer: the inherited copy, then what still stands.
fn copy_of(dir: &Path, order: &[String], at: &str) -> io::Result<Vec<Value>> {
    // Each item with its place, its reference and its count under that reference in the source.
    let mut all: Vec<((u8, u64), Value, String, usize)> = vec![];
    crate::archive::each(dir, |item, at| {
        let nth = all.last().filter(|l| l.2 == at).map_or(0, |l| l.3 + 1);
        all.push((crate::archive::place(item, &at), item.clone(), at, nth));
    })?;
    let next = order.iter().skip_while(|c| *c != at).nth(1);
    let input = |i: &Value| i["kind"] == "input" && next.is_some_and(|n| i["cid"] == n.as_str());
    // A night's decision logged past the next message still goes with its turn, in place [§8].
    if let Some(cut) = all.iter().position(|a| input(&a.1)) {
        let to = all[cut].0;
        let late = all.split_off(cut).into_iter().filter(|a| a.0 < to);
        all.extend(late);
    }
    all.sort_by_key(|a| a.0);
    let (mut items, refs): (Vec<_>, _) = all.into_iter().map(|(_, i, r, n)| (i, (r, n))).unzip();
    crate::handoff::check::copied(&mut items, refs);
    Ok(items)
}

/// Writes the fork's own record and its note, once each, then lets it take work.
pub fn made(data: &Path, record: &Value, call_in: CallIn) -> io::Result<()> {
    let id = record["fork"].as_str().unwrap_or("");
    crate::check_id(id)?;
    let dir = session_dir(data, id);
    write_atomic(&dir.join(RECORD), &serde_json::to_vec(record)?)?;
    let mut noted = false;
    if dir.join("log").exists() {
        crate::read(&dir, |i| {
            noted |= i["kind"] == "note" && i["event"] == "forked"
        })?;
    }
    if !noted {
        let mut note = record.clone();
        note["event"] = "forked".into();
        let reply = call_in(id, json!({"op": "note", "data": note}))?;
        if reply["ok"] != true {
            return Err(io::Error::other(format!(
                "the fork's note: {}",
                reply["error"]
            )));
        }
    }
    match fs::remove_file(dir.join(FORKING)) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Makes the fork under the source's fence, held until its record is written [D1072, D1089]. The
/// caller settled the source first. Success only once the fork holds all it needs [D35].
pub fn fork(data: &Path, spec: &Spec, s: &Source, ask: &Ask, call_in: CallIn) -> io::Result<Value> {
    let _fence = session::fence(data, &s.src)?;
    let offer = offer(data, spec, s, ask.at);
    if offer["ok"] != true {
        return Ok(offer);
    }
    if ask.fingerprint.is_some_and(|p| offer["fingerprint"] != p) {
        return Ok(refused(
            "changed",
            "This answer changed. Open the menu again.",
        ));
    }
    if ask.to.is_some_and(|(b, ..)| adapters::get(b).is_none()) {
        return Ok(refused("agent", "That agent isn't available."));
    }
    if session_dir(data, ask.fork).exists() {
        return Ok(refused("taken", "There's already a chat with that id."));
    }
    let place = ask.place.unwrap_or(offer["default"].as_str().unwrap_or(""));
    let offered = match place {
        "worktree" => !offer["worktree"].is_null(),
        "chat" => s.src.project.is_none(),
        _ => false,
    };
    if !offered {
        return Ok(refused("place", "This answer can't be forked there."));
    }
    let f = crate::fold(&s.src.dir, true)?.fold;
    let at = (f.boundaries.iter())
        .find(|b| b.cid == ask.at && !s.gone)
        .cloned();
    // The agent and account the answer was on, which may not be the session's now [D1081].
    let (backend, account) = match &at {
        Some(b) => (b.backend.clone(), b.account.clone()),
        None => {
            let now = if f.backend.is_empty() {
                &s.src.backend
            } else {
                &f.backend
            };
            (
                now.clone(),
                f.accounts.get(now).cloned().unwrap_or_default(),
            )
        }
    };
    // Settings › Routing's rules hold before anything is made, as a send's do [D376, D388 Q10].
    let mut run = as_run(&s.src, &f, &backend, Some(&account));
    if let Some((_, m, e, _)) = ask.to {
        (run.model, run.effort) = (Some(m.into()), e.map(String::from));
    }
    if let Err(e) = run.ruled(ask.to.map_or(backend.as_str(), |(b, ..)| b)) {
        return Ok(refused("barred", &e));
    }
    let mut op = rf::Op {
        fork: ask.fork.into(),
        account,
        at,
        backend,
        ..rf::Op::default()
    };
    rf::write(&s.src, &mut op, "prepared")?;
    match build(data, s, &f, ask, place, &mut op, call_in) {
        Ok(reply) => Ok(reply),
        // Rolled back on proof: an unheard native fork is removed first, or it all stays recorded.
        Err(e) if op.phase != "made" => {
            if op.phase == "conversation" && rf::unfork(&s.src, &op).is_err() {
                return Ok(refused(
                    "uncertain",
                    &format!(
                        "The fork didn't finish: {e}. It finishes before the next message here."
                    ),
                ));
            }
            rf::remove(data, ask.fork).and_then(|()| rf::clear(&s.src))?;
            Ok(refused("failed", &format!("Couldn't fork: {e}")))
        }
        Err(e) => Ok(refused(
            "unfinished",
            &format!("The fork didn't finish: {e}. It finishes before the next message here."),
        )),
    }
}

fn build(
    data: &Path,
    s: &Source,
    f: &Fold,
    ask: &Ask,
    place: &str,
    op: &mut rf::Op,
    call_in: CallIn,
) -> io::Result<Value> {
    let src = &s.src;
    rf::write(src, op, "files")?;
    let run = as_run(src, f, &op.backend, Some(&op.account));
    // Another vendor's agent has no native fork: it begins from the hand-off [D1081, D90].
    let other = ask.to.filter(|(b, ..)| *b != op.backend);
    let worktree = place == "worktree";
    let cwd = if worktree {
        worktrees::path(data, ask.fork)
    } else {
        session_dir(data, ask.fork).join("scratch")
    };
    let new = crate::create(
        data,
        &Spec {
            id: ask.fork.into(),
            backend: other.map_or(op.backend.clone(), |(b, ..)| b.into()),
            mode: "pipe".into(),
            cwd: cwd.display().to_string(),
            project: src.project.clone(),
            // The picked model in the fork's own record, as a model switch; no effort is the CLI's
            // default, as `set` [D1081, D1089].
            model: ask
                .to
                .map_or(run.model.clone(), |(_, m, ..)| Some(m.into())),
            effort: ask
                .to
                .map_or(run.effort.clone(), |(_, _, e, _)| e.map(String::from)),
            fast: ask.to.map_or(run.fast, |(.., fast)| fast),
            // Full access isn't carried into a session nobody picked it for [D187].
            level: crate::overnight::own_level(&src.dir, &src.level).filter(|l| l != "full"),
            opts: src.opts.clone(),
            created: now_ms(),
            fork_of: Some(src.id.clone()),
            starts_on: other
                .and(ask.account)
                .filter(|id| !id.is_empty())
                .map(String::from),
            ..Spec::default()
        },
    )?;
    fs::write(new.dir.join(FORKING), b"")?;
    write_atomic(&new.dir.join("title"), ask.title.as_bytes())?;
    crate::account::keep_homes(&src.dir, &new.dir)?;
    let order = order(&src.dir, f);
    let left_out = if worktree && crate::folder::chat(src) {
        let each = repos::of(src, s.gone, &order, ask.at);
        repos::make(src, &new, each, ask.title)?
    } else if worktree {
        let project = projects::get(data, src.project.as_deref().unwrap_or(""))?;
        // The answer's end snapshot; with none, or its source gone, the files as they are now [D1068].
        let ended = (!s.gone)
            .then(|| crate::rewind::end_of(src, ask.at))
            .flatten();
        let shot = match ended {
            Some(shot) => shot,
            None => now_of(src)?,
        };
        let base = crate::share::base(data, src);
        worktrees::create(
            &new,
            &project,
            base.as_deref(),
            shot.head.as_deref(),
            ask.title,
            None,
        )?;
        write_shot(src, &shot, &cwd)?
    } else {
        fs::create_dir_all(&cwd)?;
        vec![]
    };
    let copied = copy_of(&src.dir, &order, ask.at)?;
    let lines: String = copied.iter().map(|item| format!("{item}\n")).collect();
    write_atomic(&new.dir.join(COPY), lines.as_bytes())?;
    // The copied messages' files, the images made, the drawings, the tools' pages and the pictures its
    // rows show are the fork's own, so they show and open after the source's delete [D289].
    let ids =
        (copied.iter()).flat_map(|item| item["parts"]["files"].as_array().into_iter().flatten());
    let ids = (ids.filter_map(|file| file["id"].as_str()))
        .chain(copied.iter().filter_map(|item| item["attachment"].as_str()))
        .map(String::from);
    let notes = (copied.iter()).flat_map(|item| crate::message::notes::kept(&item["parts"]));
    let sent = (ids.chain(notes))
        .filter(|id| crate::check_id(id).is_ok())
        .map(|id| [&src.dir, &new.dir].map(|d| crate::message::sent(d).join(&id)));
    let drawn = (copied.iter())
        .filter(|item| item["event"] == "draw" && item["phase"] == "start")
        .filter_map(|item| item["id"].as_str().filter(|id| crate::draw::is_id(id)))
        .map(|id| [&src.dir, &new.dir].map(|d| crate::draw::dir(d).join(id)));
    let apps = (copied.iter())
        .filter(|item| item["event"] == "app" && item["phase"] == "start")
        .filter_map(|item| item["id"].as_str().filter(|id| crate::draw::app::is_id(id)))
        .map(|id| [&src.dir, &new.dir].map(|d| crate::draw::app::dir(d).join(id)));
    let rows = crate::thread::Thread::settled(&copied).items;
    let viewed = (rows.iter().filter_map(|row| row["picture"].as_str()))
        .map(|id| [&src.dir, &new.dir].map(|d| d.join("viewed").join(id)));
    for [from, to] in sent.chain(drawn).chain(apps).chain(viewed) {
        let Ok(found) = fs::read_dir(from) else {
            continue;
        };
        fs::create_dir_all(&to)?;
        // Plain files only: an agent writes in a drawing's folder.
        let plain = |f: &fs::DirEntry| f.file_type().is_ok_and(|t| t.is_file());
        for file in found.flatten().filter(plain) {
            fs::copy(file.path(), to.join(file.file_name()))?;
        }
    }
    let forked = match other {
        Some(_) => None,
        None => repos::conversation(src, f, op, &run, &cwd)?,
    };
    let mut inherited: Vec<&str> = order
        .iter()
        .map(String::as_str)
        .take_while(|c| *c != ask.at)
        .collect();
    inherited.push(ask.at);
    let at = op.at.as_ref();
    op.record = json!({"fork": ask.fork, "source": src.id, "at": ask.at,
        "where": worktree.then_some("worktree"), "summary": forked.is_none(), "leftOut": left_out,
        "backend": op.backend, "account": op.account, "moved": forked.as_ref().map(|k| &k.conv),
        "branch": forked.as_ref().zip(at).is_some_and(|(k, b)| k.conv == b.conv),
        "turns": forked.as_ref().map(|k| k.turns), "end": at.and_then(|b| b.end.clone()),
        "inherited": inherited, "cwd": src.cwd});
    rf::write(src, op, "made")?;
    made(data, &op.record, call_in)?;
    rf::clear(src)?;
    Ok(json!({"ok": true, "session": ask.fork}))
}
