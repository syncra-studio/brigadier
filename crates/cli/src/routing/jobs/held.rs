//! Who picks each job's models: Brigadier (`auto`) or the user (`yours`). Brigadier holds its first
//! model until another is clearly better or it can't be used any more, and says so once; an order of
//! the user's own only gets an offer. What's held, told, turned down and undone is `routing.json`'s
//! `held`, by job id, never a job the user saved.

use super::*;
use serde_json::Map;

/// How many points ahead another model has to be.
pub(super) const CLEAR: f64 = 20.0;

/// The table as it stands: each job's own `mode` and `own` order, and in `entries` what it tries now.
pub(in crate::routing) struct Settled {
    pub picks: &'static str,
    pub jobs: Vec<Value>,
    pub held: Map<String, Value>,
    pub news: Value,
    /// Each job's mode is saved, or can be: every agent was checked and its scores are fresh.
    pub sure: bool,
}

/// What benchmarks rank a job on, to fit "Best at ..."; None for work without its own axis.
fn judged(id: &str) -> Option<&'static str> {
    match id {
        CODE_ID => Some("coding"),
        DEBUG_ID => Some("hard problems"),
        ORCHESTRATE_ID => Some("long agent work"),
        REVIEW_ID => Some("coding"),
        IMAGES_ID => Some("pictures"),
        _ => None,
    }
}

/// Whether Brigadier picks this job's models.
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

/// Whether the job can use an entry; None while its agent lists nothing, not even a model the user
/// hid, so nobody can tell.
fn usable(rules: &[Value], groups: &[Value], id: &str, e: &Value) -> Option<bool> {
    let (agent, model) = (str_of(e, "agent"), str_of(e, "model"));
    let hides = |g: &Value| g["hidden"].as_array().is_some_and(|h| !h.is_empty());
    if (groups.iter()).any(|g| g["provider"] == agent && !lists(g) && !hides(g)) {
        return None;
    }
    let m = model_of(groups, agent, model).filter(|_| !barred(rules, agent, model));
    Some(m.is_some_and(|m| id != IMAGES_ID || rank::makes_images(m)))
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

fn rules_without(rules: &[Value], groups: &[Value], skip: &[Value]) -> Vec<Value> {
    let mut out = rules.to_vec();
    if !skip.is_empty() {
        out.extend(
            everything(groups)
                .filter(|e| skip.contains(&key(groups, e)))
                .map(|e| json!({"never": "model", "agent": e["agent"], "model": e["model"]})),
        );
    }
    out
}

/// The models the job can use, best first, without the turned-down ones in `skip`.
fn ranked(rules: &[Value], groups: &[Value], id: &str, skip: &[Value]) -> Vec<Value> {
    let rules = rules_without(rules, groups, skip);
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

/// Whether `from` loses by the within-agent cost rule to another allowed model of its own agent.
fn cost_beaten(rules: &[Value], groups: &[Value], id: &str, from: &Value) -> bool {
    !rank::cost_beaters(rules, groups, id, from).is_empty()
}

/// Every model clearly better than `than`, or beating it by the cost rule, which the user chose over.
fn ahead(rules: &[Value], groups: &[Value], id: &str, than: &Value) -> Vec<Value> {
    let mut out: Vec<Value> = everything(groups)
        .filter(|e| {
            usable(rules, groups, id, e) == Some(true)
                && rank::in_best_tier(rules, groups, id, e)
                && clear(rules, groups, id, than, e)
        })
        .map(|e| key(groups, &e))
        .collect();
    for e in rank::cost_beaters(rules, groups, id, than) {
        let k = key(groups, &e);
        if !out.contains(&k) {
            out.push(k);
        }
    }
    out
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

/// Works out the table from what's saved, writing nothing: read again before it's saved, it says the same.
pub(in crate::routing) fn settle(saved: &Value, groups: &[Value]) -> Settled {
    let rules = rules_of(saved);
    let mut jobs = all(saved, groups);
    let checked =
        groups.iter().any(lists) && !groups.iter().any(|g| !lists(g) && g["at"].is_null());
    let ready = |id: &str| checked && rank::scored(id);
    let sure = (jobs.iter()).all(|j| j["mode"].is_string() || ready(str_of(j, "id")));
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
    }
    let picks = match saved["picks"].as_str() {
        Some("brigadier") => "brigadier",
        Some(_) => "me",
        None if jobs.iter().any(|j| j["mode"] == "yours") => "me",
        None => "brigadier",
    };
    let (mut held, mut moved, mut offers) = (Map::new(), vec![], vec![]);
    for j in &mut jobs {
        let id = str_of(j, "id").to_string();
        j["on"] = judged(&id).into();
        let mut rec = saved["held"][&id].clone();
        if !rec.is_object() {
            rec = json!({});
        }
        if picks == "brigadier" || j["mode"] == "auto" {
            j["entries"] = pick(saved, &rules, groups, &id, &mut rec, ready(&id)).into();
            // The user switched back to it over a better pick, so nobody calls it the best.
            let best = ranked(&rules, groups, &id, &[]);
            j["kept"] = (best.first().is_some_and(|b| {
                !same(&j["entries"][0], b)
                    && (clear(&rules, groups, &id, &j["entries"][0], b)
                        || cost_beaten(&rules, groups, &id, &j["entries"][0]))
            }))
            .into();
            if rec["from"].is_object() && same(&rec["first"], &j["entries"][0]) {
                moved.push(
                    json!({"job": id, "from": rec["from"], "to": rec["first"], "on": judged(&id),
                        "back": rank::in_best_tier(&rules, groups, &id, &rec["from"])}),
                );
            }
        } else {
            // Nothing is held for the user's own order: Brigadier picking again starts afresh.
            if let Some(o) = rec.as_object_mut() {
                o.remove("first");
                o.remove("from");
            }
            let mut own = listed_in(j, "own");
            // An entry its enabled agent no longer lists isn't tried; it stays in `own`.
            own.retain(|e| {
                !(groups.iter()).any(|g| g["provider"] == e["agent"] && lists(g))
                    || model_of(groups, str_of(e, "agent"), str_of(e, "model")).is_some()
            });
            let skip = [listed_in(&rec, "back"), listed_in(&rec, "dismissed")].concat();
            let rules_ex = rules_without(&rules, groups, &skip);
            if let (Some(on), Some(first)) = (judged(&id), own.first())
                && let Some(best) = ranked(&rules, groups, &id, &skip).first()
                && !same(first, best)
                // Where the best isn't clearly better, the offer is its own agent's cheaper one that is.
                && let better = clear(&rules, groups, &id, first, best)
                && let Some(won) = match better {
                    true => Some(best.clone()),
                    false => (rank::cost_beaters(&rules_ex, groups, &id, first).into_iter()).next(),
                }
            {
                offers.push(json!({"job": id, "entry": won, "on": on, "cheaper": !better}));
            }
            j["entries"] = own.into();
        }
        if rec.as_object().is_some_and(|o| !o.is_empty()) {
            held.insert(id, rec);
        }
    }
    let news = json!({"moved": moved, "offers": offers});
    Settled {
        picks,
        jobs,
        held,
        news,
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
        let (agent, model) = (str_of(&rec[k], "agent"), str_of(&rec[k], "model"));
        if id == IMAGES_ID && model_of(groups, agent, model).is_some_and(|m| !rank::makes_images(m))
        {
            rec.as_object_mut().map(|o| o.remove(k));
        }
    }
    // Both now one model: there's no move left to tell.
    if rec["from"].is_object() && same(&rec["from"], &rec["first"]) {
        rec.as_object_mut().map(|o| o.remove("from"));
    }
    let skip = listed_in(rec, "back");
    let rules_ex = rules_without(rules, groups, &skip);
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
                let out_tier = can == Some(true) && !rank::in_best_tier(rules, groups, id, f);
                if can == Some(false)
                    || out_tier
                    || can.is_some()
                        && (clear(rules, groups, id, f, &best)
                            || cost_beaten(&rules_ex, groups, id, f))
                {
                    // Still unread, the move is told from the model the user last knew of.
                    let known = Some(&rec["from"]).filter(|w| {
                        w.is_object()
                            && usable(rules, groups, id, w) == Some(true)
                            && rank::in_best_tier(rules, groups, id, w)
                    });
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
    if rec["first"].is_object() {
        let can = usable(rules, groups, id, &rec["first"]);
        if can != Some(false)
            && (can.is_none() || rank::in_best_tier(rules, groups, id, &rec["first"]))
        {
            order.retain(|e| !same(e, &rec["first"]));
            order.insert(0, rec["first"].clone());
        }
    }
    order
}

/// A sent job's `mode` and `own`. An older app sends neither: its job turns the user's own only where
/// its entries aren't what the job tries now.
pub(super) fn sent(j: &Value, old: Option<&Value>) -> (Value, Value) {
    let null = Value::Null;
    let kept = |k: &str| old.map_or(&null, |o| &o[k]).clone();
    if !j["mode"].is_string() {
        return match old {
            Some(o) if same_order(&o["entries"], &j["entries"]) => (kept("mode"), kept("own")),
            _ => ("yours".into(), listed_in(j, "entries").into()),
        };
    }
    if j["mode"] == "auto" {
        let own = j.get("own").cloned().unwrap_or_else(|| kept("own"));
        return ("auto".into(), own);
    }
    // One that never had an order of the user's own starts on what it tries now.
    let own = [j["own"].clone(), kept("own"), kept("entries")];
    let own = own.into_iter().find(Value::is_array);
    ("yours".into(), own.unwrap_or_else(|| json!([])))
}

/// Whether an older app, which sends no modes, sent a job in another order than it tries now.
pub(in crate::routing) fn reordered(sent: &[Value], list: &[Value], was: &[Value]) -> bool {
    sent.iter().zip(list).any(|(s, l)| {
        let old = by_id(was, str_of(l, "id"));
        !s["mode"].is_string() && old.is_none_or(|o| !same_order(&o["entries"], &s["entries"]))
    })
}

/// After the user saved the table: what was clearly better than a new first model of their own when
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
        if judged(id).is_some() && first.is_object() && !same(first, &old["own"][0]) {
            let over = ahead(&rules, groups, id, first);
            if !over.is_empty() {
                add(&mut out["held"][id], "dismissed", over);
            }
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
            let id = str_of(&from, "model");
            let gone = (saved["seen"][str_of(&from, "agent")]["names"][id].as_str()).unwrap_or(id);
            if usable(&rules, groups, job, &from) != Some(true) {
                return Err(format!(
                    "{gone} can't be used now, so {name} can't switch back to it."
                ));
            }
            if !rank::in_best_tier(&rules, groups, job, &from) {
                return Err(format!(
                    "Brigadier tries plan models first, then paid, free and local ones. To keep {gone}, choose {name}'s models yourself."
                ));
            }
            add(&mut rec, "back", vec![key(groups, &to)]);
            add(&mut rec, "back", ahead(&rules, groups, job, &from));
            rec["first"] = from;
            rec.as_object_mut().map(|o| o.remove("from"));
        }
        ("take", Some(entry)) => {
            was["own"] = j["own"].clone();
            let mut list = listed_in(j, "own");
            let at = list.iter().position(|e| same(e, &entry));
            let first = at.map_or(entry, |i| list.remove(i));
            list.insert(0, first);
            own = Some(Value::from(list));
        }
        ("take", None) => return Err(format!("{name} has no offer to take.")),
        ("dismiss", Some(entry)) => {
            add(&mut rec, "dismissed", vec![key(groups, &entry)]);
            if let Some(first) = j["entries"].as_array().and_then(|a| a.first())
                && !clear(&rules, groups, job, first, &entry)
            {
                let beaters = rank::cost_beaters(&rules, groups, job, first)
                    .into_iter()
                    .map(|e| key(groups, &e))
                    .collect();
                add(&mut rec, "dismissed", beaters);
            }
        }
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

/// Writes the settled jobs into `saved`, the user's own orders whole.
pub(in crate::routing) fn keep(saved: &mut Value, now: &Settled) {
    let mut jobs = now.jobs.clone();
    for j in jobs.iter_mut().filter(|j| j["mode"] == "yours") {
        j["entries"] = j["own"].clone();
    }
    for j in jobs.iter_mut().filter_map(Value::as_object_mut) {
        j.remove("on");
        j.remove("kept");
    }
    (saved["picks"], saved["jobs"]) = (now.picks.into(), jobs.into());
}
