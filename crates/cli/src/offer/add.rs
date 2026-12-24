//! What a suggestion's card adds in one go, and how it's taken back. Each thing's id comes from its
//! card, so one begun before a restart is never added twice.

use super::go::Job;
use brigadier_core::{self as core, spaces};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

fn no(why: &str) -> io::Error {
    io::Error::other(why)
}

fn call(
    run: fn(&Path, &[String]) -> io::Result<Value>,
    data: &Path,
    args: &[&str],
) -> io::Result<Value> {
    let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
    run(data, &args)
}

pub(super) fn is_page(url: &str) -> bool {
    url.starts_with("https://") || url.starts_with("http://")
}

fn own(job: &Job) -> &str {
    job.card.id.trim_start_matches("offer-")
}

/// Whether the user has it already, not from this card, so there's nothing to add.
pub(super) fn there(job: &Job) -> bool {
    let (data, own) = (job.card.data.as_path(), own(job));
    match job.feature.id {
        "pin" => call(crate::pins::run, data, &["pins"]).is_ok_and(|v| {
            let mut pins = v["pins"].as_array().into_iter().flatten();
            pins.any(|p| p["url"] == job.target && p["id"] != format!("pin-{own}"))
        }),
        "folder" => spaces::read(data).is_ok_and(|s| {
            s.folders
                .iter()
                .any(|f| f.live == Some(spaces::Live::Pulls) && f.id != format!("fld-{own}"))
        }),
        _ => false,
    }
}

/// Adds it; what Undo needs, null for nothing, and how it went in words.
pub(super) fn run(job: &Job) -> io::Result<(Value, String)> {
    let (data, chat) = (job.card.data.as_path(), job.card.chat.as_str());
    if there(job) {
        return Ok((Value::Null, "It was there already".into()));
    }
    let own = own(job);
    let short = &own[..own.len().min(8)];
    match job.feature.id {
        "schedule" => crate::schedules::card::add(data, chat, &format!("sch-{short}"), &job.values),
        "pin" => {
            let (id, name) = (format!("pin-{own}"), job.value("name"));
            let pin = json!({"id": id, "kind": "web", "url": job.target, "label": name});
            call(crate::pins::run, data, &["pins", "add", &pin.to_string()])?;
            Ok((json!({"id": id, "name": name}), "In Favorites".into()))
        }
        "peek" => match crate::browser::peek(&job.target, chat) {
            true => Ok((Value::Null, "Opened".into())),
            false => Err(no("Brigadier's window isn't open.")),
        },
        "folder" => {
            let (id, name) = (format!("fld-{own}"), job.value("name"));
            let saved = spaces::read(data)?;
            if saved.folder(&id).is_none() {
                let spec = core::load(data, chat)?;
                let space = saved.of_chat(chat, spec.project.as_deref());
                let new =
                    json!({"id": id, "name": name, "space": space, "live": {"kind": "pulls"}});
                call(
                    crate::spaces::run,
                    data,
                    &["folder", "add", &new.to_string()],
                )?;
            }
            Ok((json!({"id": id, "name": name}), "In the sidebar".into()))
        }
        "note" => {
            let base = crate::attach::note::revision("");
            let args = [
                "note",
                chat,
                "write",
                own,
                job.value("title"),
                job.value("text"),
                "--base",
                &base,
                "--here",
            ];
            let r = call(crate::attach::note::run, data, &args)?;
            // There already: written just before a restart.
            if r["ok"] != true && r["conflict"] != true {
                return Err(no(r["error"]
                    .as_str()
                    .unwrap_or("The note couldn't be saved.")));
            }
            Ok((
                json!({"id": own, "revision": r["revision"]}),
                "In this project's notes".into(),
            ))
        }
        _ => Err(no("Brigadier doesn't know this card.")),
    }
}

/// Takes it back, unless it was changed since.
pub(super) fn undo(job: &Job, did: &Value) -> io::Result<()> {
    let (data, chat) = (job.card.data.as_path(), job.card.chat.as_str());
    let id = did["id"].as_str().unwrap_or("");
    let same = match job.feature.id {
        "schedule" => crate::schedules::card::undo(data, chat, did)?,
        "pin" => {
            let all = call(crate::pins::run, data, &["pins"])?;
            let mut pins = all["pins"].as_array().into_iter().flatten();
            let same = pins
                .find(|p| p["id"] == id)
                .is_none_or(|p| p["label"] == did["name"]);
            if same {
                call(crate::pins::run, data, &["pins", "remove", id])?;
            }
            same
        }
        "folder" => {
            let saved = spaces::read(data)?;
            let folder = saved.folder(id);
            let same = folder.is_none_or(|f| did["name"] == f.name.as_str());
            if same && folder.is_some() {
                call(crate::spaces::run, data, &["folder", "delete", id])?;
            }
            same
        }
        "note" => {
            // Only in this folder, as a phone's: one moved or deleted since isn't this card's.
            let note = |verb| {
                call(
                    crate::attach::note::run,
                    data,
                    &["note", chat, verb, id, "--here"],
                )
            };
            let same = note("read")?["revision"] == did["revision"];
            if same {
                super::setup::said(note("delete"))?;
            }
            same
        }
        _ => true,
    };
    match same {
        true => Ok(()),
        false => Err(no("It was changed since, so Brigadier left it as it is.")),
    }
}
