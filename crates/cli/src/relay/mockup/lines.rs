//! Each board agent's line as it works, from its first second: its own words, else its newest call, the
//! board's own commands saying theirs.

use brigadier_core::board::{self, Agent, Board};
use brigadier_core::{self as core};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, Once};
use std::time::{Duration, Instant};

/// What an agent's line already says: its lead's folder, its running call, its words, and whether it works.
#[derive(Default)]
struct Seen {
    dir: PathBuf,
    call: String,
    said: String,
    works: bool,
}
/// By worker id.
static SEEN: Mutex<BTreeMap<String, Seen>> = Mutex::new(BTreeMap::new());
static TICK: Once = Once::new();
const MAX: usize = 60;

/// Whether an agent's line stays on its end: its page is ready, or its build, review or last fix is in.
fn ended(a: &Agent) -> bool {
    match a.role.as_str() {
        "designer" => a.line == "Ready",
        "builder" | "reviewer" => a.state == "idle",
        _ => false,
    }
}

/// The daemon's pass over session `id`'s changed row: a worker's line (or a held builder) on its
/// lead's board, or a lead's ended turn settling findings it took over.
pub(crate) fn pass(data: &Path, id: &str, row: &Value) {
    let w = &row["worker"];
    if w.is_null() {
        lead(data, id, row);
        return;
    }
    let Some(parent) = w["parent"].as_str() else {
        return;
    };
    let dir = core::session_dir(data, parent);
    if !board::path(&dir).exists() {
        return;
    }
    held_builder(data, &dir, parent, id, row, w);
    let running = row["running"] == true;
    let now = &w["now"];
    // A call's file comes after its start: its line then says it.
    let call = (now["id"].as_str()).map(|c| format!("{c} {}", now["input"].as_str().unwrap_or("")));
    let call = call.unwrap_or_default();
    let said = w["saying"].as_str().unwrap_or("");
    let line = {
        let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
        let last = seen.entry(id.into()).or_default();
        let (called, spoke) = (last.call != call, last.said != said);
        *last = Seen {
            dir: dir.clone(),
            call: call.clone(),
            said: said.into(),
            works: running && w["kind"] == "working",
        };
        if !running {
            None
        } else if spoke && !said.is_empty() {
            Some(sentence(said))
        } else if called && !call.is_empty() {
            words(now)
        } else if call.is_empty() && said.is_empty() && row["state"] == "working" {
            // Up and reading its brief: no longer Starting.
            Some("Reading the brief".into())
        } else {
            None
        }
    };
    TICK.call_once(|| drop(std::thread::spawn(tick)));
    let Some(line) = line.filter(|l| !l.is_empty()) else {
        return;
    };
    let first = call.is_empty() && said.is_empty();
    let _ = board::update_on(
        &dir,
        |b| b.agent(id).is_some(),
        |b| {
            let a = (b.agent_mut(id))
                // One held at its limit works again once its turn goes on.
                .filter(|a| matches!(a.state.as_str(), "working" | "idle" | "waiting") && !ended(a))
                .filter(|a| !first || a.line == "Starting" || a.state == "waiting")
                .filter(|a| a.line != line)
                .ok_or("")?;
            (a.state, a.line) = ("working".into(), line.clone());
            Ok(())
        },
    );
}

/// Whether lead fix message `cid` has ended (or left the queue without running): still in flight,
/// queued, open in `fold`, waiting behind another turn, or being carried on keeps it working.
fn fix_ended(cid: &str, q: Option<&Value>, f: &core::fold::Fold, row: &Value) -> bool {
    if super::talk::sending(cid) {
        return false;
    }
    let queued = |id: &str| {
        q.is_some_and(|q| {
            (q["items"].as_array().into_iter().flatten()).any(|i| i["id"] == id)
                || q["editing"]["id"] == id
        })
    };
    if queued(cid) {
        return false;
    }
    let claimed: Vec<&str> = q
        .and_then(|q| q["claims"].as_array())
        .into_iter()
        .flatten()
        .filter(|pair| pair[0] == cid)
        .filter_map(|pair| pair[1].as_str())
        .collect();
    if claimed.iter().any(|c| queued(c)) {
        return false;
    }
    let mut ids: BTreeSet<String> = BTreeSet::new();
    let prefix = format!("{cid}.");
    for k in f.cids.keys() {
        if k == cid || k.starts_with(&prefix) {
            ids.insert(k.clone());
        }
    }
    for c in claimed {
        if f.cids.contains_key(c) {
            ids.insert(c.into());
        }
    }
    // Follow auto-switch / reconnect continuations (`fold.carried`: old_turn -> new_cid).
    loop {
        let next: Vec<String> = ids
            .iter()
            .filter_map(|id| f.carried.get(id))
            .filter(|to| !ids.contains(*to))
            .cloned()
            .collect();
        if next.is_empty() {
            break;
        }
        ids.extend(next);
    }
    if ids.is_empty() {
        return true;
    }
    let has_id = |t: &core::fold::Turn| {
        ids.contains(&t.id)
            || t.cid.as_deref().is_some_and(|c| ids.contains(c))
            || t.joined.iter().any(|c| ids.contains(c))
            || (t.origin == "agent" && ids.contains(&t.of))
    };
    if f.waiting.iter().any(has_id) {
        return false;
    }
    if f.turn.as_ref().is_some_and(has_id) {
        // `row` matching this fold snapshot says whether the open turn died without logging an end.
        return row["items"].as_u64() == Some(f.items)
            && matches!(
                row["state"].as_str(),
                Some("interrupted" | "undelivered" | "uncertain")
            );
    }
    let last_mine = f.last.as_ref().is_some_and(|l| {
        l["id"].as_str().is_some_and(|i| ids.contains(i))
            || l["cid"].as_str().is_some_and(|c| ids.contains(c))
    });
    if last_mine
        && (row["items"].as_u64() != Some(f.items)
            || row["state"] == "reconnecting"
            || row["holding"] == true
            || row["rebirth"].is_string())
    {
        return false;
    }
    true
}

/// A lead fixing a finding itself (no builder reachable) that ends without `resolve`: reopen each
/// working finding only once its own fix message's turn has ended, and no builder of its feature is
/// active.
fn lead(data: &Path, id: &str, row: &Value) {
    let dir = core::session_dir(data, id);
    if !board::path(&dir).exists() {
        return;
    }
    let has_builder = |b: &Board| {
        (b.agents.iter()).any(|a| {
            a.role == "builder" && a.id != id && matches!(a.state.as_str(), "working" | "waiting")
        })
    };
    let Some(b) = board::read(&dir) else {
        return;
    };
    let alone = b.all().filter(|b| !has_builder(b));
    let fixes: Vec<String> = (alone.flat_map(|b| &b.pins))
        .filter(|p| p.kind == "finding" && p.state == "working")
        .filter_map(|p| p.fix.clone())
        .collect();
    if fixes.is_empty() {
        return;
    }
    // Read queue before fold: drain logs `input` before removing from `queue.json`.
    let q = fs::read(dir.join("queue.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    let Ok(folded) = core::fold(&dir, true) else {
        return;
    };
    let ended: BTreeSet<String> = fixes
        .into_iter()
        .filter(|cid| fix_ended(cid, q.as_ref(), &folded.fold, row))
        .collect();
    if ended.is_empty() {
        return;
    }
    let _ = board::update(&dir, |b| {
        let mut reopened = false;
        b.each(|b| {
            if has_builder(b) {
                return;
            }
            for p in (b.pins.iter_mut()).filter(|p| {
                p.kind == "finding"
                    && p.state == "working"
                    && p.fix.as_deref().is_some_and(|c| ended.contains(c))
            }) {
                (p.state, p.fix) = ("open".into(), None);
                reopened = true;
            }
            super::build::reviewed(b);
        });
        reopened.then_some(()).ok_or_else(String::new)
    });
}

/// A builder started by the lead (`brigadier start`) isn't on the board until `brigadier mockup
/// building`: if a usage limit holds it before its first turn, put it on the Built frame as waiting
/// instead of leaving the board on Starting.
fn held_builder(data: &Path, dir: &Path, parent: &str, id: &str, row: &Value, w: &Value) {
    let kind = w["kind"].as_str().unwrap_or("");
    if !matches!(kind, "limit" | "needsYou") {
        return;
    }
    let Some(brief) = w["brief"]
        .as_str()
        .filter(|b| b.contains(super::build::BOARD))
    else {
        return;
    };
    let resets = if kind == "limit" {
        w["due"]
            .as_u64()
            .filter(|&d| d > 0)
            .or_else(|| row["resets"].as_u64().filter(|&d| d > 0))
    } else if row["state"] == "waiting_answer" {
        let Some(r) = crate::workers::record(data, parent, id)
            .filter(|r| r.state == "held" && !r.hold.is_null() && r.hold["retry"] != true)
        else {
            return;
        };
        r.hold["resets"].as_u64().filter(|&d| d > 0)
    } else {
        return;
    };
    let target = |b: &Board| -> Option<String> {
        if b.phase != "building" || b.agent(id).is_some() {
            return None;
        }
        if !super::build::brief_for(brief, super::build::picked(b)?) {
            return None;
        }
        let built = (b.frames.iter().rev()).find(|f| f.kind == "built" && f.state == "drawing")?;
        let has_builder = (b.agents.iter()).any(|a| {
            a.frame == built.id
                && a.role == "builder"
                && matches!(a.state.as_str(), "working" | "idle" | "waiting")
        });
        (!has_builder).then(|| built.id.clone())
    };
    if !board::read(dir).is_some_and(|b| b.all().any(|b| target(b).is_some())) {
        return;
    }
    let model = w["model"].as_str().unwrap_or("");
    let line = super::designers::waits(resets);
    let _ = board::update_on(
        dir,
        |b| target(b).is_some(),
        |b| {
            let fid = target(b).ok_or("")?;
            b.add_agent(id, "builder", &fid, "Builder", model);
            if let Some(a) = b.agent_mut(id) {
                (a.state, a.line) = ("waiting".into(), line.clone());
            }
            Ok(())
        },
    );
}

/// A long step's line says how long it has run, every 10 s: the call it is on, else the part it thinks on.
fn tick() {
    let mut since: BTreeMap<String, (String, String, Instant)> = BTreeMap::new();
    loop {
        std::thread::sleep(Duration::from_secs(1));
        let on: Vec<(String, PathBuf, bool)> = (SEEN.lock())
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|(_, s)| s.works)
            .map(|(id, s)| (id.clone(), s.dir.clone(), !s.call.is_empty()))
            .collect();
        since.retain(|id, _| on.iter().any(|(i, ..)| i == id));
        for (id, dir, calls) in on {
            let on = |b: &Board| b.agent(&id).is_some();
            let Some(b) = board::read_on(&dir, on) else {
                continue;
            };
            let Some(a) = b.agent(&id).filter(|a| a.state == "working" && !ended(a)) else {
                continue;
            };
            let f = b.frame(&a.frame);
            // A drawn page its designer changes, no section announced: the line it was given.
            let again = a.role == "designer"
                && f.is_some_and(|f| f.state == "ready" || (f.step.is_none() && f.drawn > 0));
            let at = (since.entry(id.clone()))
                .or_insert_with(|| (a.line.clone(), a.line.clone(), Instant::now()));
            if at.1 != a.line {
                *at = (a.line.clone(), a.line.clone(), Instant::now());
            }
            let secs = at.2.elapsed().as_secs() / 10 * 10;
            if secs == 0 {
                continue;
            }
            let step = f.and_then(|f| f.step.as_deref());
            let base = match (a.role.as_str(), step) {
                _ if calls || again => at.0.clone(),
                ("designer", Some(step)) => format!("Drawing {step}"),
                ("designer", None) => "Planning its page".into(),
                ("reviewer", _) => "Comparing the build".into(),
                _ => "Building".into(),
            };
            let long = match secs {
                0..60 => format!("{secs}s"),
                _ => format!("{}m {}s", secs / 60, secs % 60),
            };
            let (was, line) = (a.line.clone(), format!("{base} · {long}"));
            if line == was {
                continue;
            }
            let wrote = board::update_on(&dir, on, |b| {
                let a = b.agent_mut(&id).filter(|a| a.line == was).ok_or("")?;
                a.line = line.clone();
                Ok(())
            });
            if wrote.is_ok() {
                at.1 = line;
            }
        }
    }
}

/// A call as the board says it: what the agent said it does, else its kind and file.
fn words(call: &Value) -> Option<String> {
    let s = |k: &str| call[k].as_str().unwrap_or("").trim();
    // The board's own commands set their agent's line themselves.
    let own = |t: &str| {
        let first = t.split_whitespace().next().unwrap_or("");
        first.rsplit('/').next() == Some("brigadier") || t.contains("brigadier mockup")
    };
    if own(s("input")) || own(s("command")) {
        return None;
    }
    // A plain file name, never a frame folder, a glob or a piped command.
    let file = || {
        let name = s("input").split_whitespace().next().unwrap_or("");
        let name = name
            .trim_end_matches(['/', '\\'])
            .rsplit(['/', '\\'])
            .next();
        let frame = |n: &str| {
            n.strip_prefix('f')
                .is_some_and(|d| d.parse::<u32>().is_ok())
        };
        match name.filter(|n| !n.is_empty() && !frame(n) && !n.contains(['*', '?', '$', '{'])) {
            Some(n) => n.to_string(),
            None => "its files".into(),
        }
    };
    let line = match s("step") {
        "run" | "agent" if !s("description").is_empty() => s("description").to_string(),
        "run" if s("command").contains("<<") => "Writing the code".into(),
        "run" => "Running a command".into(),
        "agent" => "Running a helper".into(),
        "read" if s("input").ends_with(".png") => "Looking at a picture".into(),
        "read" => format!("Reading {}", file()),
        "edit" => format!("Editing {}", file()),
        "list" => format!("Looking through {}", file()),
        "search" => "Searching the code".into(),
        "web" => "Searching the web".into(),
        _ => "Working".into(),
    };
    Some(fit(&line))
}

/// The first sentence of what an agent just said.
fn sentence(said: &str) -> String {
    let line = said.trim().lines().next().unwrap_or("");
    let line = line.split(". ").next().unwrap_or("");
    fit(&line.trim_end_matches(['.', ':']).replace(['`', '*'], ""))
}

fn fit(line: &str) -> String {
    let mut line = line.trim().to_string();
    if let Some(c) = line.get(..1) {
        line.replace_range(..1, &c.to_uppercase());
    }
    if line.chars().count() > MAX {
        line = line.chars().take(MAX - 1).collect::<String>() + "…";
    }
    line
}
