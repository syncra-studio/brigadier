//! A mockup's one record [mockup-rebuild D7]: born with the lead's offer, kept whole in the lead's
//! folder (`mockups/<id>.json`), and what every surface, its worker and the lead read. Only Rust
//! writes it; each write reaches every session that shows it with that session's thread.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

mod kind;
pub use kind::{Kind, Step};

/// Where it stands: one status, set by Rust alone, which the UI words once (`app/shared/mockup.ts`).
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Status {
    /// The card asks the user; no worker yet.
    #[default]
    Offered,
    /// The user skipped it: the lead builds the change as usual.
    Skipped,
    /// Its worker was started and hasn't taken its brief yet.
    Starting,
    /// Its worker draws round `round`.
    Drawing {
        round: usize,
    },
    /// Every variant of round `round` is in, nothing picked: the user's move.
    Ready {
        round: usize,
    },
    /// Its worker's turn ended before round `round` was all in: it waits on the user's notes.
    WaitingNotes {
        round: usize,
    },
    /// The pick is being wired into the app.
    Building {
        pick: String,
    },
    /// The built pick is under review.
    Reviewing,
    /// Its worker's turn for the pick ended: the real screen it reported, if it did.
    Built {
        real: Option<String>,
    },
    /// The user stopped its worker.
    Stopped {
        why: String,
    },
    Failed {
        why: String,
    },
    /// The user ended the mockup.
    Ended,
}

/// A variant's state, its sub-tab's: dim, a spinner, a dot, a red dot.
#[derive(Serialize, Deserialize, Clone, Copy, Default, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum State {
    #[default]
    Waiting,
    Drawing,
    Ready,
    Failed,
    /// The user dismissed it: its sub-tab goes, and its worker stops or removes it.
    Dropped,
}

/// Brigadier's own check of a variant's page: it drew, with these console errors, and its picture.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
pub struct Checked {
    pub ok: bool,
    #[serde(default)]
    pub errors: Vec<String>,
    pub shot: Option<String>,
    pub at: u64,
}

/// The variant's frame now, apart from its check: loading, loaded or failed.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
pub struct Live {
    pub state: String,
    pub error: Option<String>,
    pub at: u64,
}

/// One variant of a round, a slot from the round's start: named once drawn.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
// A field missing from an older record takes its default.
#[serde(default)]
pub struct Variant {
    pub letter: String,
    pub name: String,
    pub why: Option<String>,
    /// Its loadable page, on the dev server.
    pub url: Option<String>,
    /// Its picture, an `/attachment/…` address.
    pub shot: Option<String>,
    pub state: State,
    pub checked: Option<Checked>,
    pub live: Option<Live>,
    /// The user dismissed it: its code goes, its picture stays.
    pub dismissed: bool,
    /// Dismissed with its ✕, not by a pick of another: it leaves the canvas [mockup-rebuild D94, D95].
    pub closed: bool,
    /// The sessions whose tab had its sub-tab in front once it was ready: its dot goes there.
    pub seen: Vec<String>,
    /// Reported, its check not in yet.
    pub pending: bool,
    /// Its checks that failed since it was asked for: past `FIXES` it stays failed.
    pub tries: usize,
    /// Failed for good, as `over()` says it, kept so every surface reads it.
    pub over: bool,
}

/// The fixes a variant gets after a failed check before it stays failed, with "Ask again" [flow 17].
pub const FIXES: usize = 2;

impl Variant {
    /// In: Brigadier's check passed (one kept from before checks counts as passed).
    pub fn drawn(&self) -> bool {
        !self.dismissed
            && !self.pending
            && match &self.checked {
                Some(c) => c.ok,
                None => self.url.is_some() || self.shot.is_some(),
            }
    }

    /// Its last check failed.
    pub fn refused(&self) -> bool {
        !self.pending && self.checked.as_ref().is_some_and(|c| !c.ok)
    }

    /// Failed for good: its fixes are over, so the round goes on without it [D24].
    pub fn over(&self) -> bool {
        self.refused() && self.tries > FIXES
    }

    /// Its picture: Brigadier's, else the worker's own.
    pub fn picture(&self) -> Option<&str> {
        (self.checked.as_ref().and_then(|c| c.shot.as_deref())).or(self.shot.as_deref())
    }
}

/// The variant a round was drawn from ("More like this").
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct From {
    pub round: usize,
    pub letter: String,
}

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
pub struct Round {
    /// 1-based.
    pub n: usize,
    pub from: Option<From>,
    /// A new direction's step; none in a mockup from the app.
    #[serde(default)]
    pub step: Option<Step>,
    /// What the tab asked it with: "New colours for A", "Surprise me".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask: Option<String>,
    #[serde(default)]
    pub variants: Vec<Variant>,
    /// The pinned notes sent on it, and its typed notes, which started the next.
    #[serde(default)]
    pub sent: Vec<Value>,
    #[serde(default)]
    pub all: String,
    /// Its pick card reached the lead's chat; false while a retry is due.
    pub asked: Option<bool>,
    /// When it started (ms), for its row's time in the tab; 0 in a record from before.
    #[serde(default)]
    pub at: u64,
}

impl Round {
    /// Every variant is in: passed its check, failed for good or dismissed, so the round is ready
    /// [mockup-rebuild D24].
    pub fn all_in(&self) -> bool {
        !self.variants.is_empty()
            && (self.variants.iter()).all(|v| v.drawn() || v.over() || v.dismissed)
    }

    pub fn variant(&self, letter: &str) -> Option<&Variant> {
        self.variants.iter().find(|v| v.letter == letter)
    }
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Pick {
    pub round: usize,
    pub letter: String,
    pub at: u64,
    /// It was built once: its "B built" row is written then, never again [mockup-rebuild D46].
    #[serde(default)]
    pub built: bool,
}

/// The review of the wired-in pick, as its worker's review moves [mockup-rebuild D16 flow 35]:
/// `state` deciding (rule A's quick look), reviewing, fixing (its author's fix turn), done,
/// skipped (rule A found none needed, `why`) or off (it couldn't run or finish, `why`).
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
pub struct Review {
    pub state: String,
    /// The reviewer's model, as its chip names it.
    pub reviewer: Option<String>,
    /// The reviewer's session: its browser tab is the Review sub-tab's, never the strip's.
    pub by: Option<String>,
    pub why: Option<String>,
    /// The reviewer's own page, its Review sub-tab's, which the user can take and give back as
    /// an agent's browser tab [mockup-rebuild D23].
    pub page: Option<ReviewPage>,
    #[serde(default)]
    pub findings: usize,
    #[serde(default)]
    pub fixed: usize,
    #[serde(default)]
    pub rejected: usize,
    /// Each finding as its author triaged it.
    #[serde(default)]
    pub items: Vec<Finding>,
    /// While its reviewer waits on the user's answer, Rust's line saying so: its ask is in the
    /// chat, not the tab [mockup-rebuild D41].
    #[serde(default)]
    pub waits: Option<String>,
}

impl Review {
    /// It still runs: deciding, reviewing or being fixed.
    pub fn running(&self) -> bool {
        matches!(self.state.as_str(), "deciding" | "reviewing" | "fixing")
    }
}

/// One finding, fixed or rejected with its reason.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Finding {
    pub text: String,
    pub fixed: bool,
    pub why: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct ReviewPage {
    pub url: Option<String>,
    /// The browser page's id, as an agent's tab has.
    pub id: Option<String>,
    pub driver: Driver,
}

/// Who drives a page now: its agent, or the user, who took it.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Driver {
    Agent,
    User,
}

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
pub struct Server {
    pub url: Option<String>,
    pub alive: bool,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    Lead,
    Reuse,
}

/// A session that shows the mockup, and the news it last saw there: its tab's dot and its row's.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Shown {
    pub id: String,
    pub role: Role,
    #[serde(default)]
    pub seen: u64,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum CardKind {
    Offer,
    Pick,
}

/// A card it put in a chat, by its question id, and the answer it took.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Card {
    pub id: String,
    pub kind: CardKind,
    pub round: Option<usize>,
    pub session: String,
    pub answered: Option<String>,
}

/// The other session's mockup an offer can reuse.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Reuse {
    pub session: String,
    pub worker: String,
}

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
pub struct Doing {
    pub text: String,
    pub round: usize,
}

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
pub struct Mockup {
    /// `m-<ms>`.
    pub id: String,
    /// The session it was offered in, whose folder keeps it.
    pub lead: String,
    pub title: String,
    /// The change, as the lead put it.
    pub what: String,
    /// Variants a round draws.
    pub count: usize,
    #[serde(default)]
    pub kind: Kind,
    /// The user's own words about it, verbatim, as Brigadier took them from their chat or the card.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub said: Vec<String>,
    /// Links and image files the user gave to anchor the variants on.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub refs: Vec<String>,
    pub worker: Option<String>,
    #[serde(default)]
    pub status: Status,
    #[serde(default)]
    pub rounds: Vec<Round>,
    /// The notes not sent yet, so they survive closing the tab.
    pub draft: Option<Value>,
    /// The step its worker said it's on, and the round it said it on.
    pub doing: Option<Doing>,
    pub pick: Option<Pick>,
    /// The real screen the pick was wired into.
    pub real: Option<String>,
    pub review: Option<Review>,
    pub server: Option<Server>,
    /// When it last had news for the user (ms): a round drawn or the pick built.
    #[serde(default)]
    pub news: u64,
    #[serde(default)]
    pub sessions: Vec<Shown>,
    #[serde(default)]
    pub cards: Vec<Card>,
    pub reuse: Option<Reuse>,
    /// Moments' notes its lead's host didn't take, sent again on the daemon's pass.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unsent: Vec<Value>,
}

impl Mockup {
    pub fn last(&self) -> Option<&Round> {
        self.rounds.last()
    }

    /// The newest round has every variant in.
    pub fn all_in(&self) -> bool {
        self.last().is_some_and(Round::all_in)
    }

    /// The status for where it is now, given whether its worker works (a turn runs or its brief
    /// hasn't gone) and whether the user stopped it; the variants' states with it. An offer, a skip
    /// and an end stay as they are.
    pub fn settle(&mut self, working: bool, stopped: bool) {
        if matches!(
            self.status,
            Status::Offered | Status::Skipped | Status::Ended | Status::Failed { .. }
        ) {
            return;
        }
        let round = self.rounds.len();
        // Starting till its worker says what it does or draws one.
        let begun = self.doing.is_some()
            || self.rounds.iter().any(|r| {
                r.variants
                    .iter()
                    .any(|v| v.url.is_some() || v.shot.is_some())
            });
        self.status = match &self.pick {
            Some(_) if self.review.as_ref().is_some_and(Review::running) => Status::Reviewing,
            // Built once its turn ends: till then it still wires it in, the real screen reported or not.
            Some(p) if working && !stopped => Status::Building {
                pick: p.letter.clone(),
            },
            // Stopped after its build too: notes can't reach it [flow 38].
            _ if stopped => Status::Stopped {
                why: "The user stopped its worker.".into(),
            },
            Some(_) if self.real.is_some() => Status::Built {
                real: self.real.clone(),
            },
            // Just picked, its worker's turn not yet begun, it builds; it's over once it built.
            Some(p)
                if working
                    || !matches!(self.status, Status::Building { .. } | Status::Built { .. }) =>
            {
                Status::Building {
                    pick: p.letter.clone(),
                }
            }
            Some(_) => Status::Built { real: None },
            None if self.all_in() => Status::Ready { round },
            None if working && self.status == Status::Starting && !begun => Status::Starting,
            None if working => Status::Drawing { round },
            None => Status::WaitingNotes { round },
        };
        if let (Status::Built { real: Some(_) }, Some(p)) = (&self.status, &mut self.pick) {
            p.built = true;
        }
        // Its first slot not in draws, from its start on.
        let drawing = matches!(self.status, Status::Drawing { .. } | Status::Starting);
        if let Some(last) = self.rounds.last_mut() {
            let mut first = true;
            for v in &mut last.variants {
                v.over = v.over();
                v.state = if v.dismissed {
                    State::Dropped
                } else if v.drawn() {
                    State::Ready
                } else if v.over || v.refused() && !drawing {
                    State::Failed
                } else if v.pending || v.refused() || drawing && first {
                    first = false;
                    State::Drawing
                } else {
                    State::Waiting
                };
            }
        }
    }

    /// The newest round, before a pick, has a variant ready that session `id` hasn't opened: the
    /// dot on its sub-tab, its tab and its session's row alike [mockup-rebuild D7].
    pub fn unseen(&self, id: &str) -> bool {
        self.pick.is_none()
            && (self.last().into_iter().flat_map(|r| &r.variants))
                .any(|v| v.state == State::Ready && !v.seen.iter().any(|s| s == id))
    }

    /// Each session that shows it has seen all of it, news and variants: no tab can show it now.
    pub fn all_seen(&mut self) {
        for s in &mut self.sessions {
            s.seen = s.seen.max(self.news);
            for v in self.rounds.iter_mut().flat_map(|r| &mut r.variants) {
                if !v.seen.contains(&s.id) {
                    v.seen.push(s.id.clone());
                }
            }
        }
    }
}

/// The folder of session `dir`'s mockups.
pub fn dir(session: &Path) -> PathBuf {
    session.join("mockups")
}

pub fn path(session: &Path, id: &str) -> PathBuf {
    dir(session).join(format!("{id}.json"))
}

pub fn read(path: &Path) -> Option<Mockup> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

/// Kept whole, in the folder of the session it was offered in.
pub fn write(session: &Path, m: &Mockup) -> io::Result<()> {
    fs::create_dir_all(dir(session))?;
    crate::write_atomic(&path(session, &m.id), &serde_json::to_vec_pretty(m)?)
}

/// Every mockup session `dir` offered, oldest first.
pub fn all(session: &Path) -> Vec<Mockup> {
    let mut all: Vec<Mockup> = (fs::read_dir(dir(session)).into_iter().flatten().flatten())
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| read(&e.path()))
        .collect();
    all.sort_by(|a, b| a.id.cmp(&b.id));
    all
}

/// The mockup session `dir` offered that worker `wid` draws.
pub fn of_worker(session: &Path, wid: &str) -> Option<Mockup> {
    all(session)
        .into_iter()
        .find(|m| m.worker.as_deref() == Some(wid))
}
