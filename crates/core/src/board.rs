//! A session's Mockups board: its sets of designs, each a live page, the frame built from the picked
//! one, and the user's comments. Each set (`feature`) is a `Board` of its own: the file's top one is
//! the one being worked on. Kept in `sessions/<id>/board/`
//! (`board.json`, under `board.lock`) and pushed with the session's thread. Only Rust writes it; its
//! shape is app/shared/mockup.ts's `Board`, field for field.

use serde::{Deserialize, Serialize};
use serde_json::Value;

mod stage;
mod store;
pub use stage::Stage;
pub use store::{dir, path, read, read_on, start, update, update_on, write};

/// The room between frames, and how wide a design is drawn for a desktop
/// and a phone.
pub const GAP: f64 = 120.0;
const WIDE: f64 = 1440.0;
const PHONE: f64 = 393.0;
/// How many frames a row takes: layout only, never a cap.
const ROW_MAX: usize = 4;
/// Agents' cursor colours, as tab groups name theirs; orange is the lead's.
const COLORS: [&str; 12] = [
    "blue", "green", "pink", "purple", "yellow", "teal", "red", "indigo", "mint", "cyan", "brown",
    "grey",
];

/// One element of a frame's page, as a pick, a chip, a pin or a reply names it.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
pub struct El {
    pub frame: String,
    pub name: String,
    pub selector: String,
}

/// The preview server Brigadier started for a frame's local page, so `wake` can start it again.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct Server {
    pub session: String,
    pub name: String,
    pub command: String,
    pub cwd: String,
}

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct Frame {
    pub id: String,
    pub name: String,
    /// `direction` or `built`.
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shot: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    /// `drawing`, `ready`, `failed` or `stopped`.
    pub state: String,
    pub level: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<String>,
    pub drawn: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub of: Option<u32>,
    pub at: u64,
    /// The round of directions it was drawn in, one row each: a new round goes under the last,
    /// leaving those before as they are. 0 is the first round, as boards before rounds.
    #[serde(skip_serializing_if = "is_zero")]
    pub round: u32,
    /// Its round's own brief, when that round came with one: else the board's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub brief: Option<String>,
    /// Its page was whole once (`done`), and is kept as it was then: a stop mid-change puts it back.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub good: bool,
    /// Its page's build or runtime error while it has one: the canvas shows its last good picture.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// How many finished versions are kept, from 1; absent = 1 of 1.
    #[serde(skip_serializing_if = "is_zero")]
    pub versions: u32,
    /// Which kept version is shown, from 1; absent = 1 of 1.
    #[serde(skip_serializing_if = "is_zero")]
    pub version: u32,
    /// The preview server Brigadier started for this frame's local page, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server: Option<Server>,
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default)]
pub struct Agent {
    pub id: String,
    /// `designer` or `builder`.
    pub role: String,
    pub frame: String,
    pub name: String,
    pub model: String,
    pub color: String,
    /// `working`, `idle`, `waiting` (held at its usage limit), `failed` or `stopped`.
    pub state: String,
    pub line: String,
}

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default)]
pub struct Pin {
    pub n: u32,
    pub frame: String,
    pub x: f64,
    pub y: f64,
    /// The page's size `x` and `y` are on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub w: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub h: Option<f64>,
    /// The message part it came as, so it's taken once.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub el: Option<El>,
    pub text: String,
    /// `comment`.
    pub kind: String,
    /// `open`, `working` once the worker that draws its design has it, or `done`.
    pub state: String,
}

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct Board {
    /// The feature's number, the session's first being 1. 0 is a board from before features, which
    /// may hold several mixed.
    #[serde(skip_serializing_if = "is_zero")]
    pub id: u32,
    pub session: String,
    pub title: String,
    /// `designing`, `designed`, `building` or `built`.
    pub phase: String,
    pub level: u8,
    /// `desktop` or `phone`; empty on a board from before design cards.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub screen: String,
    /// How many designs its first drawing is to have.
    #[serde(skip_serializing_if = "is_zero")]
    pub count: u32,
    /// Raised by every show and drop; the thread's newest card has it.
    #[serde(skip_serializing_if = "is_zero")]
    pub version: u32,
    pub frames: Vec<Frame>,
    pub agents: Vec<Agent>,
    pub pins: Vec<Pin>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub picked: Option<String>,
    /// Its work ended, however it did, since the user last had its tab in front.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unseen: bool,
    pub started_at: u64,
    /// The lead's brief, which each designer starts from and a retry starts from again, but in a
    /// round with a brief of its own.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub brief: String,
    /// Where it's drawn.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub folder: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<Stage>,
    /// The session's other features, on the top board only. Frame ids and pin numbers are one count
    /// over them all.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub more: Vec<Board>,
}

impl Board {
    /// Every feature of the session, this one first.
    pub fn all(&self) -> impl DoubleEndedIterator<Item = &Board> + Clone {
        std::iter::once(self).chain(&self.more)
    }

    /// Being drawn or built, or held at a usage limit on the way.
    fn busy(&self) -> bool {
        let built = self.frames.iter().any(|f| f.kind == "built");
        let builder = self.agents.iter().rfind(|a| a.role == "builder");
        let works = |a: &Agent| matches!(a.state.as_str(), "working" | "waiting");
        self.frames.iter().any(|f| f.state == "drawing")
            || (self.agents.iter()).any(|a| a.role == "designer" && works(a))
            || self.picked.is_some() && (!built || builder.is_some_and(works))
    }

    /// `change` on every feature.
    pub fn each(&mut self, mut change: impl FnMut(&mut Board)) {
        change(self);
        self.more.iter_mut().for_each(change);
    }

    /// Puts the first feature `is` holds for on top, this one taking its place. Gives that place,
    /// which `swap` undoes; None when it's on top already or nowhere.
    pub fn bring(&mut self, is: impl Fn(&Board) -> bool) -> Option<usize> {
        if is(self) {
            return None;
        }
        let i = self.more.iter().position(is)?;
        self.swap(i);
        Some(i)
    }

    pub fn swap(&mut self, i: usize) {
        let mut more = std::mem::take(&mut self.more);
        std::mem::swap(self, &mut more[i]);
        self.more = more;
    }

    pub fn has(&self, frame: &str) -> bool {
        self.frame(frame).is_some()
    }

    /// `change` on the feature `is` holds for, on top while it runs.
    pub fn with<T>(
        &mut self,
        is: impl Fn(&Board) -> bool,
        change: impl FnOnce(&mut Board) -> T,
    ) -> T {
        let (at, out) = (self.bring(is), change(self));
        if let Some(i) = at {
            self.swap(i);
        }
        out
    }

    /// The feature an agent is on.
    pub fn having(&self, agent: &str) -> Option<&Board> {
        self.all().find(|b| b.agent(agent).is_some())
    }

    /// The designs tried on the stage before they are shown.
    pub fn drafts(&self) -> impl Iterator<Item = &Frame> {
        self.stage.iter().flat_map(|s| &s.drafts)
    }

    /// A frame, or a draft while its set is drawn.
    pub fn frame(&self, id: &str) -> Option<&Frame> {
        (self.frames.iter().chain(self.drafts())).find(|f| f.id == id)
    }

    /// The frame an agent names by its id in any feature, else by its name in any case, this feature's newest first:
    /// a draft before the design shown that it is to replace.
    pub fn find_frame(&self, query: &str) -> Option<&Frame> {
        let (query, name) = (query.trim(), query.trim().to_lowercase());
        (self.all().find_map(|b| b.frame(query))).or_else(|| {
            (self
                .all()
                .flat_map(|b| (b.drafts().chain(b.design(&name, 0))).chain(b.frames.iter().rev())))
            .find(|f| f.name.to_lowercase() == name)
        })
    }

    pub fn frame_mut(&mut self, id: &str) -> Option<&mut Frame> {
        let drafts = self.stage.iter_mut().flat_map(|s| &mut s.drafts);
        (self.frames.iter_mut().chain(drafts)).find(|f| f.id == id)
    }
    pub fn agent(&self, id: &str) -> Option<&Agent> {
        self.agents.iter().find(|a| a.id == id)
    }
    pub fn agent_mut(&mut self, id: &str) -> Option<&mut Agent> {
        self.agents.iter_mut().find(|a| a.id == id)
    }

    /// The live agent of a role on a frame, its newest first.
    pub fn on(&self, frame: &str, role: &str) -> Option<&Agent> {
        (self.agents.iter().rev()).find(|a| a.frame == frame && a.role == role)
    }

    pub fn next_frame(&self) -> String {
        let most = (self.all().flat_map(|b| &b.frames))
            .filter_map(|f| f.id.strip_prefix('f')?.parse::<u32>().ok())
            .max()
            .unwrap_or(0);
        format!("f{}", most + 1)
    }

    pub fn next_pin(&self) -> u32 {
        self.all()
            .flat_map(|b| &b.pins)
            .map(|p| p.n)
            .max()
            .unwrap_or(0)
            + 1
    }

    /// Pins a message's comments on designs, each once however often it's sent: `to` is the session
    /// that has the message. Whether it took any.
    pub fn comment(&mut self, parts: &Value, to: Option<&str>) -> bool {
        let mut took = false;
        let all = parts["parts"].as_array().into_iter().flatten();
        for p in all.filter(|p| p["kind"] == "design") {
            let (Some(id), Some(frame)) = (p["id"].as_str(), p["frame"].as_str()) else {
                continue;
            };
            let has = |b: &Board| b.pins.iter().any(|p| p.id.as_deref() == Some(id));
            // A draft goes when a newer look or the shown design takes its place: the last one of its
            // name to change, in whichever round.
            let on = self.all().find_map(|b| b.frame(frame)).or_else(|| {
                let name = p["name"].as_str().filter(|_| frame.starts_with('d'))?;
                let all = self.all().flat_map(|b| b.drafts().chain(b.designs()));
                (all.filter(|f| f.name.to_lowercase() == name.to_lowercase())).max_by_key(|f| f.at)
            });
            let Some(frame) = on.map(|f| f.id.clone()).filter(|_| !self.all().any(has)) else {
                continue;
            };
            let size = |k: &str| p[k].as_f64().filter(|n| *n > 0.0);
            let mut pin = Pin {
                n: self.next_pin(),
                frame: frame.clone(),
                x: p["x"].as_f64().unwrap_or(0.0),
                y: p["y"].as_f64().unwrap_or(0.0),
                w: size("w"),
                h: size("h"),
                id: Some(id.into()),
                el: None,
                text: p["text"].as_str().unwrap_or("").into(),
                kind: "comment".into(),
                state: "open".into(),
            };
            self.with(
                |b| b.has(&frame),
                |b| {
                    if to.is_some() && b.on("", "designer").map(|a| a.id.as_str()) == to {
                        pin.state = "working".into();
                    }
                    b.pins.push(pin);
                },
            );
            took = true;
        }
        took
    }

    /// How wide its designs are drawn.
    pub fn wide(&self) -> f64 {
        if self.screen == "phone" { PHONE } else { WIDE }
    }

    /// A new design's empty frame, last in its round; `reflow` gives it its place.
    pub fn add_design(&mut self, name: &str, why: Option<String>) -> String {
        let (id, round) = (self.next_frame(), self.round());
        self.frames.push(Frame {
            id: id.clone(),
            name: name.into(),
            kind: "direction".into(),
            why,
            y: f64::MAX,
            level: self.level,
            round,
            ..Frame::default()
        });
        id
    }

    /// Removes frame `id`, its agents and its pins.
    pub fn remove_frame(&mut self, id: &str) -> Option<Frame> {
        let gone = self
            .frames
            .remove(self.frames.iter().position(|f| f.id == id)?);
        self.agents.retain(|a| a.frame != id);
        self.pins.retain(|p| p.frame != id);
        if gone.kind == "built" {
            self.frames
                .iter_mut()
                .filter(|f| f.y == gone.y && f.x > gone.x)
                .for_each(|f| f.x -= gone.w + GAP);
            return Some(gone);
        }
        self.reflow();
        Some(gone)
    }

    /// Lays the designs out in rows in their order, the built frame beside its design.
    pub fn reflow(&mut self) {
        let mut order: Vec<(usize, u32)> = (0..self.frames.len())
            .filter(|&i| self.frames[i].kind != "built")
            .map(|i| (i, self.frames[i].round.max(1)))
            .collect();
        order.sort_by(|&(a, ra), &(b, rb)| {
            let (fa, fb) = (&self.frames[a], &self.frames[b]);
            ra.cmp(&rb)
                .then(fa.y.total_cmp(&fb.y))
                .then(fa.x.total_cmp(&fb.x))
        });
        let built = self.frames.iter().rposition(|f| f.kind == "built");
        let mut y = 0.0;
        for round in order.chunk_by(|a, b| a.1 == b.1) {
            for row in round.chunks(ROW_MAX) {
                let (mut x, mut h) = (0.0, 0.0_f64);
                for &(i, _) in row {
                    let is_picked = self.picked.as_deref() == Some(self.frames[i].id.as_str());
                    for k in std::iter::once(i).chain(built.filter(|_| is_picked)) {
                        (self.frames[k].x, self.frames[k].y) = (x, y);
                        (x, h) = (x + self.frames[k].w + GAP, h.max(self.frames[k].h));
                    }
                }
                y += h + GAP;
            }
        }
    }

    /// An agent on the board, with the next colour no other agent has. One taking over a frame's
    /// role (a retry) takes its old row's place and colour.
    pub fn add_agent(&mut self, id: &str, role: &str, frame: &str, name: &str, model: &str) {
        let old = (self.agents.iter())
            .position(|a| a.id == id || (a.role == role && a.frame == frame))
            .map(|i| self.agents.remove(i));
        let used = |c: &&&str| self.agents.iter().filter(|a| a.color == **c).count();
        let color = match &old {
            Some(a) => a.color.clone(),
            None => (*COLORS.iter().min_by_key(used).unwrap_or(&COLORS[0])).to_string(),
        };
        let line = if role == "builder" {
            "Building"
        } else {
            "Drawing"
        }
        .into();
        self.agents.retain(|a| a.id != id);
        self.agents.push(Agent {
            id: id.into(),
            role: role.into(),
            frame: frame.into(),
            name: name.into(),
            model: model.into(),
            color,
            state: "working".into(),
            line,
        });
    }

    /// The board as an agent reads it: each feature, oldest first, saying which one is worked on
    /// where there are several.
    pub fn listing(&self) -> String {
        let mut all: Vec<&Board> = self.all().collect();
        all.sort_by_key(|b| b.id);
        let lists = all.iter().map(|b| {
            let now = b.id == self.id && all.len() > 1;
            b.list(if now { " · being worked on" } else { "" })
        });
        lists.collect::<Vec<_>>().join("\n\n")
    }

    /// One set: each design with its source, page and picture, and the comments on it.
    fn list(&self, now: &str) -> String {
        let mut out = format!(
            "\"{}\"{now} · {} · version {}",
            self.title, self.phase, self.version
        );
        let agent = |a: &Agent| format!("\n  {} {} · {} · {}", a.role, a.id, a.state, a.line);
        // One that draws the whole set is on no design.
        for a in self.agents.iter().filter(|a| a.frame.is_empty()) {
            out += &agent(a);
        }
        for f in self.frames.iter().chain(self.drafts()) {
            let picked = self.picked.as_deref() == Some(&f.id);
            let picked = if picked { " · picked to build" } else { "" };
            let draft = self.drafts().any(|d| d.id == f.id);
            let state = if draft { "not shown yet" } else { &f.state };
            let (id, name, kind, round) = (&f.id, &f.name, &f.kind, f.nth_round());
            out += &format!("\n{id} · {name} ({kind}) · round {round} · {state}{picked}");
            let of = [("source", &f.path), ("error", &f.error)];
            for (what, is) in of.iter().filter_map(|(w, v)| Some((w, v.as_ref()?))) {
                out += &format!("\n  {what}: {is}");
            }
            if !f.url.is_empty() {
                out += &format!("\n  page: {}", f.url);
            }
            (self.agents.iter().filter(|a| a.frame == f.id)).for_each(|a| out += &agent(a));
            for p in self.pins.iter().filter(|p| p.frame == f.id) {
                let (x, y) = (p.x.round(), p.y.round());
                out += &format!(
                    "\n  {} {} ({}) at {x},{y}: {}",
                    p.kind, p.n, p.state, p.text
                );
            }
        }
        out
    }
}
