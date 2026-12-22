//! Who picks each place in a job's order: Brigadier (`auto`) or the user. A job untouched is all
//! Brigadier's picks (`mode: "auto"`); a job of the user's (`mode: "yours"`) may mix models the
//! user chose with Brigadier's picks (`{"auto": true, "effort": ...}`), each filled with the best
//! allowed model not already in that order. Brigadier holds a Brigadier-picked first model until
//! another is clearly better or it can't be used any more, and says so once; a user-chosen first
//! model only gets an offer. What's held, told, turned down and undone is `routing.json`'s `held`.

use super::*;
use serde_json::Map;

pub(in crate::routing) use quick::keep;

/// How many points ahead another model has to be.
const CLEAR: f64 = 20.0;

/// The table as it stands: each job's `mode`, its `own` order, and in `entries` what it tries now.
pub(in crate::routing) struct Settled {
    pub picks: &'static str,
    pub jobs: Vec<Value>,
    pub held: Map<String, Value>,
    pub news: Value,
    /// Each job's mode is saved, or can be: every agent was checked and the scores are fresh.
    pub sure: bool,
}

/// Whether a place in a job's order is a Brigadier's pick.
pub(in crate::routing) fn is_auto(e: &Value) -> bool {
    e["auto"] == true
}

/// What people voted on to rank a job; None for work nobody votes on by itself.
fn judged(id: &str) -> Option<&'static str> {
    match id {
        CODE_ID => Some("code"),
        DEBUG_ID => Some("expert questions"),
        ORCHESTRATE_ID => Some("hard questions"),
        REVIEW_ID => Some("code and hard questions"),
        IMAGES_ID => Some("pictures"),
        _ => None,
    }
}

/// Whether the whole job is on Brigadier's picks (so in-flight retries keep its start snapshot).
pub(in crate::routing) fn acts_auto(t: &Value, job: &Value) -> bool {
    t["picks"] == "brigadier" || job["mode"] == "auto"
}

fn same(a: &Value, b: &Value) -> bool {
    a["agent"] == b["agent"] && a["model"] == b["model"]
}

/// Whether two orders name the same models at the same efforts.
pub(in crate::routing) fn same_order(a: &Value, b: &Value) -> bool {
    let list = |v: &Value| v.as_array().cloned().unwrap_or_default();
    let (a, b) = (list(a), list(b));
    a.len() == b.len() && (a.iter().zip(&b)).all(|(a, b)| same(a, b) && a["effort"] == b["effort"])
}

fn lists(g: &Value) -> bool {
    g["models"].as_array().is_some_and(|m| !m.is_empty())
}

fn with_used(rules: &[Value], used: &[(String, String)]) -> Vec<Value> {
    let mut out = rules.to_vec();
    out.extend(
        used.iter()
            .map(|(a, m)| json!({"never": "model", "agent": a, "model": m})),
    );
    out
}

fn fixed_models(list: &[Value]) -> Vec<(String, String)> {
    list.iter()
        .filter(|e| !is_auto(e))
        .map(|e| (str_of(e, "agent").into(), str_of(e, "model").into()))
        .collect()
}

fn clear_held(rec: &mut Value) {
    if let Some(o) = rec.as_object_mut() {
        o.remove("first");
        o.remove("from");
    }
}

/// Whether the job can use an entry; None while its agent lists nothing, not even a model the user
/// hid, so nobody can tell.
fn usable(rules: &[Value], groups: &[Value], id: &str, e: &Value) -> Option<bool> {
    let (agent, model) = (str_of(e, "agent"), str_of(e, "model"));
    let hides = |g: &Value| g["hidden"].as_array().is_some_and(|h| !h.is_empty());
    if (groups.iter()).any(|g| g["provider"] == agent && !lists(g) && !hides(g)) {
        return None;
    }
    let m = model_of(groups, agent, model).filter(|_| !barred(rules, agent, model));
    Some(m.is_some_and(|m| id != IMAGES_ID || m["draws"] == true))
}

/// A model as a turned-down one is kept: by name, as an agent may list a newer one under the same id.
fn key(groups: &[Value], e: &Value) -> Value {
    let id = str_of(e, "model");
    let name = model_of(groups, str_of(e, "agent"), id).and_then(|m| m["name"].as_str());
    json!({"agent": e["agent"], "name": name.unwrap_or(id)})
}

fn everything(groups: &[Value]) -> impl Iterator<Item = Value> {
    groups.iter().flat_map(|g| {
        (g["models"].as_array().into_iter().flatten())
            .map(|m| json!({"agent": g["provider"], "model": m["id"], "effort": null}))
    })
}

fn listed_in(rec: &Value, k: &str) -> Vec<Value> {
    rec[k].as_array().cloned().unwrap_or_default()
}

/// The models the job can use, best first, without the turned-down ones in `skip`.
fn ranked(rules: &[Value], groups: &[Value], id: &str, skip: &[Value]) -> Vec<Value> {
    let mut rules = rules.to_vec();
    rules.extend(
        everything(groups)
            .filter(|e| skip.contains(&key(groups, e)))
            .map(|e| json!({"never": "model", "agent": e["agent"], "model": e["model"]})),
    );
    let mut list = match id {
        IMAGES_ID => rank::rank_drawing(&rules, groups, &Value::Null),
        _ => rank::rank_job(&rules, groups, id),
    };
    list.retain(|e| usable(&rules, groups, id, e) == Some(true));
    list
}

/// Whether `to` is clearly better than `from`: never without a score for both.
fn clear(rules: &[Value], groups: &[Value], id: &str, from: &Value, to: &Value) -> bool {
    let points = |e| rank::points(rules, groups, id, e);
    // A hair under: 1520.1 - 1500.1 isn't quite 20 in floats.
    matches!((points(from), points(to)), (Some(a), Some(b)) if b - a >= CLEAR - 1e-6)
}

/// Every model clearly better than `than` now, which the user chose over them.
fn ahead(rules: &[Value], groups: &[Value], id: &str, than: &Value) -> Vec<Value> {
    everything(groups)
        .filter(|e| usable(rules, groups, id, e) == Some(true) && clear(rules, groups, id, than, e))
        .map(|e| key(groups, &e))
        .collect()
}

fn add(rec: &mut Value, k: &str, more: Vec<Value>) {
    let mut list = listed_in(rec, k);
    for m in more {
        if !list.contains(&m) {
            list.push(m);
        }
    }
    if !list.is_empty() {
        rec[k] = list.into();
    }
}

/// Checks whether a Brigadier-picked first entry was kept over a better one, and records any move.
fn auto_news(
    rules: &[Value],
    groups: &[Value],
    id: &str,
    first: &Value,
    rec: &Value,
) -> (bool, Option<Value>) {
    let kept = ranked(rules, groups, id, &[])
        .first()
        .is_some_and(|b| clear(rules, groups, id, first, b));
    let moved = (rec["from"].is_object() && same(&rec["first"], first))
        .then(|| json!({"job": id, "from": rec["from"], "to": rec["first"], "on": judged(id)}));
    (kept, moved)
}

/// Resolves a user/mixed order: keeps user-chosen slots and fills each `auto: true` slot with
/// Brigadier's best allowed model not already in the order. When `rec` is `Some`, also tracks
/// `held`, `kept`, and `moved`/`offer` news for slot 0.
#[allow(clippy::too_many_arguments)]
fn resolve_own(
    saved: &Value,
    rules: &[Value],
    groups: &[Value],
    id: &str,
    own: &[Value],
    mut rec: Option<&mut Value>,
    ready: bool,
) -> (Vec<Value>, Vec<Value>, bool, Option<Value>, Option<Value>) {
    let mut used = fixed_models(own);
    let (mut entries, mut resolved, mut kept_flag, mut moved_item) = (vec![], vec![], false, None);
    let first_auto = own.first().is_some_and(is_auto);
    if !first_auto && let Some(rec) = rec.as_deref_mut() {
        clear_held(rec);
    }
    for (i, slot) in own.iter().enumerate() {
        if !is_auto(slot) {
            resolved.push(slot.clone());
            // An entry its enabled agent no longer lists isn't tried; it stays in `own`.
            if !(groups.iter()).any(|g| g["provider"] == slot["agent"] && lists(g))
                || model_of(groups, str_of(slot, "agent"), str_of(slot, "model")).is_some()
            {
                entries.push(slot.clone());
            }
            continue;
        }
        let rules_ex = with_used(rules, &used);
        let picked = match (i == 0).then(|| rec.as_deref_mut()).flatten() {
            Some(rec) => {
                if rec["first"].is_object()
                    && used.iter().any(|(a, m)| {
                        rec["first"]["agent"] == a.as_str() && rec["first"]["model"] == m.as_str()
                    })
                {
                    clear_held(rec);
                }
                let first = pick(saved, &rules_ex, groups, id, rec, ready).into_iter().next();
                if let Some(ref f) = first {
                    (kept_flag, moved_item) = auto_news(&rules_ex, groups, id, f, rec);
                }
                first
            }
            None => ranked(&rules_ex, groups, id, &[]).into_iter().next(),
        };
        if let Some(mut chosen) = picked {
            used.push((str_of(&chosen, "agent").into(), str_of(&chosen, "model").into()));
            (chosen["effort"], chosen["auto"]) = (slot["effort"].clone(), true.into());
            entries.push(chosen.clone());
            resolved.push(chosen);
        } else {
            resolved.push(json!({"auto": true, "effort": slot["effort"]}));
        }
    }
    let offer_item = (!first_auto)
        .then(|| rec.as_deref())
        .flatten()
        .and_then(|rec| {
            let skip = [listed_in(rec, "back"), listed_in(rec, "dismissed")].concat();
            let (on, first) = (judged(id)?, entries.first().filter(|e| !is_auto(e))?);
            let best = ranked(rules, groups, id, &skip).into_iter().next()?;
            clear(rules, groups, id, first, &best)
                .then(|| json!({"job": id, "entry": best, "on": on}))
        });
    (entries, resolved, kept_flag, moved_item, offer_item)
}

/// Works out the table from what's saved, writing nothing: read again before it's saved, it says the same.
pub(in crate::routing) fn settle(saved: &Value, groups: &[Value]) -> Settled {
    let rules = rules_of(saved);
    let mut jobs = all(saved, groups);
    let ready = groups.iter().any(lists)
        && !groups.iter().any(|g| !lists(g) && g["at"].is_null())
        && rank::scored();
    let sure = ready || jobs.iter().all(|j| j["mode"].is_string());
    let was_all_auto = saved["picks"] == "brigadier";
    for j in &mut jobs {
        // From before modes: Brigadier's where the order is its own pick, else the user's.
        if !j["mode"].is_string() {
            let is = |id| same_order(&j["entries"], &ranked(&rules, groups, id, &[]).into());
            // A table from before Plan & orchestrate was given it on Write code's order.
            let id = str_of(j, "id");
            let auto = is(id) || id == ORCHESTRATE_ID && is(CODE_ID);
            j["mode"] = if auto { "auto" } else { "yours" }.into();
        }
        if j["mode"] == "yours" && !j["own"].is_array() {
            j["own"] = j["entries"].clone();
        } else if j.get("own").is_none() {
            j["own"] = Value::Null;
        }
        // Old two-mode "Brigadier picks": every job becomes Brigadier's picks, keeping any order in `own`.
        if was_all_auto {
            j["mode"] = "auto".into();
        }
    }
    let (mut held, mut moved, mut offers) = (Map::new(), vec![], vec![]);
    for j in &mut jobs {
        let id = str_of(j, "id").to_string();
        j["on"] = judged(&id).into();
        let mut rec = saved["held"][&id].clone();
        if !rec.is_object() {
            rec = json!({});
        }
        if j["mode"] == "auto" {
            let mut order = pick(saved, &rules, groups, &id, &mut rec, ready);
            order.iter_mut().for_each(|e| e["auto"] = true.into());
            let (kept_flag, moved_item) = order
                .first()
                .map_or((false, None), |f| auto_news(&rules, groups, &id, f, &rec));
            (j["entries"], j["kept"]) = (order.into(), kept_flag.into());
            moved.extend(moved_item);
            if let Some(own) = j["own"].as_array() {
                j["own"] = resolve_own(saved, &rules, groups, &id, own, None, ready)
                    .1
                    .into();
            }
        } else {
            let own = listed_in(j, "own");
            let (entries, resolved, kept_flag, moved_item, offer_item) =
                resolve_own(saved, &rules, groups, &id, &own, Some(&mut rec), ready);
            (j["entries"], j["own"]) = (entries.into(), resolved.into());
            if kept_flag {
                j["kept"] = true.into();
            }
            moved.extend(moved_item);
            offers.extend(offer_item);
        }
        if rec.as_object().is_some_and(|o| !o.is_empty()) {
            held.insert(id, rec);
        }
    }
    Settled {
        picks: "me",
        jobs,
        held,
        news: json!({"moved": moved, "offers": offers}),
        sure,
    }
}

/// Brigadier's order for a job: the first it holds, then the others ranked. Another takes its place
/// only when clearly better, or at once when the held one can't be used. A first pick isn't told, nor
/// held until it's made on fresh scores with every agent checked (`ready`).
fn pick(
    saved: &Value,
    rules: &[Value],
    groups: &[Value],
    id: &str,
    rec: &mut Value,
    ready: bool,
) -> Vec<Value> {
    for k in ["first", "from"] {
        let (agent, model) = (str_of(&rec[k], "agent"), str_of(&rec[k], "model"));
        if let Some(now) = renamed::renamed(saved, groups, agent, model) {
            rec[k] = json!({"agent": agent, "model": now, "effort": null});
        }
    }
    // Both now one model: there's no move left to tell.
    if rec["from"].is_object() && same(&rec["from"], &rec["first"]) {
        rec.as_object_mut().map(|o| o.remove("from"));
    }
    let skip = listed_in(rec, "back");
    let mut order = ranked(rules, groups, id, &[]);
    // One the user switched back from never comes first again, unless it's all that's left; it
    // stays a backup.
    let best = (!skip.is_empty())
        .then(|| ranked(rules, groups, id, &skip).first().cloned())
        .flatten()
        .or_else(|| order.first().cloned());
    let held = Some(rec["first"].clone()).filter(Value::is_object);
    if let Some(best) = best {
        match &held {
            None if ready => rec["first"] = best,
            None => {}
            Some(f) if same(f, &best) => {}
            Some(f) => {
                let can = usable(rules, groups, id, f);
                if can == Some(false) || can.is_some() && clear(rules, groups, id, f, &best) {
                    // Still unread, the move is told from the model the user last knew of.
                    let known = Some(&rec["from"])
                        .filter(|w| w.is_object() && usable(rules, groups, id, w) == Some(true));
                    let from = known.unwrap_or(f).clone();
                    if same(&from, &best) {
                        rec.as_object_mut().map(|o| o.remove("from"));
                    } else {
                        rec["from"] = from;
                    }
                    rec["first"] = best;
                }
            }
        }
    }
    // With nothing else to use, one that can't be used is still held for its return, but not tried.
    if rec["first"].is_object() && usable(rules, groups, id, &rec["first"]) != Some(false) {
        order.retain(|e| !same(e, &rec["first"]));
        order.insert(0, rec["first"].clone());
    }
    order
}

/// After the user saved the table: what was clearly better than a new user-chosen first model when
/// they chose it isn't offered, and a job they changed can't be undone past that.
pub(in crate::routing) fn after_set(out: &mut Value, groups: &[Value], now: &Value) {
    let rules = rules_of(out);
    let new = settle(out, groups);
    let picks = json!({"picks": new.picks});
    for j in &new.jobs {
        let id = str_of(j, "id");
        let old =
            by_id(now["jobs"].as_array().map_or(&[], Vec::as_slice), id).unwrap_or(&Value::Null);
        let first = &j["own"][0];
        let was_first = old["mode"] == "yours" && !is_auto(&old["own"][0]);
        if j["mode"] == "yours"
            && judged(id).is_some()
            && first.is_object()
            && !is_auto(first)
            && !(was_first && same(first, &old["own"][0]))
        {
            add(&mut out["held"][id], "dismissed", ahead(&rules, groups, id, first));
        }
        let changed = ["name", "for", "instructions", "mode", "own"]
            .iter()
            .any(|k| j[k] != old[k])
            || acts_auto(&picks, j) != acts_auto(now, old);
        if changed && out["held"][id]["undo"].is_object() {
            out["held"][id]["undo"] = json!({"changed": true});
        }
    }
}

/// `routing news <job> back|ok|take|dismiss|undo` on what's saved, or why it can't be done.
pub(in crate::routing) fn answer(
    saved: &mut Value,
    groups: &[Value],
    job: &str,
    what: &str,
) -> Result<(), String> {
    let rules = rules_of(saved);
    let now = settle(saved, groups);
    let Some(j) = by_id(&now.jobs, job) else {
        return Err("That job isn't there any more.".into());
    };
    let name = str_of(j, "name");
    let mut rec = now.held.get(job).cloned().unwrap_or_else(|| json!({}));
    let undo = rec.as_object_mut().and_then(|o| o.remove("undo"));
    let mut was = json!({"held": rec});
    let mut own = None;
    let offer = (now.news["offers"].as_array().into_iter().flatten())
        .find(|o| o["job"] == job)
        .map(|o| o["entry"].clone());
    match (what, offer) {
        ("ok" | "back", _) if !rec["from"].is_object() => {
            if what == "ok" {
                return Ok(());
            }
            return Err(format!("{name} has nothing to switch back to."));
        }
        ("ok", _) => {
            rec.as_object_mut().map(|o| o.remove("from"));
        }
        ("back", _) => {
            let (from, to) = (rec["from"].clone(), rec["first"].clone());
            let check_rules = if j["mode"] == "yours" {
                with_used(&rules, &fixed_models(&listed_in(j, "own")))
            } else {
                rules.clone()
            };
            if usable(&check_rules, groups, job, &from) != Some(true) {
                let id = str_of(&from, "model");
                let gone =
                    (saved["seen"][str_of(&from, "agent")]["names"][id].as_str()).unwrap_or(id);
                return Err(format!(
                    "{gone} can't be used now, so {name} can't switch back to it."
                ));
            }
            add(&mut rec, "back", vec![key(groups, &to)]);
            add(&mut rec, "back", ahead(&check_rules, groups, job, &from));
            rec["first"] = from;
            rec.as_object_mut().map(|o| o.remove("from"));
        }
        ("take", Some(entry)) => {
            let mut list = quick::strip_auto(&listed_in(j, "own"));
            was["own"] = Value::from(list.clone());
            let at = list.iter().position(|e| !is_auto(e) && same(e, &entry));
            let first = at.map_or(entry, |i| list.remove(i));
            list.insert(0, first);
            own = Some(Value::from(list));
        }
        ("take", None) => return Err(format!("{name} has no offer to take.")),
        ("dismiss", Some(entry)) => add(&mut rec, "dismissed", vec![key(groups, &entry)]),
        ("dismiss", None) => return Ok(()),
        ("undo", _) => match undo {
            Some(u) if u["changed"] == true => {
                return Err(format!(
                    "You changed {name} since, so this can't be undone."
                ));
            }
            Some(u) => {
                rec = u["held"].clone();
                own = u.get("own").cloned();
            }
            None => return Err(format!("{name} has nothing to undo.")),
        },
        _ => return Err("Say back, ok, take, dismiss or undo.".into()),
    }
    if what != "undo" {
        rec["undo"] = was;
    }
    if let Some(own) = own {
        keep(saved, &now);
        let mut list = saved["jobs"].as_array_mut().into_iter().flatten();
        if let Some(j) = list.find(|j| j["id"] == job) {
            (j["entries"], j["own"]) = (own.clone(), own);
        }
    }
    saved["held"][job] = rec;
    Ok(())
}
