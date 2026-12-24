//! Providers' list: every agent with its accounts, each checked in its own home, side by side.

use super::{accounts_of, agents, check, link, load, sign_in_id, usable};
use crate::{setup, usage};
use brigadier_core::Spec;
use brigadier_core::account::external_home;
use brigadier_core::adapters::{self, Adapter};
use serde_json::{Value, json};
use std::{path::Path, thread};

/// Every agent with its settings and accounts, each checked in its own home, all side by side;
/// those `fresh` doesn't take, as last checked.
pub(super) fn list(data: &Path, fresh: impl Fn(&dyn Adapter) -> bool + Sync) -> Value {
    let v = load(data);
    let home = adapters::home_path("").display().to_string();
    let out: Vec<Value> = thread::scope(|s| {
        let jobs: Vec<_> = agents()
            .map(|a| {
                let (v, home, fresh) = (&v, &home, &fresh);
                s.spawn(move || {
                    let rows = a.accounts().map(|acc| {
                        let checks: Vec<_> = thread::scope(|s| {
                            let jobs: Vec<_> = accounts_of(v, a.name())
                                .into_iter()
                                .map(|(id, name)| {
                                    s.spawn(move || match (fresh(a), a.exe()) {
                                        (_, None) => (id, name, json!({"installed": false})),
                                        (true, _) => (id.clone(), name, check(a, data, &id, home)),
                                        (false, _) => (id.clone(), name, link::unavailable(data, a.name(), &id).unwrap_or_else(|| usage::last_check(data, a.name(), &id))),
                                    })
                                })
                                .collect();
                            jobs.into_iter().filter_map(|j| j.join().ok()).collect()
                        });
                        let mut rows: Vec<Value> = checks
                            .into_iter()
                            .map(|(id, name, mut c)| {
                                // Its usage as kept once every probe joined: one may have shared a sample.
                                if c["signed_in"] == true {
                                    c = usage::with_known(data, a.name(), &id, c);
                                }
                                let (key, windows) = (format!("{}/{id}", a.name()), usage::of(data, a.name(), &id));
                                // Its limit mark until a reading since, of a window every model runs under, says
                                // how full it is: then placement goes by the windows for any model too.
                                let marked = v["limited_at"][&key].as_u64().unwrap_or(0);
                                // One model's own mark is its window's to show.
                                let read = windows.iter().any(|w| w.models.is_none() && w.used.is_some() && w.at > marked);
                                json!({"id": id, "name": name, "check": c, "external": external_home(data, &id).is_some(), "usage": usage::limits(&windows),
                                    "limited_until": if read { &Value::Null } else { &v["limited"][&key] },
                                    "sign_in": (!id.is_empty()).then(|| setup::run_state(data, &sign_in_id(a.name(), &id), Some(a)))})
                            })
                            .collect();
                        // A limit mark holds for every entry on its quota, a linked profile's and a removed login's too [#1056].
                        let (u, ids) = (usage::load(data), rows.iter().map(|r| r["id"].as_str().unwrap_or("").to_string()).collect::<Vec<_>>());
                        let login_off = !v["logins_off"][a.name()].is_null();
                        let login_key = format!("{}/", a.name());
                        let login_marked = v["limited_at"][&login_key].as_u64().unwrap_or(0);
                        let login_until = login_off.then(|| v["limited"][&login_key].as_u64()).flatten();
                        let marks: Vec<Option<u64>> = ids
                            .iter()
                            .map(|x| {
                                let from_rows = (0..rows.len())
                                    .filter(|&j| usage::one_quota(&u, a.name(), x, &ids[j]))
                                    .filter_map(|j| rows[j]["limited_until"].as_u64());
                                let from_login = login_until
                                    .filter(|_| usage::one_quota(&u, a.name(), x, ""))
                                    .filter(|_| !usage::of(data, a.name(), x).iter().any(|w| w.models.is_none() && w.used.is_some() && w.at > login_marked));
                                from_rows.chain(from_login).max()
                            })
                            .collect();
                        for ((r, m), id) in rows.iter_mut().zip(marks).zip(&ids) {
                            if let Some(m) = m {
                                r["limited_until"] = m.into();
                            }
                            // Routing's own word on room, for the apps to go by; a login that can't run has none.
                            let (room, room_for) = crate::routing::rooms(data, v, &u, a.name(), id);
                            let runs = usable(&r["check"]);
                            r["room"] = (runs && room).into();
                            r["room_for"] = if runs { room_for } else { json!({}) };
                        }
                        // The account picked with Use, including a linked profile that's offline.
                        let mut picked = v["use"][a.name()].as_str().unwrap_or("").to_string();
                        // The computer's login signed in to an account also added here: one row, the
                        // added one's, in use when either is; not a linked profile, whose folder differs.
                        let who = |r: &Value| {
                            let c = &r["check"];
                            (r["external"] != true && c["signed_in"] == true && c["email"].is_string())
                                .then(|| (c["email"].as_str().unwrap_or("").to_lowercase(), c["org"].clone()))
                        };
                        let own = rows.first().filter(|r| r["id"] == "").and_then(who);
                        let mut login = String::new();
                        if let Some(at) = own.and_then(|own| {
                            (1..rows.len()).find(|&i| who(&rows[i]).as_ref() == Some(&own))
                        }) {
                            rows[at]["own_login"] = true.into();
                            if rows[at]["name"].as_str().unwrap_or("").is_empty()
                                && let Some(own_name) = rows[0]["name"].as_str().filter(|n| !n.is_empty())
                            {
                                rows[at]["name"] = own_name.into();
                            }
                            let max_limit = [rows[0]["limited_until"].as_u64(), rows[at]["limited_until"].as_u64()]
                                .into_iter()
                                .flatten()
                                .max();
                            if let Some(until) = max_limit {
                                rows[at]["limited_until"] = until.into();
                            }
                            let in_use = picked.is_empty() || rows.iter().all(|r| r["id"] != picked);
                            rows.remove(0);
                            login = rows[at - 1]["id"].as_str().unwrap_or("").to_string();
                            if in_use {
                                picked.clone_from(&login);
                            }
                        }
                        let in_use = rows.iter().any(|r| r["id"] == picked.as_str() && (usable(&r["check"]) || r["external"] == true));
                        // Where new work starts now, by the start's own rule from the same base: the
                        // pick, else the login, placed as routing places it [D182]. `now` for a model
                        // under no window of its own, the default; `now_for` each model one of its own
                        // sends elsewhere, as a chat on it starts there.
                        // A removed login is no base: the start's own stand-in, else none at all [#1056].
                        let removed = !v["logins_off"][a.name()].is_null();
                        let base = if in_use { picked.clone() } else { super::start::base_in(v, &u, a.name()) };
                        let none = removed && base.is_empty();
                        let on = |model: &str| {
                            let spec = Spec { backend: a.name().into(), model: (!model.is_empty()).then(|| model.into()), ..Default::default() };
                            let id = crate::routing::starts_on(data, a, model, &base, "", false, &|id| crate::models::fits(data, &spec, id));
                            // The login's, on the one row it shares with an added account.
                            if id.is_empty() { login.clone() } else { id }
                        };
                        let now = (!none).then(|| on(""));
                        let scoped: std::collections::BTreeSet<String> = (accounts_of(v, a.name()).into_iter())
                            .filter(|_| !none)
                            .flat_map(|(id, _)| usage::of(data, a.name(), &id))
                            .flat_map(|w| w.models.unwrap_or_default())
                            .collect();
                        let now_for: serde_json::Map<String, Value> = (scoped.into_iter())
                            .map(|m| (on(&m), m))
                            .filter(|(id, _)| now.as_ref() != Some(id))
                            .map(|(id, m)| (m, id.into()))
                            .collect();
                        // What the last settle said, for a screen that didn't close it (the phone).
                        let note = &v["notes"][a.name()];
                        let fresh = note["at"].as_u64().unwrap_or(0) + 10 * 60 * 1000 > brigadier_frames::log::now_ms();
                        json!({"vendor": acc.vendor, "home": acc.home, "list": rows, "note": if fresh { note["text"].clone() } else { Value::Null },
                            "use": if in_use { Some(picked.as_str()) } else { (!none).then_some("") }, "now": now, "now_for": now_for, "login_removed": removed})
                    });
                    let single_usage = rows.is_none().then(|| {
                        let known: Vec<_> = usage::of(data, a.name(), "")
                            .into_iter()
                            .filter(|w| w.used.is_some())
                            .collect();
                        usage::limits(&known)
                    });
                    let mut agent = json!({"name": a.name(), "label": a.label(), "installed": a.exe().is_some(), "accounts": rows, "usage": single_usage});
                    if a.accounts().is_none() {
                        let (room, room_for) = crate::routing::rooms(data, v, &usage::load(data), a.name(), "");
                        (agent["room"], agent["room_for"]) = (room.into(), room_for);
                    }
                    agent
                })
            })
            .collect();
        jobs.into_iter().filter_map(|j| j.join().ok()).collect()
    });
    json!({"ok": true, "agents": out, "switch_agents": v["agents"], "switch_accounts": v["move_accounts"]})
}
