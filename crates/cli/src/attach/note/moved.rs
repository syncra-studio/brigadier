//! Notes moved from their session to their project [D913 D916 D922]: each session's `notes/` and
//! Home's `home-notes/` go to the project's notes folder, or the shared one for chats in none. The
//! whole plan (old place, new place, the id there) is written to `notes-moves.json` before anything
//! moves, so a move cut short is finished by the next run and nothing is lost. A note whose side
//! chat is working stays where it is, still read there, and moves once its chat has stopped.

use super::{all_chats, bound, chats_of, folder, images, list, lock_dir, resave};
use crate::{owner, sessions};
use brigadier_core::{self as core, check_id, fold::Owner, projects};
use brigadier_frames::{procs, take_lock};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

/// Data folders whose migration plan is already completely settled in this process.
static SETTLED: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();

fn settled_set() -> &'static Mutex<HashSet<PathBuf>> {
    SETTLED.get_or_init(|| Mutex::new(HashSet::new()))
}

fn is_settled(data: &Path) -> bool {
    settled_set().lock().is_ok_and(|set| set.contains(data))
}

fn mark_settled(data: &Path) {
    if let Ok(mut set) = settled_set().lock() {
        set.insert(data.to_path_buf());
    }
}

#[derive(Serialize, Deserialize, Clone)]
struct Move {
    /// The note's id where it was, and in its new folder: another only if that one was taken.
    id: String,
    new: String,
    from: PathBuf,
    to: PathBuf,
    /// The project it goes to, whose folder its side chats read; None: a chat in none.
    project: Option<String>,
    done: bool,
}

#[derive(Serialize, Deserialize, Default)]
struct Plan {
    moves: Vec<Move>,
}

fn plan_file(data: &Path) -> PathBuf {
    data.join("notes-moves.json")
}

/// Moves what can move now: planned on the first run, then each run moves what still waits.
pub(crate) fn settle(data: &Path) -> io::Result<()> {
    if is_settled(data) {
        return Ok(());
    }
    let path = plan_file(data);
    if let Ok(bytes) = fs::read(&path)
        && let Ok(plan) = serde_json::from_slice::<Plan>(&bytes)
        && plan.moves.iter().all(|m| m.done)
    {
        mark_settled(data);
        return Ok(());
    }
    let _lock = projects::lock(data, "notes-moves.lock")?;
    // Re-read under lock to avoid TOCTOU with concurrent startup callers.
    let mut plan = read_plan(data)?;
    if plan.moves.iter().all(|m| m.done) {
        mark_settled(data);
        return Ok(());
    }
    let all = procs::all();
    for i in 0..plan.moves.len() {
        if plan.moves[i].done {
            continue;
        }
        let m = plan.moves[i].clone();
        if !still(data, &m, &all)? {
            continue;
        }
        // A note written or deleted right now moves on a later run. Never waited for: a delete
        // holding its folder's lock can end up here.
        fs::create_dir_all(&m.to)?;
        let free = |dir: &Path| take_lock(&dir.join(".lock"));
        let _from = match m.from.exists().then(|| free(&m.from)).transpose()? {
            Some(None) => continue,
            lock => lock,
        };
        let Some(_to) = free(&m.to)? else {
            continue;
        };
        carry(data, &m)?;
        plan.moves[i].done = true;
        core::write_atomic(&path, &serde_json::to_vec_pretty(&plan)?)?;
    }
    if plan.moves.iter().all(|m| m.done) {
        mark_settled(data);
    }
    Ok(())
}

/// The plan, planned and written on the first run. Held under `notes-moves.lock`.
fn read_plan(data: &Path) -> io::Result<Plan> {
    let path = plan_file(data);
    match fs::read(&path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            let created = planned(data)?;
            core::write_atomic(&path, &serde_json::to_vec_pretty(&created)?)?;
            Ok(created)
        }
        Err(e) => Err(e),
    }
}

/// The note's side chats, in either place as a move cut short leaves them; only those whose own
/// spec says so, as an agent can write the record.
fn side_chats(data: &Path, m: &Move) -> Vec<String> {
    (chats_of(&m.from, &m.id).into_iter())
        .chain(chats_of(&m.to, &m.new))
        .filter(|c| bound(data, &m.from, &m.id, c) || bound(data, &m.to, &m.new, c))
        .collect()
}

/// Whether the note's side chats can move: none is working, and an idle one's host, which still
/// holds the old folder, exits, so its next turn starts in the new one.
fn still(data: &Path, m: &Move, all: &[procs::Proc]) -> io::Result<bool> {
    let chats = side_chats(data, m);
    if chats.iter().any(|c| sessions::working(data, c, all)) {
        return Ok(false);
    }
    for chat in &chats {
        if owner::state(data, chat) != Owner::Dead {
            // Its agent waits between turns, and a host exits only once nothing of its own runs.
            owner::call(data, chat, json!({"op": "stop", "by": "idle"}))?;
            core::background::end_left(&core::session_dir(data, chat))?;
            owner::release(data, chat)?;
        }
    }
    Ok(true)
}

/// `note <id> move <note> <project>`: the note at `path` to that project's folder, or with none to
/// the shared one, with its images, its side chats, its pin in the list and the sidebar's.
pub(super) fn to_project(
    data: &Path,
    path: &Path,
    note: &str,
    project: Option<&str>,
) -> io::Result<Value> {
    if let Some(p) = project {
        check_id(p)?;
        projects::get(data, p)?;
    }
    let from = path.parent().unwrap_or(data).to_path_buf();
    let to = folder(data, project);
    if from != to && (path.exists() || !chats_of(&from, note).is_empty()) {
        let m = Move {
            id: note.into(),
            new: note.into(),
            from: from.clone(),
            to: to.clone(),
            project: project.map(String::from),
            done: false,
        };
        let refused = |error: &str| Ok(json!({"ok": false, "error": error}));
        // Always in one order, so two moves the opposite ways never wait for each other.
        let _first = lock_dir((&from).min(&to))?;
        let _second = lock_dir((&from).max(&to))?;
        // Before its chats are stopped, so a refused move leaves them running.
        if to.join(format!("{note}.md")).exists() {
            return refused("That project already has this note.");
        }
        if !still(data, &m, &procs::all())? {
            return refused("Its chat is working. Move the note once it stops.");
        }
        carry_recorded(data, &m)?;
        if list::pins(&from).iter().any(|id| id == note) {
            list::pin(&to, note, true)?;
            list::pin(&from, note, false)?;
        }
        list::invalidate(path);
    }
    // The sidebar's pin of it opens it in its new project, "" for none.
    let pins = crate::pins::run(data, &["pins".into()])?;
    for pin in pins["pins"].as_array().into_iter().flatten() {
        if pin["kind"] == "note" && pin["note"] == note {
            let mut pin = pin.clone();
            pin["project"] = project.unwrap_or_default().into();
            crate::pins::run(data, &["pins".into(), "add".into(), pin.to_string()])?;
        }
    }
    Ok(json!({"ok": true}))
}

/// A note not moved yet, by its id: where it still is.
pub(crate) fn waiting(data: &Path, note: &str) -> Option<PathBuf> {
    if is_settled(data) {
        return None;
    }
    let plan: Plan = serde_json::from_slice(&fs::read(plan_file(data)).ok()?).ok()?;
    let m = plan.moves.into_iter().find(|m| !m.done && m.id == note)?;
    Some(m.from.join(format!("{note}.md")))
}

/// The notes still waiting to move into `to`.
pub(crate) fn waiting_into(data: &Path, to: &Path) -> Vec<PathBuf> {
    if is_settled(data) {
        return vec![];
    }
    let Some(plan) = fs::read(plan_file(data))
        .ok()
        .and_then(|b| serde_json::from_slice::<Plan>(&b).ok())
    else {
        return vec![];
    };
    (plan.moves.into_iter())
        .filter(|m| !m.done && m.to == to)
        .map(|m| m.from.join(format!("{}.md", m.id)))
        .filter(|p| p.exists())
        .collect()
}

/// Every note and side chat record in a session's or Home's notes folder, with where it goes.
/// Home's go to the project whose Home has its tab open, else the shared folder.
fn planned(data: &Path) -> io::Result<Plan> {
    let list = projects::list(data)?;
    let known = |p: Option<String>| p.filter(|p| list.iter().any(|x| &x.id == p));
    let mut roots = projects::Roots::default();
    // Each folder with its session's project; Home's (None) by the Home that has the note's tab open.
    let mut places: Vec<(PathBuf, Option<Option<String>>)> = vec![];
    for id in core::ids(data) {
        if let Ok(spec) = core::load(data, &id) {
            let project = known(projects::of(&spec, &list, &mut roots));
            places.push((spec.dir.join("notes"), Some(project)));
        }
    }
    places.push((data.join("home-notes"), None));
    let homes = home_tabs(data);
    let home_of = |note: &str| {
        (homes.iter())
            .find(|(_, tabs)| tabs.contains(note))
            .and_then(|(p, _)| known(p.clone()))
    };
    let mut taken: BTreeSet<PathBuf> = BTreeSet::new();
    let mut moves = vec![];
    for (from, fixed) in places {
        let mut stems = BTreeSet::new();
        for entry in fs::read_dir(&from).into_iter().flatten().flatten() {
            let path = entry.path();
            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            if matches!(ext, "md" | "chat") && check_id(stem).is_ok() {
                stems.insert(stem.to_string());
            }
        }
        for id in stems {
            let project = fixed.clone().unwrap_or_else(|| home_of(&id));
            let to = folder(data, project.as_deref());
            // Ids are random, so this is a different note only by a rare chance: it gets another id.
            let free =
                |n: &str| !to.join(format!("{n}.md")).exists() && !taken.contains(&to.join(n));
            let new = if free(&id) {
                id.clone()
            } else {
                format!("{id}-{}", &brigadier_frames::system::uuid()[..8])
            };
            taken.insert(to.join(&new));
            moves.push(Move {
                id,
                new,
                from: from.clone(),
                to,
                project,
                done: false,
            });
        }
    }
    Ok(Plan { moves })
}

/// Each Home's open note tabs, by the project its Home is (None: Chats').
fn home_tabs(data: &Path) -> Vec<(Option<String>, BTreeSet<String>)> {
    let mut all = vec![];
    for entry in fs::read_dir(data).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(key) = name
            .strip_prefix("home-tabs")
            .and_then(|n| n.strip_suffix(".json"))
        else {
            continue;
        };
        let project = key
            .strip_prefix('-')
            .map(|p| p.trim_end_matches("--page").to_string());
        let tabs: Value = (fs::read(entry.path()).ok())
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let notes = (tabs["tabs"].as_array().into_iter().flatten())
            .filter(|t| t["kind"] == "note")
            .filter_map(|t| t["target"].as_str().map(String::from))
            .collect();
        all.push((project, notes));
    }
    all
}

/// One note's move, each part safe to do again: its images, its chats' record, its chats, then its
/// file, so one cut short is still found in its old place to do again, then its tabs.
fn carry(data: &Path, m: &Move) -> io::Result<()> {
    fs::create_dir_all(&m.to)?;
    let md = m.to.join(format!("{}.md", m.new));
    let chats = side_chats(data, m);
    let bring = |ext: &str| {
        let from = m.from.join(format!("{}.{ext}", m.id));
        match from.exists() {
            true => fs::rename(&from, m.to.join(format!("{}.{ext}", m.new))),
            false => Ok(()),
        }
    };
    bring("images")?;
    bring("chat")?;
    let reads = (m.project.as_deref())
        .and_then(|p| projects::get(data, p).ok())
        .map(|p| p.folder);
    for chat in &chats {
        let Ok(mut spec) = core::load(data, chat) else {
            continue;
        };
        spec.cwd = m.to.display().to_string();
        spec.opts.insert("note".into(), md.display().to_string());
        match &reads {
            Some(r) => spec.opts.insert("reads".into(), r.clone()),
            None => spec.opts.remove("reads"),
        };
        resave(&spec)?;
    }
    bring("md")?;
    if m.new != m.id && md.exists() {
        let text = images::renamed(&fs::read_to_string(&md)?, &m.id, &m.new);
        core::write_atomic(&md, text.as_bytes())?;
    }
    if m.new != m.id {
        retarget(data, &m.from, &m.id, &m.new)?;
    }
    Ok(())
}

/// `carry`, written to the plan first: one that fails is put back, and one cut short or that cannot
/// be put back is finished by the next `settle`.
fn carry_recorded(data: &Path, m: &Move) -> io::Result<()> {
    let _lock = projects::lock(data, "notes-moves.lock")?;
    let path = plan_file(data);
    let mut plan = read_plan(data)?;
    plan.moves.push(m.clone());
    core::write_atomic(&path, &serde_json::to_vec_pretty(&plan)?)?;
    if let Ok(mut set) = settled_set().lock() {
        set.remove(data);
    }
    let specs: Vec<core::Spec> = (side_chats(data, m).iter())
        .filter_map(|c| core::load(data, c).ok())
        .collect();
    let carried = carry(data, m);
    if carried.is_err() && put_back(m, &specs).is_err() {
        return carried;
    }
    plan.moves.pop();
    core::write_atomic(&path, &serde_json::to_vec_pretty(&plan)?)?;
    if plan.moves.iter().all(|m| m.done) {
        mark_settled(data);
    }
    carried
}

/// Undoes a `carry` that failed part way: its files back where they were, its chats' specs as before.
fn put_back(m: &Move, specs: &[core::Spec]) -> io::Result<()> {
    for ext in ["md", "chat", "images"] {
        let (from, to) = (
            m.from.join(format!("{}.{ext}", m.id)),
            m.to.join(format!("{}.{ext}", m.new)),
        );
        if to.exists() && !from.exists() {
            fs::rename(&to, &from)?;
        }
    }
    specs.iter().try_for_each(resave)
}

/// Saved note tabs that named `old` name `new`: only those of the owner it came from, its session's
/// or each Home's, as another's tab of that id was another note.
fn retarget(data: &Path, from: &Path, old: &str, new: &str) -> io::Result<()> {
    let owners: Vec<PathBuf> = match from == data.join("home-notes") {
        true => (fs::read_dir(data).into_iter().flatten().flatten())
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .is_some_and(|n| n.to_string_lossy().starts_with("home-tabs"))
            })
            .collect(),
        false => from
            .parent()
            .map(|s| s.join("tabs.json"))
            .into_iter()
            .collect(),
    };
    for path in owners
        .into_iter()
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
    {
        let Some(mut tabs) = fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        else {
            continue;
        };
        let mut changed = false;
        let mut fix = |t: &mut Value| {
            if t["kind"] == "note" && t["target"] == old {
                t["target"] = new.into();
                changed = true;
            }
        };
        for c in tabs["closed"].as_array_mut().into_iter().flatten() {
            fix(&mut c["tab"]);
        }
        for t in tabs["tabs"].as_array_mut().into_iter().flatten() {
            fix(t);
        }
        if changed {
            // A new revision, so an app that read these tabs takes the new targets [ARCHITECTURE].
            tabs["rev"] = (tabs["rev"].as_u64().unwrap_or(0) + 1).into();
            core::write_atomic(&path, &serde_json::to_vec_pretty(&tabs)?)?;
        }
    }
    Ok(())
}

/// Whether a session still holds a note that waits to move: its delete waits too [D916].
pub(crate) fn holds(dir: &Path) -> bool {
    !all_chats(&dir.join("notes")).is_empty()
        || (fs::read_dir(dir.join("notes"))
            .into_iter()
            .flatten()
            .flatten())
        .any(|e| e.path().extension().is_some_and(|x| x == "md"))
}
