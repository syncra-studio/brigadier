//! What each job would run now, for Settings › Routing: each model's quota or why it can't run, on
//! the account new work starts on, named. Only shown: nothing is reserved and no CLI is asked.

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

/// "Weekly 43%, resets 14:05", "Full until 15:10", "Hidden in Settings", and whether it can't run.
fn state(snap: &Snapshot, groups: &[Value], rules: &[Value], e: &Value) -> (Value, bool) {
    let (agent, id) = (str_of(e, "agent"), str_of(e, "model"));
    if let Some(why) = why_off(snap, groups, rules, agent, id) {
        return (capital(why).into(), true);
    }
    let Some(a) = adapters::get(agent) else {
        return ("Its agent is off or not set up".into(), true);
    };
    // From the base a start takes, so a line names the account new work starts on [D182].
    let base = accounts::start::base_in(&snap.accounts, &snap.usage, agent);
    match place_in(snap, a, id, &base) {
        Ok(account) => {
            // The shortest window with a fresh sample that meters it.
            let meters =
                |w: &usage::Window| (w.models.as_ref()).is_none_or(|m| m.iter().any(|x| x == id));
            let found = (usage::of_in(&snap.usage, agent, &account, snap.now).into_iter())
                .filter(|w| w.used.is_some() && meters(w))
                .min_by_key(|w| w.minutes.unwrap_or(u64::MAX));
            let text = found.map(|w| {
                let resets = w
                    .resets
                    .map_or(String::new(), |at| format!(", resets {}", clock(at)));
                format!("{} {}%{resets}", w.name, w.used.unwrap_or(0))
            });
            // On the account it would take, as Providers and Usage name the one in use [D182].
            let on = Some(super::receipt::label_in(
                &snap.data,
                &snap.accounts,
                &snap.usage,
                agent,
                &account,
            ))
            .filter(|l| !l.is_empty());
            let text = [text, on].into_iter().flatten().collect::<Vec<_>>();
            (json!((!text.is_empty()).then(|| text.join(" · "))), false)
        }
        Err(Some(at)) => (format!("Full until {}", clock(at)).into(), true),
        Err(None) => ("Full".into(), true),
    }
}

/// Each job by its name: `runs`, the line its row shows, and `entries`, by "agent/model".
pub(super) fn now(data: &Path, groups: &[Value], t: &Value) -> Value {
    let snap = Snapshot::load(data);
    let rules = t["rules"].as_array().cloned().unwrap_or_default();
    let mut out = serde_json::Map::new();
    for j in t["jobs"].as_array().into_iter().flatten() {
        let (mut entries, mut first, mut runs) = (serde_json::Map::new(), None, None);
        for e in j["entries"].as_array().into_iter().flatten() {
            let (agent, id) = (str_of(e, "agent"), str_of(e, "model"));
            let m = model_of(groups, agent, id);
            let name = m.and_then(|m| m["name"].as_str()).unwrap_or(id);
            // Images passes by a model that no longer makes images, as `--images` does [D298].
            let (text, off) =
                match j["name"] == jobs::IMAGES && m.is_some_and(|m| m["draws"] != true) {
                    true => ("Doesn't make images".into(), true),
                    false => state(&snap, groups, &rules, e),
                };
            if !off && runs.is_none() {
                let effort = m.and_then(|m| effort_of(&rules, agent, m, e["effort"].as_str()).ok());
                let effort = (effort.and_then(|x| x.0))
                    .or(m.and_then(|m| m["default_effort"].as_str().map(String::from)))
                    .map_or(String::new(), |x| format!(" · {}", level(&x)));
                runs = Some(format!("{name}{effort}"));
            }
            if off && runs.is_none() && first.is_none() {
                first = Some(match text.as_str().and_then(|t| t.strip_prefix("Full")) {
                    Some(until) => format!("{name} is full{until}"),
                    None => format!("{name} can't run"),
                });
            }
            entries.insert(format!("{agent}/{id}"), json!({"text": text, "off": off}));
        }
        let review = j["name"] == jobs::REVIEW;
        let runs = match (runs, first) {
            (Some(_), _) if review => {
                "Runs the first not on the author's agent or of its company".into()
            }
            (Some(r), None) => format!("Runs {r}"),
            (Some(r), Some(passed)) => format!("{passed}, runs {r}"),
            (None, _) if entries.is_empty() => "No model yet".into(),
            (None, _) => "Nothing here can run now".to_string(),
        };
        out.insert(
            str_of(j, "name").into(),
            json!({"runs": runs, "entries": entries}),
        );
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
