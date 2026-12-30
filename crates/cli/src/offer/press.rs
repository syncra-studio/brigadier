//! The user's press on a card, and what a restart picks up.

use super::go::{self, At, Job};
use super::log::{self, Card};
use super::{add, fill, lacks, missing, setup, starts};
use brigadier_core as core;
use brigadier_core::offer::{self, Feature, find};
use brigadier_frames::log::now_ms;
use serde_json::{Map, Value, json};
use std::io;
use std::path::Path;

fn no(why: impl Into<String>) -> io::Error {
    io::Error::other(why.into())
}

/// `offer <session> <id> accept|decline|retry|cancel|undo [--fields <json>]`, the user's press,
/// or `offer <session> raise <feature> [target] [--accept]`.
pub fn app(data: &Path, args: &[String]) -> io::Result<Value> {
    let (chat, id, act) = (
        crate::arg(args, 1)?,
        crate::arg(args, 2)?,
        crate::arg(args, 3)?,
    );
    if id == "raise" {
        let target = args
            .get(4)
            .map(String::as_str)
            .filter(|s| !s.starts_with("--"))
            .unwrap_or("");
        let accept = args.iter().skip(4).any(|a| a == "--accept");
        return super::raise(data, chat, act, target, accept).map_err(no);
    }
    core::check_id(id)?;
    let card = Card::new(data, chat, id);
    let note = card.now()?;
    let f = (note["offer"]["feature"].as_str().and_then(find))
        .ok_or_else(|| no("That card is gone."))?;
    match act {
        "accept" => accept(
            &card,
            f,
            &note,
            crate::flag(args, "--fields").unwrap_or("{}"),
        )?,
        "retry" => begin(&card, f, "failed", Map::new(), kept(f, &note))?,
        "decline" => {
            let said = core::adapters::guard::asked::user_said(&card.dir()).len();
            let done = card.change(|n| {
                let on = matches!(
                    n["offer"]["state"].as_str(),
                    Some("open" | "running" | "failed")
                );
                if on {
                    go::reopen(n, None);
                    n["offer"]["state"] = "declined".into();
                    n["made"]["said"] = said.into();
                }
                on
            })?;
            if let Some(note) = done {
                stop(&card, f, &note);
                log::record(data, |v| {
                    v["no"][f.id] = (v["no"][f.id].as_u64().unwrap_or(0) + 1).into();
                    v["up"][id] = chat.into();
                })?;
                card.tell(&note);
            }
        }
        "cancel" => {
            let done = card.change(|n| {
                let on = n["offer"]["state"] == "running";
                if on {
                    go::reopen(n, None);
                }
                on
            })?;
            if done.is_some() {
                stop(&card, f, &note);
            }
        }
        "undo" => undo(&card, f)?,
        _ => return Err(no(crate::USAGE)),
    }
    Ok(json!({"ok": true}))
}

/// Ends what its steps have under way.
fn stop(card: &Card, f: &'static Feature, note: &Value) {
    let job = Job::of(card, f, note, Map::new());
    f.steps.iter().for_each(|s| setup::cancel(&job, s.0));
}

/// The details as the card has them; a secret is never among them.
pub(super) fn kept(f: &Feature, note: &Value) -> Map<String, Value> {
    let mut values = starts(f);
    for x in note["offer"]["fields"].as_array().into_iter().flatten() {
        if let Some(key) = x["key"].as_str() {
            values.insert(key.into(), x["value"].clone());
        }
    }
    values
}

fn accept(card: &Card, f: &'static Feature, note: &Value, fields: &str) -> io::Result<()> {
    let given: Map<String, Value> = serde_json::from_str(fields)?;
    let values = fill(f, &given, kept(f, note)).map_err(no)?;
    if let Some(lack) = lacks(f, &values) {
        return Err(no(lack));
    }
    let shown = values
        .iter()
        .filter(|(k, _)| !f.fields.iter().any(|x| x.key == *k && x.kind == "secret"));
    let shown = shown.map(|(k, v)| (k.clone(), v.clone())).collect();
    begin(card, f, "open", shown, values)
}

/// Starts a card's next try, if it still stands `from`: a second press finds it running and does
/// nothing. `shown` are the details it keeps.
pub(super) fn begin(
    card: &Card,
    f: &'static Feature,
    from: &str,
    shown: Map<String, Value>,
    values: Map<String, Value>,
) -> io::Result<()> {
    let begun = card.change(|n| {
        if n["offer"]["state"] != from {
            return false;
        }
        go::reopen(n, None);
        n["offer"]["state"] = "running".into();
        for x in n["offer"]["fields"].as_array_mut().into_iter().flatten() {
            if let Some(v) = x["key"].as_str().and_then(|k| shown.get(k)) {
                x["value"] = v.clone();
            }
        }
        n["made"]["tries"] = (n["made"]["tries"].as_u64().unwrap_or(0) + 1).into();
        n["made"]["since"] = now_ms().into();
        true
    })?;
    let Some(note) = begun else { return Ok(()) };
    if let Err(e) = log::record(&card.data, |v| {
        v["up"][&card.id] = card.chat.as_str().into()
    }) {
        eprintln!("brigadierd: card {} isn't kept for a restart: {e}", card.id);
    }
    let n = note["made"]["tries"].as_u64().unwrap_or(0);
    go::start(Job::of(card, f, &note, values), n);
    Ok(())
}

fn undo(card: &Card, f: &'static Feature) -> io::Result<()> {
    // Taken off first, so a second press finds nothing to take back; back again if it fails.
    let claimed = card.change(|n| {
        let on = n["offer"]["state"] == "done" && n["offer"]["undo"].is_string();
        if on {
            n["offer"]["undo"] = Value::Null;
        }
        on
    })?;
    let Some(note) = claimed else { return Ok(()) };
    let job = Job::of(card, f, &note, kept(f, &note));
    let did = &note["made"]["did"];
    let mut left = did.clone();
    let undone = match did.get("it") {
        Some(it) => add::undo(&job, it),
        None => (f.steps.iter().rev())
            .filter_map(|(id, _)| did.get(id).map(|d| (id, d)))
            .try_for_each(|(id, d)| {
                setup::undo(&job, id, d)?;
                left.as_object_mut().map(|l| l.remove(*id));
                Ok(())
            }),
    };
    if let Err(e) = undone {
        card.change(|n| {
            n["offer"]["undo"] = go::undo_word(f, &left).into();
            n["made"]["did"] = left;
            true
        })?;
        return Err(e);
    }
    if let Some(note) = card.change(|n| {
        n["offer"]["state"] = "undone".into();
        n["made"]["did"] = Value::Null;
        true
    })? {
        let title = note["offer"]["title"].as_str().unwrap_or("");
        let text = format!(
            "The user took back \"{title}\" ({}). Don't count on it.",
            f.id
        );
        crate::control::tell(
            &card.data,
            &card.chat,
            &format!("{}.undone", card.id),
            &text,
            false,
        );
    }
    Ok(())
}

/// As the daemon starts: each card it left is finished if its thing is there, failed with Retry if
/// not, and its agent told if it wasn't yet.
pub fn started(data: &Path) {
    let up = offer::read(data)["up"]
        .as_object()
        .cloned()
        .unwrap_or_default();
    if up.is_empty() {
        return;
    }
    let data = data.to_path_buf();
    std::thread::spawn(move || {
        for (id, chat) in up {
            let card = Card::new(&data, chat.as_str().unwrap_or(""), &id);
            match resumed(&card) {
                Ok(false) => {}
                Ok(true) => {
                    let _ = log::record(&data, |v| {
                        v["up"].as_object_mut().map(|o| o.remove(&id));
                    });
                }
                Err(e) => eprintln!("brigadierd: card {id}: {e}"),
            }
        }
    });
}

/// Whether nothing is left to do for it.
fn resumed(card: &Card) -> io::Result<bool> {
    // Its chat was deleted, or it's archived: nobody waits on it.
    if core::load(&card.data, &card.chat).is_err() || core::session::retired(&card.dir()).is_some()
    {
        return Ok(true);
    }
    let note = card.now()?;
    let Some(f) = note["offer"]["feature"].as_str().and_then(find) else {
        return Ok(true);
    };
    if note["offer"]["state"] != "running" {
        let told = card.told(&note);
        if !told {
            card.tell(&note);
        }
        return Ok(told);
    }
    let n = note["made"]["tries"].as_u64().unwrap_or(0);
    let job = Job::of(card, f, &note, kept(f, &note));
    if !f.setup {
        go::start(job, n);
        return Ok(false);
    }
    let end = match missing(&job).is_empty() {
        true => {
            card.while_on(n, |note| {
                for s in note["offer"]["steps"].as_array_mut().into_iter().flatten() {
                    *s = json!({"id": s["id"], "label": s["label"], "state": "done"});
                }
            })?;
            Ok((Value::Null, f.done.to_string()))
        }
        false if f.fields.iter().any(|x| x.kind == "secret") => Err(At::Wrong(format!(
            "{} Type the token once more.",
            go::RESTARTED
        ))),
        false => Err(At::Failed(go::RESTARTED.into())),
    };
    go::finish(&job, n, end)?;
    Ok(false)
}
