//! What a session's agent says of its Overnight, with `brigadier overnight …`: the parts and what
//! it may do alone, which start the night; in it, what it chose for the user, and that it's done.
//! The agent that then uses the result says here what it saw (`handover`).

use super::{handover, no, sentence};
use crate::agent::form::{listed, taught};
use crate::agent::refuse;
use crate::workers;
use brigadier_core::overnight::{Decision, Left, Overnight, change, load};
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

pub(crate) const HELP: &str = include_str!("help.txt");

const FLAGS: [&str; 6] = ["--item", "--may", "--why", "--other", "--left", "--picture"];

pub(crate) fn run(data: &Path, me: &str, args: &[String]) -> Value {
    if args.iter().any(|a| a == "--help") {
        return json!({"ok": true, "text": HELP});
    }
    let act = args.get(1).map_or("", |a| a.as_str());
    let link = workers::link(data, me);
    if link.is_some() && act != "tried" {
        return refuse("Overnight is your lead's: report to it as you do.");
    }
    let guide = link.as_ref().map_or(HELP, |_| handover::TRIED);
    let mut call = Call {
        said: vec![],
        flags: vec![],
    };
    let mut rest = args.iter().skip(2).map(|a| a.trim());
    while let Some(a) = rest.next() {
        match a {
            "" | "--json" => {}
            a if FLAGS.contains(&a) => match rest.next() {
                Some(v) if !v.is_empty() => call.flags.push((a, v)),
                _ => return refuse(&taught(&format!("{a} needs a value."), guide, args)),
            },
            a if a.starts_with("--") => {
                let why = format!("`brigadier overnight` doesn't take `{a}`.");
                return refuse(&taught(&why, guide, args));
            }
            a => call.said.push(a),
        }
    }
    let dir = core::session_dir(data, me);
    let said = match link {
        Some(l) => handover::tried(data, me, &l, &call),
        None if matches!(act, "on" | "off" | "start") => {
            Err(no("Only the user turns Overnight on or off."))
        }
        None if !load(&dir).on() => Err(no("Overnight is off: only the user turns it on.")),
        None => match act {
            "ready" => ready(data, me, &call),
            "decided" => decided(&dir, &call),
            "done" => done(data, me, &dir, &call),
            _ => Err(no(&listed("Not an Overnight command.", HELP, "overnight"))),
        },
    };
    crate::queue::wake::now();
    match said {
        Ok(text) => json!({"ok": true, "text": text, "overnight": load(&dir).row()}),
        Err(e) => refuse(&e.to_string()),
    }
}

pub(super) struct Call<'a> {
    pub said: Vec<&'a str>,
    flags: Vec<(&'a str, &'a str)>,
}

impl Call<'_> {
    fn all(&self, name: &str) -> Vec<String> {
        (self.flags.iter())
            .filter(|(k, _)| *k == name)
            .map(|(_, v)| v.to_string())
            .collect()
    }
    pub fn one(&self, name: &str) -> Option<String> {
        self.all(name).pop()
    }
    fn need(&self, name: &str) -> io::Result<String> {
        self.one(name)
            .ok_or_else(|| no(&format!("{name} is needed.")))
    }
    fn words(&self, what: &str) -> io::Result<String> {
        match self.said[..] {
            [said] => Ok(said.into()),
            _ => Err(no(&format!("Say {what}, in one pair of quotes."))),
        }
    }
}

fn in_night(o: &Overnight) -> io::Result<()> {
    match o.night() {
        true => Ok(()),
        false => Err(no(
            "The night hasn't started: `brigadier overnight ready` starts it.",
        )),
    }
}

fn ready(data: &Path, me: &str, call: &Call) -> io::Result<String> {
    let items = call.all("--item");
    if items.is_empty() {
        return Err(no(
            "Give each part its own --item: what the user will be able to do or see.",
        ));
    }
    super::start(data, &core::load(data, me)?, items, call.all("--may"))?;
    Ok("The night has started. End your turn now, with one line to the user on what it covers: Brigadier's next message begins the work.".into())
}

fn decided(dir: &Path, call: &Call) -> io::Result<String> {
    let d = Decision {
        title: call.words("what you decided")?,
        why: call.need("--why")?,
        other: call.need("--other")?,
    };
    // Its log note names the turn it was made in and the log's frame then, so a rewind past that
    // turn drops it, and a fork takes it with that turn, whenever it's logged [§8].
    let folded = core::fold(dir, true)?;
    let (turn, seq) = (folded.fold.turn.as_ref().map(|t| t.id.clone()), folded.seq);
    change(dir, |o| {
        in_night(o)?;
        let id = format!(
            "decided:{}:{}",
            turn.as_deref().unwrap_or(""),
            o.decided.len()
        );
        let decided = json!({"title": d.title, "why": d.why, "other": d.other});
        (o.notes).push(json!({"id": id, "decided": decided, "turn": turn, "seq": seq}));
        o.decided.push(d);
        Ok("Logged for the morning.".into())
    })
}

/// Its agent is done: from here Brigadier checks and has it tried. Only its own workers still at
/// work hold it back, as what they bring would come after.
fn done(data: &Path, me: &str, dir: &Path, call: &Call) -> io::Result<String> {
    let said = call.words("how to open or run it")?;
    let at_work: Vec<String> = (super::at_work(data, me).iter())
        .filter(|r| r.asked["skill"]["tries"].is_null())
        .map(|r| format!("{} ({})", r.title, r.wid))
        .collect();
    if !at_work.is_empty() {
        return Err(no(&format!(
            "Still at work: {}. Wait for its result, or stop it with `brigadier stop <id>`.",
            at_work.join(", ")
        )));
    }
    change(dir, |o| {
        in_night(o)?;
        let all = o.items.len();
        for l in call.all("--left") {
            let (n, why) = l.split_once(':').unwrap_or(("", ""));
            let n = n.trim().parse::<usize>().ok();
            let Some(n) = n.filter(|n| (1..=all).contains(n) && !why.trim().is_empty()) else {
                return Err(no(&format!(
                    "--left takes \"<n>: <why it can't be done>\", n a part's number, 1 to {all}."
                )));
            };
            o.items[n - 1].left = Some(Left {
                why: sentence(why.trim()),
            });
        }
        o.hand_over();
        if let Some(over) = &mut o.over {
            over.said = sentence(&said);
        }
        Ok("Handed over. End your turn now: Brigadier runs the checks and has a fresh agent use each part.".into())
    })
}
