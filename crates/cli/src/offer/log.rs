//! A card as its chat's log has it: read, changed in place by one more note, and told to the agent.
//! A note is `{offer, made}`: `offer` is what the app shows (`app/shared/offer.ts`); `made` is what
//! Undo and a restart need, which never holds a secret either.

use brigadier_core::{self as core, offer};
use serde_json::{Value, json};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

/// One change to a card at a time, so a second accept finds the first.
static ONE: Mutex<()> = Mutex::new(());

#[derive(Clone)]
pub(super) struct Card {
    pub data: PathBuf,
    pub chat: String,
    pub id: String,
}

impl Card {
    pub fn new(data: &Path, chat: &str, id: &str) -> Self {
        Self {
            data: data.into(),
            chat: chat.into(),
            id: id.into(),
        }
    }

    pub fn dir(&self) -> PathBuf {
        core::session_dir(&self.data, &self.chat)
    }

    /// Its newest note, null with none: never made, or rewound away.
    pub fn now(&self) -> io::Result<Value> {
        let fold = core::fold(&self.dir(), true)?.fold;
        Ok(fold.offers.get(&self.id).cloned().unwrap_or_default())
    }

    /// Logs what `f` makes of it; none when `f` says there's nothing to change.
    pub fn change(&self, f: impl FnOnce(&mut Value) -> bool) -> io::Result<Option<Value>> {
        let _one = ONE.lock().unwrap_or_else(PoisonError::into_inner);
        let spec = core::load(&self.data, &self.chat)?;
        if let Some(why) = core::session::retired(&spec.dir) {
            return Err(io::Error::other(why));
        }
        let mut note = self.now()?;
        if !f(&mut note) {
            return Ok(None);
        }
        note["event"] = "offer".into();
        crate::owner::ensure(&self.data, &spec)?;
        let reply =
            crate::owner::call(&self.data, &self.chat, json!({"op": "note", "data": note}))?;
        match reply["ok"] == true {
            true => Ok(Some(note)),
            false => Err(io::Error::other(
                reply["error"].as_str().unwrap_or("Couldn't save the card."),
            )),
        }
    }

    /// The same, only while try `n` of it still runs; whether it did.
    pub fn while_on(&self, n: u64, f: impl FnOnce(&mut Value)) -> io::Result<bool> {
        let done = self.change(|note| {
            let on = running(note, n);
            if on {
                f(note);
            }
            on
        });
        Ok(done?.is_some())
    }

    /// Tells the agent that asked how it went, once, as its state now has it. A worker hears it
    /// only while it still works; after that, its lead does.
    pub fn tell(&self, note: &Value) {
        let Some((key, text)) = outcome(note) else {
            return;
        };
        let by = note["made"]["by"].as_str().unwrap_or(&self.chat);
        let works = |id: &str| {
            core::fold(&core::session_dir(&self.data, id), true)
                .is_ok_and(|f| f.fold.turn.is_some())
        };
        let cid = format!("{}.{key}", self.id);
        // With the command of an extension it turned on.
        let news = |id: &str| text.clone() + &crate::routing::jobs_updated(&self.data, id, &cid);
        if by == self.chat || !works(by) {
            return crate::control::tell(&self.data, &self.chat, &cid, &news(&self.chat), true);
        }
        let (data, chat, id, words) = (
            self.data.clone(),
            self.chat.clone(),
            cid.clone(),
            text.clone(),
        );
        crate::control::tell_or(&self.data, by, &cid, &news(by), false, move || {
            let words = words + &crate::routing::jobs_updated(&data, &chat, &id);
            crate::control::tell(&data, &chat, &id, &words, true);
        });
    }

    /// Whether the agent has heard how it went.
    pub fn told(&self, note: &Value) -> bool {
        let Some((key, _)) = outcome(note) else {
            return true;
        };
        let cid = format!("{}.{key}", self.id);
        let by = note["made"]["by"].as_str().unwrap_or(&self.chat);
        [by, &self.chat].iter().any(|id| {
            core::fold(&core::session_dir(&self.data, id), true)
                .is_ok_and(|f| f.fold.cids.contains_key(&cid))
        })
    }
}

pub(super) fn running(note: &Value, n: u64) -> bool {
    note["offer"]["state"] == "running" && note["made"]["tries"] == n
}

/// What the agent hears of a card that's over, and the key it's told once by.
fn outcome(note: &Value) -> Option<(String, String)> {
    let o = &note["offer"];
    let title = o["title"].as_str().unwrap_or("");
    let id = o["feature"].as_str().unwrap_or("");
    Some(match o["state"].as_str()? {
        "done" => {
            let how = o["result"].as_str().unwrap_or("Done");
            let next = match o["need"] == "setup" {
                true => "It's ready: use it now where the task needs it.",
                false => "Brigadier did it: don't do it again.",
            };
            (
                "done".into(),
                format!("The user accepted your card \"{title}\" ({id}). {how}. {next}"),
            )
        }
        "declined" => (
            "declined".into(),
            format!(
                "The user said Not now to your card \"{title}\" ({id}). Go on without it, and don't offer it again unless they ask for it."
            ),
        ),
        "failed" => {
            let why = o["error"].as_str().unwrap_or("It didn't finish.");
            let n = &note["made"]["tries"];
            (
                format!("failed.{n}"),
                format!(
                    "Your card \"{title}\" ({id}) didn't work: {why} The card has Retry for the user. Go on without it for now; you'll hear if it works later."
                ),
            )
        }
        _ => return None,
    })
}

/// Changes the app-wide record, one at a time.
pub(super) fn record(data: &Path, f: impl FnOnce(&mut Value)) -> io::Result<()> {
    let _lock = core::projects::lock(data, "offers.lock")?;
    let mut v = offer::read(data);
    f(&mut v);
    core::write_atomic(&offer::file(data), v.to_string().as_bytes())
}
