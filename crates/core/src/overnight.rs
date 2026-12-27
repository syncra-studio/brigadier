//! Overnight: the user hands the job over and goes. One file in the session's folder keeps all of
//! it, written whole under its lock, so a crash, an update or a restart finds it as it was: what
//! the night covers, what was decided in it, how its hand-over stands, the level to give back, and
//! what its thread still has to be told.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs::OpenOptions;
use std::path::Path;
use std::{fs, io};

const FILE: &str = "overnight.json";
/// Turns in a row that brought nothing new, from which its agent is told so.
const STUCK: u64 = 3;

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Overnight {
    /// `night`, else on and its night not begun (`asking`); empty is off.
    pub state: String,
    /// The app's op id of the last act on it, which the row carries back to settle it [D30].
    pub op: Option<String>,
    /// When it was turned on, and when its night began (ms).
    pub on: u64,
    pub since: u64,
    /// Its agent was told to ask, in a turn that ran or by the user's own next message.
    pub told: bool,
    /// What the user said it may do alone on the way.
    pub may: Vec<String>,
    /// What the user will be able to do, fixed as the night begins.
    pub items: Vec<Item>,
    pub decided: Vec<Decision>,
    /// The level the night took over, till it is given back or the user picks one by hand.
    pub before: Option<Before>,
    /// Full access is still to begin: a night that started and was cut short there takes it next.
    pub full: bool,
    /// The commit its branch was at when the night began.
    pub head: Option<String>,
    /// Its agent said it's done, or got nowhere: from here it is only tried, fixed once, and ended.
    pub over: Option<Over>,
    /// The user ended it: its agent and workers still to be stopped.
    pub stop: bool,
    /// What its thread isn't told yet.
    pub notes: Vec<Value>,
    pub tries: Tries,
    /// The last night's end, and the one notice of its morning.
    pub morning: Option<Morning>,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Item {
    pub title: String,
    pub tried: Option<Tried>,
    pub left: Option<Left>,
}

/// What the agent that used a part saw: `how` is `works`, `broken` or `couldnt`, `round` is `Over`'s.
#[derive(Serialize, Deserialize, Clone)]
pub struct Tried {
    pub how: String,
    pub text: String,
    /// Its screenshot, an attachment of the session's.
    pub picture: Option<Value>,
    pub round: u32,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Left {
    pub why: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Decision {
    pub title: String,
    pub why: String,
    pub other: String,
}

#[derive(Serialize, Deserialize, Clone, PartialEq)]
pub struct Before {
    pub level: Option<String>,
}

/// The hand-over, each step of it kept, so a restart goes on from the last.
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Over {
    /// The session's agent's own words: how to open or run it.
    pub said: String,
    /// The closing words of the agent that used it, for the user.
    pub words: String,
    /// 0, and 1 once its one fix turn is over.
    pub round: u32,
    /// The checks that fail at its last commit, each with its output's end; none till they ran.
    pub failed: Option<Vec<(String, String)>>,
    /// What was broken went back to its agent, whose fix turn isn't over.
    pub fixing: bool,
}

/// How Brigadier's carrying on goes: messages sent, failures in a row, and turns in a row that
/// brought nothing new since `at` (ms), when `mark` was last something else.
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Tries {
    pub sent: u64,
    pub failed: u32,
    pub same: u64,
    pub mark: String,
    pub at: u64,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Morning {
    pub since: u64,
    pub at: u64,
    /// None: the user ended it, so nothing tells them.
    pub summary: Option<String>,
}

impl Overnight {
    pub fn on(&self) -> bool {
        !self.state.is_empty()
    }
    pub fn night(&self) -> bool {
        self.state == "night"
    }
    /// Its agent is done, or got nowhere: what there is, is tried; after its one fix, only what
    /// was broken.
    pub fn hand_over(&mut self) {
        match &mut self.over {
            None => self.over = Some(Over::default()),
            Some(o) if o.fixing => (o.fixing, o.round, o.failed) = (false, 1, None),
            Some(_) => {}
        }
    }
    /// Handed over, and not back with its agent for the fix.
    pub fn handed(&self) -> bool {
        self.over.as_ref().is_some_and(|o| !o.fixing)
    }
    /// The parts seen working.
    pub fn done(&self) -> usize {
        let works = |i: &&Item| i.tried.as_ref().is_some_and(|t| t.how == "works");
        self.items.iter().filter(works).count()
    }
    /// The parts to do or try next, by index: each not tried yet, one its agent left too, as only
    /// what's seen counts; and after the fix what was broken.
    pub fn open(&self) -> Vec<usize> {
        let round = self.over.as_ref().map_or(0, |o| o.round);
        let again = |t: &Tried| t.how == "broken" && t.round < round;
        (self.items.iter().enumerate())
            .filter(|(_, i)| i.tried.as_ref().is_none_or(again))
            .map(|(at, _)| at)
            .collect()
    }
    /// The part at `at` as everything says it to an agent: "n. title".
    pub fn part(&self, at: usize) -> String {
        format!("{}. {}", at + 1, self.items[at].title)
    }
    /// Whether something of it is still to be done: a level, a stop, a word in its thread.
    pub fn due(&self) -> bool {
        self.stop
            || !self.notes.is_empty()
            || (self.before.is_some() && (self.full || !self.night()))
    }

    pub fn row(&self) -> Value {
        if !self.on() {
            return Value::Null;
        }
        let step = match &self.over {
            None => "work",
            Some(o) if o.fixing => "fix",
            Some(_) => "try",
        };
        let state = if self.night() { "night" } else { "asking" };
        json!({"state": state, "since": self.night().then_some(self.since), "step": step})
    }

    /// What its agent is told of it now, for its agent only.
    pub fn lead(&self) -> Option<String> {
        if !self.on() {
            return None;
        }
        if !self.night() {
            return Some("[Overnight is on: the user goes soon and this job is yours till they're back. Run `brigadier help overnight` and follow it: read what the job touches, then ask, in one round with your question tool, only what a wrong guess would spoil (a price, a rule, who it's for). What has a sensible default is yours to pick; nothing to ask, ask nothing. Then run `brigadier overnight ready`, which starts the night.]".into());
        }
        let may = match self.may.is_empty() {
            true => "nothing outside your worktree".into(),
            false => self.may.join("; "),
        };
        let now = match &self.over {
            Some(o) if o.fixing => "This is its one fix: mend what was found broken, commit, run `brigadier overnight done` again and end your turn.".into(),
            Some(_) => "It's handed over and being tried: change nothing unless the user asks.".into(),
            None if self.tries.same >= STUCK => format!("Your last {} turns brought nothing new, and another review or fix of one won't: change your approach, or hand over what there is with `brigadier overnight done`.", self.tries.same),
            None => format!("{} to do, then run `brigadier overnight done`.", match self.items.len() {
                1 => "1 part".into(),
                n => format!("{n} parts"),
            }),
        };
        Some(format!(
            "[Overnight: the user is away, so you're alone. Never ask: decide by research and log it with `brigadier overnight decided`. You may do alone on the way: {may}. {now} `brigadier help overnight` is how.]"
        ))
    }
}

/// A session's Overnight, off where it has none.
pub fn load(dir: &Path) -> Overnight {
    (fs::read(dir.join(FILE)).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Changes it under its lock; a refused change writes nothing.
pub fn change<T>(dir: &Path, f: impl FnOnce(&mut Overnight) -> io::Result<T>) -> io::Result<T> {
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("overnight.lock"))?;
    lock.lock()?;
    let mut o = match fs::read(dir.join(FILE)) {
        Ok(b) => serde_json::from_slice(&b)?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => Overnight::default(),
        Err(e) => return Err(e),
    };
    let out = f(&mut o)?;
    crate::write_atomic(&dir.join(FILE), &serde_json::to_vec_pretty(&o)?)?;
    Ok(out)
}

/// Whether any session is in its night: a daemon taking over holds the Mac awake from its start.
pub fn any_night(data: &Path) -> bool {
    crate::ids(data)
        .iter()
        .any(|id| load(&crate::session_dir(data, id)).night())
}

/// Overnight's line for a message of this origin: the user's, Brigadier's and a worker's result.
pub fn line(dir: &Path, origin: &str) -> Option<String> {
    let leads = matches!(origin, "user" | "system") || origin.starts_with("result:");
    leads.then(|| load(dir).lead()).flatten()
}

/// Whether the agent of `spec` doesn't know `line` yet: another Overnight says even the same anew.
pub(crate) fn due(spec: &crate::Spec, f: &crate::fold::Fold, line: &str) -> bool {
    let text = format!("{} {line}", load(&spec.dir).on);
    crate::message::context::marks::due(spec, f, "overnight-told.json", &text)
}

/// Its agent got its line, in a message that went through.
pub fn told(dir: &Path) {
    let o = load(dir);
    if o.lead().is_some()
        && !o.told
        && let Err(e) = change(dir, |o| {
            o.told = true;
            Ok(())
        })
    {
        eprintln!("overnight: {}: {e}", dir.display());
    }
}

/// The session's own level, a night's Full access aside: what a fork or a session it starts takes.
pub fn own_level(dir: &Path, level: &Option<String>) -> Option<String> {
    load(dir).before.map_or(level.clone(), |b| b.level)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_line_leads_a_users_brigadiers_and_a_results_message_only() {
        let dir = std::env::temp_dir().join(format!("overnight-line-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(line(&dir, "user"), None, "off says nothing");
        let on = |o: &mut Overnight| {
            o.state = "asking".into();
            Ok(())
        };
        change(&dir, on).unwrap();
        for origin in ["user", "system", "result:w1"] {
            assert!(line(&dir, origin).is_some(), "{origin}");
        }
        assert_eq!(line(&dir, "peer:s1"), None);
        told(&dir);
        assert!(load(&dir).told);
        fs::remove_dir_all(&dir).unwrap();
    }
}
