//! The user's changes of an add-on: its switch, place and agents, its parts alone, and taking it
//! out and putting it back.

use super::super::{LOCK, brought, forget, found, refuse, str};
use super::{Addon, Part, find, gather, has, items, part_key, word};
use brigadier_core::library;
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io;
use std::path::Path;

/// How long a removed one's own copy, keys and sign-in are kept for Undo.
pub(in super::super) const UNDO_MS: u64 = 60_000;

/// The library's files as saved, to be changed together.
struct Saved {
    items: Vec<Value>,
    words: BTreeMap<String, Value>,
    gone: Vec<String>,
}

impl Saved {
    fn open(data: &Path) -> io::Result<Saved> {
        Ok(Saved {
            items: library::saved_items(data)?,
            words: library::plugins(data)?,
            gone: library::saved_removed(data)?,
        })
    }

    fn save(&self, data: &Path) -> io::Result<()> {
        library::save_plugins(data, &self.words)?;
        library::save_removed(data, &self.gone)?;
        library::save(data, &self.items)
    }

    /// The word on a plugin of `a`, the add-on's own where it had none.
    fn word(&mut self, a: &Addon, p: &Value) -> &mut Value {
        let key = str(&p["key"]).trim_start_matches("plugin:");
        let new = || match p["word"].is_object() {
            true => p["word"].clone(),
            false => json!({"on": true, "scope": a.scope(), "agents": a.agents()}),
        };
        self.words.entry(key.into()).or_insert_with(new)
    }

    /// Those of `a`'s items `which` takes.
    fn items(
        &mut self,
        a: &Addon,
        which: impl Fn(&Value) -> bool,
    ) -> impl Iterator<Item = &mut Value> {
        let keys: Vec<Value> = (a.items.iter().filter(|i| which(i)))
            .map(|i| i["key"].clone())
            .collect();
        self.items
            .iter_mut()
            .filter(move |i| keys.contains(&i["key"]))
    }

    /// Says `field` for all of `a`.
    fn all(&mut self, a: &Addon, field: &str, to: &Value) {
        for p in &a.plugins {
            self.word(a, p)[field] = to.clone();
        }
        for i in self.items(a, |i| !a.ruled(i)) {
            i[field] = to.clone();
            found::chose(i, field);
        }
    }

    /// Turns one part of `a` off alone, or on with the add-on.
    fn hold(&mut self, a: &Addon, part: &str, off: bool) {
        for p in a.plugins.iter().filter(|p| has(p, part)) {
            let is = &mut self.word(a, p)["parts"][part];
            if *is != "removed" {
                *is = if off { "off".into() } else { Value::Null };
            }
        }
        for i in self.items(a, |i| i["key"] == part) {
            i["off"] = off.into();
            found::chose(i, "off");
        }
    }

    /// Takes one part of `a` out alone.
    fn take(&mut self, a: &Addon, part: &str) {
        for p in a.plugins.iter().filter(|p| has(p, part)) {
            self.word(a, p)["parts"][part] = "removed".into();
        }
        for i in self.items(a, |i| i["key"] == part) {
            i["gone"] = now_ms().into();
        }
        if a.items.iter().any(|i| i["key"] == part) && !self.gone.iter().any(|k| k == part) {
            self.gone.push(part.into());
        }
    }

    /// Puts one part of `a` back.
    fn back(&mut self, a: &Addon, part: &str) {
        for p in a.plugins.iter().filter(|p| has(p, part)) {
            self.word(a, p)["parts"][part] = Value::Null;
        }
        for i in self.items(a, |i| i["key"] == part) {
            (i["gone"], i["whole"]) = (Value::Null, Value::Null);
        }
        self.gone.retain(|k| k != part);
    }
}

/// `{all: true}` or `{projects: [<id>]}`.
pub(in super::super) fn scope_of(s: &Value) -> io::Result<Value> {
    match s {
        s if s["all"] == true => Ok(json!({"all": true})),
        s if s["projects"]
            .as_array()
            .is_some_and(|p| p.iter().all(Value::is_string)) =>
        {
            Ok(json!({"projects": s["projects"]}))
        }
        _ => Err(refuse(
            "A scope is {\"all\": true} or {\"projects\": [ids]}.",
        )),
    }
}

/// The agents that may use it, `null` for every one.
pub(in super::super) fn agents_of(v: &Value) -> io::Result<Value> {
    let named = |l: &Vec<Value>| !l.is_empty() && l.iter().all(Value::is_string);
    match v.is_null() || v.as_array().is_some_and(named) {
        true => Ok(v.clone()),
        false => Err(refuse("Agents are a list of their ids, or null for all.")),
    }
}

/// `{on?, scope?, agents?}` for the whole add-on, or `{part, on}` for one skill or server in it.
/// A part turned on in an add-on that's off comes on alone; with its last one off the add-on is
/// off, and turned on again it has them all.
pub(in super::super) fn set(data: &Path, key: &str, v: &Value) -> io::Result<()> {
    let a = find(data, key)?;
    let mut s = Saved::open(data)?;
    let on = a.on();
    let live: Vec<Part> = (a.parts().into_iter()).filter(|p| !p.removed).collect();
    // One that was off by its own switch alone is off as a part, so the add-on has one switch.
    if on {
        for p in a.plugins.iter().filter(|p| word(p)["on"] != true) {
            s.word(&a, p)["on"] = true.into();
            for skill in p["skills"].as_array().into_iter().flatten() {
                let is = &mut s.word(&a, p)["parts"][part_key(skill)];
                if is.is_null() {
                    *is = "off".into();
                }
            }
        }
        for i in s.items(&a, |i| !a.ruled(i) && i["on"] != true) {
            (i["on"], i["off"]) = (true.into(), true.into());
            found::chose(i, "on");
            found::chose(i, "off");
        }
    }
    if let Some(part) = v["part"].as_str() {
        let turn = v["on"].as_bool().ok_or_else(|| refuse("Say on or off."))?;
        if !live.iter().any(|p| p.key == part) {
            return Err(refuse("That part is no longer in the add-on."));
        }
        let others = || live.iter().filter(|p| p.key != part);
        if turn && !on {
            others().for_each(|p| s.hold(&a, &p.key, true));
            s.all(&a, "on", &true.into());
        }
        s.hold(&a, part, !turn);
        if !turn && !others().any(|p| p.on) {
            s.all(&a, "on", &false.into());
        }
    } else {
        if let Some(turn) = v["on"].as_bool() {
            s.all(&a, "on", &turn.into());
            if turn && live.iter().all(|p| p.held) {
                live.iter().for_each(|p| s.hold(&a, &p.key, false));
            }
        }
        if !v["scope"].is_null() {
            s.all(&a, "scope", &scope_of(&v["scope"])?);
        }
        if let Some(agents) = v.get("agents") {
            s.all(&a, "agents", &agents_of(agents)?);
        }
    }
    s.save(data)?;
    s.forget(data, &a);
    Ok(())
}

impl Saved {
    /// After a change, so a failure can't lose a kept word for a place that's gone.
    fn forget(&self, data: &Path, a: &Addon) {
        let keys: Vec<&str> = a.items.iter().map(|i| str(&i["key"])).collect();
        let _ = found::forget(data, &keys);
    }
}

/// Takes these parts out, the whole add-on with the last of them or with none named. Brigadier's
/// own copies, keys and sign-ins go a little later (`purge`), the user's folders never do.
pub(in super::super) fn remove(data: &Path, key: &str, parts: &[String]) -> io::Result<()> {
    let a = find(data, key)?;
    let mut s = Saved::open(data)?;
    let left = (a.parts().iter()).any(|p| !p.removed && !parts.contains(&p.key));
    if left && !parts.is_empty() {
        parts.iter().for_each(|p| s.take(&a, p));
        return s.save(data);
    }
    for p in &a.plugins {
        let word = s.word(&a, p);
        (word["removed"], word["gone"]) = (true.into(), now_ms().into());
    }
    let out = |i: &Value| !a.ruled(i) && i["removed"] != true;
    for i in s.items(&a, out) {
        (i["gone"], i["whole"]) = (now_ms().into(), true.into());
    }
    let keys = a
        .items
        .iter()
        .filter(|i| out(i))
        .map(|i| str(&i["key"]).to_string());
    s.gone.extend(keys);
    s.save(data)
}

/// Puts back one part, or the add-on as it was when removed.
pub(in super::super) fn restore(data: &Path, key: &str, part: &str) -> io::Result<()> {
    let a = find(data, key)?;
    let mut s = Saved::open(data)?;
    let all = a.parts();
    let whole = part.is_empty() || a.removed();
    let mut plugins = false;
    for p in a.plugins.iter().filter(|p| word(p)["removed"] == true) {
        plugins = true;
        let word = s.word(&a, p);
        (word["removed"], word["gone"]) = (Value::Null, Value::Null);
        // The one part alone is wanted of it.
        if !whole {
            let of = |x: &&Part| {
                x.key != part && (has(p, &x.key) || x.item.as_ref().is_some_and(|i| a.ruled(i)))
            };
            all.iter().filter(of).for_each(|x| s.take(&a, &x.key));
        }
    }
    if whole {
        // Those that went with the add-on; one removed alone before stays out, unless it's all there is.
        let went = |i: &&Value| i["whole"] == true && i["removed"] == true;
        let went: Vec<&str> = a
            .items
            .iter()
            .filter(went)
            .map(|i| str(&i["key"]))
            .collect();
        let none = went.is_empty() && !plugins;
        for p in all
            .iter()
            .filter(|p| none || went.contains(&p.key.as_str()))
        {
            s.back(&a, &p.key);
        }
    } else {
        s.back(&a, part);
    }
    s.save(data)
}

/// Ends what was removed more than a minute ago: signed out, and with its whole add-on gone,
/// Brigadier's own copy and keys deleted. One the agents have stays listed as removed.
pub(in super::super) fn purge(data: &Path) {
    let old = |m: &Value| m["gone"].as_u64().is_none_or(|at| at + UNDO_MS <= now_ms());
    let ends = |i: &&Value| i["removed"] == true && i["gone"].is_u64() && old(i);
    // Outside the library's lock: a server may not answer.
    for i in items(data).iter().filter(ends) {
        let key = str(&i["key"]);
        if i["url"].is_string() && crate::signin::signed_in(data, key) {
            crate::signin::run(data, &["signout", key]);
        }
    }
    let _one = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Ok(mut s) = Saved::open(data) else { return };
    let was = s.items.clone();
    for a in gather(&brought::page(data), &items(data)).values() {
        for i in s.items(a, |i| ends(&i)) {
            i["gone"] = Value::Null;
        }
        if !a.removed()
            || !a
                .items
                .iter()
                .chain(&a.plugins.iter().map(word).collect::<Vec<_>>())
                .all(old)
        {
            continue;
        }
        for i in a.items.iter().filter(|i| i["found"].is_null()) {
            let key = str(&i["key"]);
            // Left listed as removed, to be tried again.
            if forget(data, key, str(&i["name"])).is_ok() {
                s.items.retain(|x| x["key"] != key);
            }
        }
    }
    if s.items != was {
        let _ = library::save(data, &s.items);
    }
}
