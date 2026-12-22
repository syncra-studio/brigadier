//! A session's Mockups board: the directions its designers draw as live pages, the frame built from
//! the picked one, and the user's comments. A session draws one or more features, each a `Board` of
//! its own: the file's top one is the feature being worked on. Kept in `sessions/<id>/board/`
//! (`board.json`, under `board.lock`) and pushed with the session's thread. Only Rust writes it; its
//! shape is app/shared/mockup.ts's `Board`, field for field.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// A frame's page size: a desktop's, the room between frames, and a phone's width.
pub const DESKTOP: (f64, f64) = (1280.0, 800.0);
pub const GAP: f64 = 120.0;
/// How many frames a row takes before a round goes on under it: layout only, never a cap.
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub looked_at: Option<u64>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub el: Option<El>,
    pub text: String,
    /// `comment`.
    pub kind: String,
    /// `open`, `working` or `done`.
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
    pub frames: Vec<Frame>,
    pub agents: Vec<Agent>,
    pub pins: Vec<Pin>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub picked: Option<String>,
    /// Command id of `picked`'s waiting `Build` message, so stopping takes back that untouched row.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build_cid: Option<String>,
    pub started_at: u64,
    /// The lead's brief, which each designer starts from and a retry starts from again, but in a
    /// round with a brief of its own.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub brief: String,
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

    /// On a board from before features, where something is picked and `frame`'s round came with
    /// another brief than the pick's: that round, its agents and its pins as a feature of their own,
    /// on top. So a pick there leaves the first one as it was.
    pub fn split(&mut self, frame: &str) {
        let (Some(f), Some(p)) = (
            self.frame(frame),
            self.picked.as_deref().and_then(|p| self.frame(p)),
        ) else {
            return;
        };
        let round = f.round.max(1);
        if self.id != 0 || round == p.round.max(1) || f.brief == p.brief {
            return;
        }
        let mut new = Board {
            id: self.all().map(|b| b.id).max().unwrap_or(0) + 1,
            session: self.session.clone(),
            title: format!("{}, round {round}", self.title),
            phase: "designed".into(),
            level: f.level,
            started_at: self.started_at,
            brief: f.brief.clone().unwrap_or_else(|| self.brief.clone()),
            ..Board::default()
        };
        let there = |f: &Frame| f.round.max(1) == round;
        new.frames = self.frames.extract_if(.., |f| there(f)).collect();
        let top = new.frames.iter().map(|f| f.y).fold(f64::MAX, f64::min);
        new.frames.iter_mut().for_each(|f| f.y -= top);
        new.agents = (self.agents.extract_if(.., |a| new.has(&a.frame))).collect();
        new.pins = self.pins.extract_if(.., |p| new.has(&p.frame)).collect();
        self.more.push(new);
        self.swap(self.more.len() - 1);
    }

    /// The feature an agent is on.
    pub fn having(&self, agent: &str) -> Option<&Board> {
        self.all().find(|b| b.agent(agent).is_some())
    }

    pub fn frame(&self, id: &str) -> Option<&Frame> {
        self.frames.iter().find(|f| f.id == id)
    }

    /// The frame an agent names by its id in any feature, else by its name in any case, this feature's newest first.
    pub fn find_frame(&self, query: &str) -> Option<&Frame> {
        let (query, name) = (query.trim(), query.trim().to_lowercase());
        (self.all().find_map(|b| b.frame(query))).or_else(|| {
            (self.all().flat_map(|b| b.frames.iter().rev())).find(|f| f.name.to_lowercase() == name)
        })
    }

    pub fn frame_mut(&mut self, id: &str) -> Option<&mut Frame> {
        self.frames.iter_mut().find(|f| f.id == id)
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

    /// The newest round of directions, from 1.
    pub fn round(&self) -> u32 {
        (self.frames.iter().filter(|f| f.kind == "direction"))
            .map(|f| f.round.max(1))
            .max()
            .unwrap_or(1)
    }

    /// A new direction's empty frame in the newest round, being drawn.
    pub fn add_direction(&mut self, name: &str, why: Option<String>, at: u64) -> String {
        self.add_in(self.round(), name, why, at)
    }

    /// A new direction's empty frame in `round`: right of the last in its lowest row, or, that row
    /// full or none yet, a new row under the board's. It takes its round's brief.
    pub fn add_in(&mut self, round: u32, name: &str, why: Option<String>, at: u64) -> String {
        let id = self.next_frame();
        let of =
            || (self.frames.iter()).filter(|f| f.kind == "direction" && f.round.max(1) == round);
        let brief = of().next().and_then(|f| f.brief.clone());
        let y = (of().map(|f| f.y).reduce(f64::max))
            .filter(|y| self.frames.iter().filter(|f| f.y == *y).count() < ROW_MAX)
            .unwrap_or_else(|| {
                (self.frames.iter())
                    .map(|f| f.y + f.h + GAP)
                    .fold(0.0, f64::max)
            });
        let x = (self.frames.iter().filter(|f| f.y == y))
            .map(|f| f.x + f.w + GAP)
            .fold(0.0, f64::max);
        self.frames.push(Frame {
            id: id.clone(),
            name: name.into(),
            kind: "direction".into(),
            why,
            x,
            y,
            w: DESKTOP.0,
            h: DESKTOP.1,
            state: "drawing".into(),
            level: self.level,
            round,
            brief,
            at,
            ..Frame::default()
        });
        id
    }

    /// Removes frame `id`, its agents and its pins, and reflows rows in the way new frames are placed.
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
        Some(gone)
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

    /// One feature: each frame, its agent and its pins under it.
    fn list(&self, now: &str) -> String {
        let mut out = format!(
            "Mockups board \"{}\"{now} · {} · level {}",
            self.title, self.phase, self.level
        );
        for f in &self.frames {
            let picked = if self.picked.as_deref() == Some(&f.id) {
                " · picked"
            } else {
                ""
            };
            let url = if f.url.is_empty() {
                "no page yet"
            } else {
                &f.url
            };
            let src = f.path.as_deref().unwrap_or(url);
            out += &format!(
                "\n{} · {} ({}) · {}{picked} · {src}",
                f.id, f.name, f.kind, f.state
            );
            for a in self.agents.iter().filter(|a| a.frame == f.id) {
                out += &format!("\n  {} {} · {} · {}", a.role, a.id, a.state, a.line);
            }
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

/// The folder holding session folder `session`'s board and its pictures.
pub fn dir(session: &Path) -> PathBuf {
    session.join("board")
}
pub fn path(session: &Path) -> PathBuf {
    dir(session).join("board.json")
}

/// The board of session folder `session`, or None when it has none.
pub fn read(session: &Path) -> Option<Board> {
    let mut board: Board = serde_json::from_slice(&fs::read(path(session)).ok()?).ok()?;
    board.each(unreviewed);
    Some(board)
}

/// A board saved while builds were reviewed opens as built: no reviewer, none of its findings, and
/// a builder that was only fixing those is done.
fn unreviewed(b: &mut Board) {
    if matches!(b.phase.as_str(), "reviewing" | "reviewed" | "shipped") {
        b.phase = "built".into();
        let fixing =
            |a: &Agent| a.role == "builder" && matches!(a.state.as_str(), "working" | "waiting");
        for a in b.agents.iter_mut().filter(|a| fixing(a)) {
            (a.state, a.line) = ("idle".into(), "Built".into());
        }
    }
    b.agents.retain(|a| a.role != "reviewer");
    b.pins.retain(|p| p.kind != "finding");
}

pub fn write(session: &Path, board: &Board) -> io::Result<()> {
    fs::create_dir_all(dir(session))?;
    crate::write_atomic(&path(session), &serde_json::to_vec_pretty(board)?)
}

/// The board with the feature `is` holds for on top, or as it is when none is that one.
pub fn read_on(session: &Path, is: impl Fn(&Board) -> bool) -> Option<Board> {
    let mut board = read(session)?;
    board.bring(is);
    Some(board)
}

/// Changes the board under its lock, so the user's, the agents' and Rust's own changes never undo
/// each other. `None` when the session has no board.
pub fn update<T>(
    session: &Path,
    change: impl FnOnce(&mut Board) -> Result<T, String>,
) -> Result<(Board, T), String> {
    let _lock = crate::projects::lock(&dir(session), "board.lock").map_err(|e| e.to_string())?;
    let mut board = read(session).ok_or("This chat has no Mockups board.")?;
    let out = change(&mut board)?;
    write(session, &board).map_err(|e| format!("Could not save the Mockups board: {e}"))?;
    Ok((board, out))
}

/// `update` on the feature `is` holds for, which it's given and gives back on top, while the one
/// being worked on stays so in the file.
pub fn update_on<T>(
    session: &Path,
    is: impl Fn(&Board) -> bool,
    change: impl FnOnce(&mut Board) -> Result<T, String>,
) -> Result<(Board, T), String> {
    let (mut board, (at, out)) = update(session, |b| {
        let at = b.bring(is);
        let out = change(b)?;
        if let Some(i) = at {
            b.swap(i);
        }
        Ok((at, out))
    })?;
    if let Some(i) = at {
        board.swap(i);
    }
    Ok((board, out))
}

/// Starts a feature under the same lock: `make` is given the board there was, and gives the new one.
pub fn start(
    session: &Path,
    make: impl FnOnce(Option<Board>) -> Result<Board, String>,
) -> Result<Board, String> {
    let _lock = crate::projects::lock(&dir(session), "board.lock").map_err(|e| e.to_string())?;
    let board = make(read(session))?;
    write(session, &board).map_err(|e| format!("Could not save the Mockups board: {e}"))?;
    Ok(board)
}
