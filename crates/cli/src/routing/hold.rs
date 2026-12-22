//! A worker held for the user's call, its job out of quota: Rust's question on its card, the
//! parent told once, and the answer that lets it go on [D2028, D342, D388 Q7].

mod go;

use super::place::{account_for, fell_back, place};
use super::receipt::label;
use super::*;
use go::go;
use std::collections::{BTreeSet, HashMap};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// "Claude · Sonnet 5.5 · High": an entry as its card names it.
fn words(e: &Value) -> String {
    let agent = adapters::get(str_of(e, "agent")).map_or(str_of(e, "agent"), |a| a.short_label());
    let model = e["name"].as_str().unwrap_or(str_of(e, "model"));
    let effort = e["effort"]
        .as_str()
        .map_or(String::new(), |x| format!(" · {}", level(x)));
    format!("{agent} · {model}{effort}")
}

/// The hold's "Use …" [D388 Q7, D392 P6]: the first model the rules allow with room, from the
/// other jobs in order, at `job`'s first effort, or the model's default where it lacks that one.
/// Only shown, nothing reserved; none for a worker with no job.
pub(super) fn other(
    data: &Path,
    groups: &[Value],
    t: &Value,
    job: Option<&str>,
    parent: &Spec,
    f: &Fold,
) -> Value {
    let all = t["jobs"].as_array().map_or(&[][..], Vec::as_slice);
    let Some(own) = job.and_then(|j| jobs::named(all, j)) else {
        return Value::Null;
    };
    let mine = own["entries"].as_array().cloned().unwrap_or_default();
    let want = mine.first().and_then(|e| e["effort"].as_str());
    let rules = t["rules"].as_array().cloned().unwrap_or_default();
    (all.iter().filter(|j| j["name"] != own["name"] && j["name"] != jobs::IMAGES))
        .flat_map(|j| j["entries"].as_array().cloned().unwrap_or_default())
        .filter(|e| !mine.contains(e))
        .find_map(|e| {
            let (a, id) = (str_of(&e, "agent"), str_of(&e, "model"));
            let m = allowed(data, groups, &rules, a, id).ok()?;
            let has = |w: &&str| (m["efforts"].as_array().into_iter().flatten()).any(|x| x == w);
            let (effort, _) = effort_of(&rules, a, m, want.filter(has)).ok()?;
            let base = account_for(data, parent, f, a);
            let (x, _) = place(data, adapters::get(a)?, id, &base, &parent.cwd, "", &[], true).ok()?;
            fell_back(data, parent, f, a, &x).ok()?;
            let effort = effort.or(m["default_effort"].as_str().map(String::from));
            // Passed by in its own job (an effort it lacks) is still in it, at another effort.
            let ours = mine.iter().any(|x| x["agent"] == a && x["model"] == id);
            Some(json!({"agent": a, "model": id, "effort": effort, "name": m.get("name").unwrap_or(&m["id"]), "ours": ours}))
        })
        .unwrap_or_default()
}

/// Asks the user on worker `wid`'s own card, with Rust's question, and tells its parent once
/// [D2028, D342]: "Use ‹the first model with room in another job›" and "Wait until ‹reset›", only
/// Wait with none [D388 Q7]. The parent keeps working; only the user settles it.
pub(crate) fn ask(data: &Path, wid: &str, hold: &Value) -> io::Result<()> {
    let dir = core::session_dir(data, wid);
    if core::fold(&dir, true)?.fold.hold.is_some() {
        return Ok(());
    }
    if let Some(at) = hold["resets"].as_u64().filter(|_| hold["wait"] == true) {
        let id = format!("hold-{}", &adapters::uuid()[..8]);
        let note = json!({"event": "hold", "phase": "waiting", "id": id, "why": hold["why"],
            "choice": format!("Wait until {}", clock(at)), "resets": at, "use": hold["use"], "job": hold["job"]});
        return owner::call(data, wid, json!({"op": "note", "data": note})).map(|_| ());
    }
    let (id, told) = draw(data, wid, hold)?;
    workers::told_held(data, wid, &id, &told)
}

/// Writes a hold's card, replacing any standing one in the same note (the fold keeps the last),
/// so no moment has none: its id, and the words its parent is told.
fn draw(data: &Path, wid: &str, hold: &Value) -> io::Result<(String, String)> {
    let id = format!("hold-{}", &adapters::uuid()[..8]);
    // A card drawn again keeps its first one's word on whether the reset was known.
    let known = hold["resets"].as_u64().filter(|_| hold["guessed"] != true);
    let until = hold["resets"].as_u64().unwrap_or(log::now_ms() + SKIP_MS);
    let when = clock(until);
    let to = &hold["use"];
    let why = str_of(hold, "why");
    let job = hold["job"].as_str();
    // Past a retry's ladder: retry on the job's first, or stop here [D2037, D350].
    if hold["retry"] == true {
        let from = job.map_or("The model it ran on".into(), |j| {
            format!("The first in {j}")
        });
        let options = json!([
            {"label": format!("Retry on {}", words(to)), "description": from},
            {"label": "Stop here", "description": "It doesn't run again"}]);
        let item = json!({"text": format!("{why}. How should it go on?"), "options": options,
            "recommended": null, "multiSelect": false});
        let request = json!({"id": id, "title": "Out of retries", "items": [item], "held": true});
        let note = json!({"event": "hold", "phase": "asked", "id": id, "why": why, "retry": true,
            "use": to, "job": job, "request": request});
        owner::call(data, wid, json!({"op": "note", "data": note}))?;
        return Ok((id, why.into()));
    }
    let mut options = vec![
        json!({"label": format!("Wait until {when}"), "description": "Then it starts as picked"}),
    ];
    if to.is_object() {
        options.push(json!({"label": format!("Use {}", words(to)),
        "description": match to["ours"] == true {
            true => "Has room".into(),
            false => format!("Has room; it's not in {}", job.unwrap_or("")),
        }}));
    }
    let out = hold["out"]
        .as_str()
        .filter(|o| !o.is_empty() && job.is_some());
    let out = out.map_or(String::new(), |o| format!(": {o}"));
    // No account gave a reset time: Wait's is Brigadier's own, not the provider's.
    let text = match known {
        Some(_) => format!("{why} until {when}{out}. How should it go on?"),
        None => format!(
            "{why}{out}. No reset time is known; Wait starts it at {when}. How should it go on?"
        ),
    };
    let item = json!({"text": text, "options": options, "recommended": null, "multiSelect": false});
    // `held`: its card offers only these answers, no words of the user's and no Skip.
    let request = json!({"id": id, "title": "Out of quota", "items": [item], "held": true});
    let note = json!({"event": "hold", "phase": "asked", "id": id, "why": why, "resets": until,
        "use": to, "job": job, "out": hold["out"], "replaces": hold["id"], "guessed": known.is_none(),
        // The id its parent was told under, kept through redraws, so that word still stands.
        "told": hold.get("told").filter(|t| t.is_string()).unwrap_or(&hold["id"]), "request": request});
    owner::call(data, wid, json!({"op": "note", "data": note}))?;
    let resets = match known {
        Some(_) => format!("resets {when}"),
        None => format!("no reset time is known (if the user picks Wait, it starts at {when})"),
    };
    Ok((id, format!("{why}, {resets}")))
}

/// Why a held worker takes no message but its own brief (its record's cid): while its card waits
/// unanswered, a retry's too, the card is its only way on [C22]; once Wait is chosen, until its
/// brief has gone at the reset [C32]. Words proposed.
pub(crate) fn refuses(data: &Path, spec: &Spec, cid: Option<&str>) -> Option<String> {
    let f = core::fold(&spec.dir, true).ok()?.fold;
    let hold = f.hold.as_ref()?;
    let l = crate::workers::link(data, &spec.id);
    let r = l.and_then(|l| crate::workers::record(data, &l.parent, &spec.id));
    if r.as_ref().is_some_and(|r| cid == Some(r.cid.as_str())) {
        return None;
    }
    if core::fold::held(&f) {
        let why = hold["why"].as_str().unwrap_or("It waits on its card");
        return Some(format!("{why}: answer its card first."));
    }
    let at = hold["resets"]
        .as_u64()
        .filter(|_| hold["phase"] == "waiting");
    (r.is_some_and(|r| r.state == "held")).then(|| match at {
        Some(at) => format!(
            "It starts at {}, as you chose; send it then.",
            crate::workers::row::clock(at)
        ),
        None => "It starts once its wait is over, as you chose; send it then.".into(),
    })
}

/// Whether worker `id` is held for the user's call and refuses its parent's message. One held at its
/// limit takes it queued, to go past the limit or after the card's answer, the only way elsewhere.
pub(crate) fn held(data: &Path, id: &str) -> bool {
    core::fold(&core::session_dir(data, id), true)
        .is_ok_and(|f| f.fold.hold.is_some() && f.fold.limit.is_none())
}

/// Whether worker `wid`'s brief hasn't gone yet: held before it started, or being made [C32].
pub(crate) fn unbriefed(data: &Path, wid: &str) -> bool {
    workers::link(data, wid)
        .and_then(|l| workers::record(data, &l.parent, wid))
        .is_some_and(|r| r.state == "held" || r.state == "starting")
}

/// The user's answer on a hold's card: "Use …" runs its model now, "Wait …" waits for
/// the reset, then goes on as picked (`resume`). Its note goes only once the answer is taken, so a
/// refused one, or a crash before it, leaves the card up to answer again.
pub(super) fn answer(data: &Path, wid: &str, request: &str, choice: &str) -> io::Result<Value> {
    let f = core::fold(&core::session_dir(data, wid), true)?.fold;
    let Some(hold) = f
        .hold
        .clone()
        .filter(|h| h["id"] == request && core::fold::held(&f))
    else {
        return Ok(not_waiting());
    };
    let offered = hold["request"]["items"][0]["options"].as_array();
    if !offered.is_some_and(|o| o.iter().any(|o| o["label"] == choice)) {
        return Ok(
            json!({"ok": false, "error": "invalid", "message": "A held worker takes only one of its card's answers."}),
        );
    }
    // A card from before jobs named its model `lower`; it still answers.
    let to = if hold["use"].is_object() {
        &hold["use"]
    } else {
        &hold["lower"]
    };
    if hold["retry"] == true {
        let note = json!({"event": "hold", "phase": "answered", "id": request, "choice": choice});
        return match choice.starts_with("Retry on ") {
            // shortcut: a retry's model that filled since runs anyway; a fresh retry card would need a new ladder rule (C22).
            true => go(data, wid, Some(to), None, Some(&note)),
            false => {
                let pid = workers::link(data, wid)
                    .map(|l| l.parent)
                    .unwrap_or_default();
                let reply =
                    crate::workers::run(data, &["workers", &pid, "stop", wid].map(String::from))?;
                taken(data, wid, reply, note)
            }
        };
    }
    let used = choice.starts_with("Use ") && to.is_object();
    let phase = if used { "answered" } else { "waiting" };
    let note = json!({"event": "hold", "phase": phase, "id": request, "choice": choice,
        "resets": hold["resets"], "use": to, "job": hold["job"], "told": hold["told"]});
    if used {
        return go(data, wid, Some(to), Some(&hold), Some(&note));
    }
    // Under the redraw's lock: a Use refused meanwhile has drawn another card, so this one's gone.
    let _family = crate::workers::family_lock(data, &crate::workers::place(data, wid).0)?;
    if !waits_on(data, wid, request)? {
        return Ok(not_waiting());
    }
    taken(data, wid, json!({"ok": true}), note)
}

/// Whether card `request` still stands unanswered on worker `wid`.
fn waits_on(data: &Path, wid: &str, request: &str) -> io::Result<bool> {
    let f = core::fold(&core::session_dir(data, wid), true)?.fold;
    Ok(core::fold::held(&f) && f.hold.as_ref().is_some_and(|h| h["id"] == request))
}

fn not_waiting() -> Value {
    json!({"ok": false, "error": "not_waiting", "message": "This isn't waiting on you."})
}

/// A hold's answer taken: its note settles the card.
fn taken(data: &Path, wid: &str, reply: Value, note: Value) -> io::Result<Value> {
    if reply["ok"] == true {
        settle(data, wid, note)?;
    }
    Ok(reply)
}

/// Writes a hold's last note, its host started first: one waiting since before a restart has none.
fn settle(data: &Path, wid: &str, note: Value) -> io::Result<()> {
    owner::ensure(data, &core::load(data, wid)?)?;
    owner::call(data, wid, json!({"op": "note", "data": note})).map(drop)
}

/// Whether Stop (not Pause) ends a start record now: one being made, or one held on its card, so
/// neither its reset nor a later answer starts it [D2028].
pub(crate) fn stops(r: &workers::Record, by: &str) -> bool {
    r.state == "starting" || (r.state == "held" && by == "user")
}

/// A stopped worker's hold card goes, by its id as its own answer's does, its wait with it. One
/// the user ended before it ever ran has no turn to report: this is its one result [D364].
pub(crate) fn stopped(data: &Path, wid: &str, by: &str) {
    let Ok(f) = core::fold(&core::session_dir(data, wid), true).map(|f| f.fold) else {
        return;
    };
    let Some(hold) = f.hold.filter(|_| by == "user") else {
        return;
    };
    let choice = if hold["retry"] == true {
        "Stop here"
    } else {
        "Stop"
    };
    let note = json!({"event": "hold", "phase": "answered", "id": hold["id"], "choice": choice});
    let _ = settle(data, wid, note);
    if f.cids.is_empty() {
        let _ = workers::unrun(data, wid);
    }
}

/// The daemon's: worker `wid`'s wait is over, so it goes on, off the loop and once at a time.
pub(crate) fn due(data: &Path, wid: &str) {
    static GOING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
    static BACKOFF: Mutex<Option<HashMap<String, (u32, Instant)>>> = Mutex::new(None);
    if BACKOFF
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|b| b.get(wid))
        .is_some_and(|(_, at)| Instant::now() < *at)
    {
        return;
    }
    if !GOING.lock().unwrap().insert(wid.into()) {
        return;
    }
    let (data, wid) = (data.to_path_buf(), wid.to_string());
    std::thread::spawn(move || {
        let ok = match resume(&data, &wid) {
            Ok(v) => v["ok"] == true,
            Err(e) => {
                eprintln!("brigadierd: hold {wid}: {e}");
                false
            }
        };
        let mut b = BACKOFF.lock().unwrap();
        if ok {
            b.as_mut().map(|m| m.remove(&wid));
        } else {
            let e = b
                .get_or_insert_with(HashMap::new)
                .entry(wid.clone())
                .or_insert((0, Instant::now()));
            e.0 = e.0.saturating_add(1);
            e.1 = Instant::now()
                + Duration::from_secs(match e.0 {
                    1 => 30,
                    2 => 60,
                    _ => 300,
                });
        }
        GOING.lock().unwrap().remove(&wid);
    });
}

/// A hold whose reset has passed goes on as picked.
pub(super) fn resume(data: &Path, wid: &str) -> io::Result<Value> {
    let dir = core::session_dir(data, wid);
    if core::session::retired(&dir).is_some()
        || workers::rewound::cut_off(data, wid)
        || workers::link(data, wid)
            .is_some_and(|l| core::session::retired(&core::session_dir(data, &l.parent)).is_some())
    {
        return Ok(json!({"ok": true}));
    }
    let f = core::fold(&dir, true)?.fold;
    let Some(hold) = f.hold.clone().filter(|h| h["phase"] == "waiting") else {
        return Ok(json!({"ok": false, "error": "not_waiting"}));
    };
    let note =
        json!({"event": "hold", "phase": "answered", "id": hold["id"], "choice": hold["choice"]});
    go(data, wid, None, None, Some(&note))
}

/// A worker's `ran` after a move within its job or the user's call on its hold [D2037, D2041].
pub(crate) fn set_ran(data: &Path, wid: &str, ran: Value) -> io::Result<()> {
    let mut l = workers::link(data, wid).ok_or_else(|| io::Error::other("not a worker"))?;
    l.ran = ran;
    workers::write_json(&core::session_dir(data, wid).join("worker.json"), &l)?;
    crate::relay::mockup::moved(data, wid, &l.ran);
    Ok(())
}

/// The model its CLI said a worker's pick runs, by its own id, kept on its `ran` once: a move
/// replaces `ran` [D383].
pub(crate) fn real(dir: &Path, ran: &mut Value) {
    let given = core::fold(dir, true).ok().and_then(|f| f.fold.given);
    if let Some(r) = given
        .as_ref()
        .and_then(|g| g["real"].as_str())
        .filter(|_| ran.is_object() && ran["real"].is_null())
    {
        ran["real"] = r.into();
    }
}
