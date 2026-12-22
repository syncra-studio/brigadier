//! What each job would run now, for Settings › Routing: each model's quota (structured + text)
//! or why it can't run, on the account new work starts on. Read-only: nothing is reserved.

use super::place::{Snapshot, place_in};
use super::*;

/// Why an entry can't run, using an already-loaded `settings.json` snapshot.
fn why_off(
    snap: &Snapshot,
    groups: &[Value],
    rules: &[Value],
    agent: &str,
    id: &str,
) -> Option<&'static str> {
    if !groups.iter().any(|g| g["provider"] == agent) {
        return Some("its agent is off or not set up");
    }
    if settings::models_off_in(&snap.settings, agent)
        .iter()
        .any(|m| m == id)
    {
        return Some("hidden in Settings");
    }
    if model_of(groups, agent, id).is_none() {
        return Some("its agent doesn't list it now");
    }
    if barred(rules, agent, id) {
        return Some("barred by your rule");
    }
    None
}

/// Structured state for one entry: text summary, `off` flag, and raw quota fields for UsageBar UI.
fn state(snap: &Snapshot, groups: &[Value], rules: &[Value], e: &Value) -> (Value, bool) {
    let (agent, id) = (str_of(e, "agent"), str_of(e, "model"));
    if let Some(why) = why_off(snap, groups, rules, agent, id) {
        return (json!({"text": capital(why), "off": true}), true);
    }
    let Some(a) = adapters::get(agent) else {
        return (
            json!({"text": "Its agent is off or not set up", "off": true}),
            true,
        );
    };
    let base = accounts::start::base_in(&snap.accounts, &snap.usage, agent);
    match place_in(snap, a, id, &base) {
        Ok(account) => {
            let meters =
                |w: &usage::Window| (w.models.as_ref()).is_none_or(|m| m.iter().any(|x| x == id));
            let found = (usage::of_in(&snap.usage, agent, &account, snap.now).into_iter())
                .filter(|w| w.used.is_some() && meters(w))
                .min_by_key(|w| w.minutes.unwrap_or(u64::MAX));
            let text = found.as_ref().map(|w| {
                let resets = w
                    .resets
                    .map_or(String::new(), |at| format!(", resets {}", clock(at)));
                format!("{} {}%{resets}", w.name, w.used.unwrap_or(0))
            });
            let on = Some(super::receipt::label_in(
                &snap.data,
                &snap.accounts,
                &snap.usage,
                agent,
                &account,
            ))
            .filter(|l| !l.is_empty());
            let joined = [text, on.clone()].into_iter().flatten().collect::<Vec<_>>();
            let out = json!({
                "text": (!joined.is_empty()).then(|| joined.join(" · ")),
                "off": false,
                "used": found.as_ref().and_then(|w| w.used),
                "window": found.as_ref().map(|w| w.name.clone()),
                "resets": found.as_ref().and_then(|w| w.resets),
                "account": on,
            });
            (out, false)
        }
        Err(Some(at)) => (
            json!({"text": format!("Full until {}", clock(at)), "off": true, "full": true, "resets": at}),
            true,
        ),
        Err(None) => {
            let listed = accounts_of(&snap.accounts, agent);
            let auto = super::place::spreads(&snap.accounts, a);
            let signed_out = listed
                .iter()
                .filter(|(aid, _)| auto || aid == &base)
                .all(|(aid, _)| usage::usable_in(&snap.usage, agent, aid) == Some(false));
            match signed_out {
                true => (json!({"text": "Signed out", "off": true}), true),
                false => (json!({"text": "Full", "off": true, "full": true}), true),
            }
        }
    }
}

/// The model a job runs, as the page shows it.
fn runs_on(groups: &[Value], e: &Value) -> Value {
    let (agent, id) = (str_of(e, "agent"), str_of(e, "model"));
    let m = model_of(groups, agent, id);
    let efforts = m.is_some_and(|m| m["efforts"].as_array().is_some_and(|a| !a.is_empty()));
    json!({
        "agent": agent,
        "model": id,
        "name": m.and_then(|m| m["name"].as_str()).unwrap_or(id),
        "effort": e["effort"].as_str(),
        "auto": efforts && !e["effort"].is_string(),
    })
}

/// Each job by its name: `runs`, structured `active` / `skipped`, and per-entry quota and
/// score (`points`) by "agent/model". Review's `active` is who reviews Write code's model.
pub(super) fn now(data: &Path, groups: &[Value], t: &Value) -> Value {
    let snap = Snapshot::load(data);
    let rules = t["rules"].as_array().cloned().unwrap_or_default();
    let mut out = serde_json::Map::new();
    for j in t["jobs"].as_array().into_iter().flatten() {
        let (mut entries, mut first, mut runs) = (serde_json::Map::new(), None, None);
        let (mut active, mut skipped) = (Value::Null, Value::Null);
        let is_images = j["id"] == jobs::IMAGES_ID || j["name"] == jobs::IMAGES;
        let is_review = j["id"] == jobs::REVIEW_ID || j["name"] == jobs::REVIEW;
        let list = |k: &str| j[k].as_array().cloned().unwrap_or_default();
        let tried = list("entries");
        // The user's own order waits while Brigadier picks; its rows show their states too.
        for (i, e) in tried.iter().chain(&list("own")).enumerate() {
            let (agent, id) = (str_of(e, "agent"), str_of(e, "model"));
            let m = model_of(groups, agent, id);
            let name = m.and_then(|m| m["name"].as_str()).unwrap_or(id);
            let (mut entry_state, off) = match is_images && m.is_some_and(|m| m["draws"] != true) {
                true => (json!({"text": "Doesn't make images", "off": true}), true),
                false => state(&snap, groups, &rules, e),
            };
            entry_state["points"] = jobs::rank::points(&rules, groups, str_of(j, "id"), e).into();
            let key = format!("{agent}/{id}");
            if i >= tried.len() {
                entries.entry(key).or_insert(entry_state);
                continue;
            }
            if !off && runs.is_none() {
                let has_efforts =
                    m.is_some_and(|m| m["efforts"].as_array().is_some_and(|a| !a.is_empty()));
                let pinned = e["effort"].as_str();
                let effort_word = match (has_efforts, pinned) {
                    (false, _) => None,
                    (true, Some(p)) => Some(level(p)),
                    (true, None) => Some("Auto".into()),
                };
                let tail = effort_word
                    .as_deref()
                    .map_or(String::new(), |w| format!(" · {w}"));
                runs = Some(format!("{name}{tail}"));
                active = runs_on(groups, e);
            }
            if off && runs.is_none() && first.is_none() {
                let txt = entry_state["text"].as_str().unwrap_or("");
                first = Some(match txt.strip_prefix("Full") {
                    Some(until) => format!("{name} is full{until}"),
                    None => format!("{name} can't run"),
                });
                skipped = json!({"name": name, "reason": txt});
            }
            entries.insert(key, entry_state);
        }
        let runs = match (runs, first) {
            (Some(_), _) if is_review => {
                "Runs the first not on the author's agent or of its company".into()
            }
            (Some(r), None) => format!("Runs {r}"),
            (Some(r), Some(passed)) => format!("{passed}, runs {r}"),
            (None, _) if tried.is_empty() => "No model yet".into(),
            (None, _) => "Nothing here can run now".to_string(),
        };
        out.insert(
            str_of(j, "name").into(),
            json!({"runs": runs, "active": active, "skipped": skipped, "entries": entries}),
        );
    }
    let all = t["jobs"].as_array().map_or(&[][..], Vec::as_slice);
    if let (Some(review), Some(code)) = (
        jobs::by_id(all, jobs::REVIEW_ID),
        jobs::by_id(all, jobs::CODE_ID),
    ) {
        let author = out[str_of(code, "name")]["active"].clone();
        let list = review["entries"].as_array().cloned().unwrap_or_default();
        let (others, same, _) = super::pick::reviewers(groups, list, std::slice::from_ref(&author));
        let now = &mut out[str_of(review, "name")];
        let can = |e: &&Value| {
            let key = format!("{}/{}", str_of(e, "agent"), str_of(e, "model"));
            now["entries"][key]["off"] != true
        };
        let first = others.iter().chain(&same).find(can);
        let first = first.filter(|_| author.is_object());
        now["active"] = first.map_or(Value::Null, |e| runs_on(groups, e));
    }
    out.into()
}

/// The table with what each job runs now, as Settings › Routing shows it, for `brigadier models` [D23].
pub(crate) fn current_now(data: &Path) -> Value {
    let groups = super::groups(data, None);
    let mut t = super::table(data, &groups);
    t["now"] = now(data, &groups, &t);
    t
}
