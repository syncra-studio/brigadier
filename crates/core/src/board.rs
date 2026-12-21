//! A session's Mockups board: the directions its designers draw as live pages, the frame built from
//! the picked one, and the user's comments and the reviewer's findings. Kept in
//! `sessions/<id>/board/` (`board.json`, under `board.lock`) and pushed with the session's thread.
//! Only Rust writes it; its shape is app/shared/mockup.ts's `Board`, field for field.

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
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default)]
pub struct Agent {
    pub id: String,
    /// `designer`, `builder` or `reviewer`.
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
    /// `comment` or `finding`.
    pub kind: String,
    /// `open`, `working`, `done` or `kept`.
    pub state: String,
    /// The lead's fix message id when no builder took it; cleared once resolved, stopped or ended.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fix: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct Board {
    pub session: String,
    pub title: String,
    /// `designing`, `designed`, `building`, `reviewing`, `reviewed` or `shipped`.
    pub phase: String,
    pub level: u8,
    pub frames: Vec<Frame>,
    pub agents: Vec<Agent>,
    pub pins: Vec<Pin>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub picked: Option<String>,
    pub started_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<u64>,
    /// The lead's brief, which each designer starts from and a retry starts from again, but in a
    /// round with a brief of its own.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub brief: String,
}

impl Board {
    pub fn frame(&self, id: &str) -> Option<&Frame> {
        self.frames.iter().find(|f| f.id == id)
    }

    /// The frame an agent names by its id, else by its name in any case, the newest first.
    pub fn find_frame(&self, query: &str) -> Option<&Frame> {
        let query = query.trim();
        let name = query.to_lowercase();
        (self.frame(query)).or_else(|| {
            self.frames
                .iter()
                .rev()
                .find(|f| f.name.to_lowercase() == name)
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
        let most = (self.frames.iter())
            .filter_map(|f| f.id.strip_prefix('f')?.parse::<u32>().ok())
            .max()
            .unwrap_or(0);
        format!("f{}", most + 1)
    }

    pub fn next_pin(&self) -> u32 {
        self.pins.iter().map(|p| p.n).max().unwrap_or(0) + 1
    }

    /// The newest round of directions, from 1.
    pub fn round(&self) -> u32 {
        (self.frames.iter())
            .filter(|f| f.kind == "direction")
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

    /// An agent on the board, with the next colour no other agent has. One taking over a frame's
    /// role (a retry) takes its old row's place and colour.
    pub fn add_agent(&mut self, id: &str, role: &str, frame: &str, name: &str, model: &str) {
        let old = (self.agents.iter())
            .position(|a| a.id == id || (a.role == role && a.frame == frame))
            .map(|i| self.agents.remove(i));
        let used = |c: &&&str| self.agents.iter().filter(|a| a.color == **c).count();
        let color = match &old {
            Some(a) => a.color.clone(),
            None => COLORS
                .iter()
                .min_by_key(used)
                .unwrap_or(&COLORS[0])
                .to_string(),
        };
        self.agents.retain(|a| a.id != id);
        self.agents.push(Agent {
            id: id.into(),
            role: role.into(),
            frame: frame.into(),
            name: name.into(),
            model: model.into(),
            color,
            state: "working".into(),
            line: "Starting".into(),
        });
    }

    /// Findings on the build: how many, fixed and kept, for the thread card's last line.
    pub fn tally(&self) -> (usize, usize, usize) {
        let found = self.pins.iter().filter(|p| p.kind == "finding");
        let count = |s: &str| found.clone().filter(|p| p.state == s).count();
        (found.clone().count(), count("done"), count("kept"))
    }

    /// The board as an agent reads it: each frame, its agent and its pins under it.
    pub fn listing(&self) -> String {
        let mut out = format!(
            "Mockups board \"{}\" · {} · level {}",
            self.title, self.phase, self.level
        );
        for f in &self.frames {
            let picked = if self.picked.as_deref() == Some(&f.id) {
                " · picked"
            } else {
                ""
            };
            let src = f.path.as_deref().unwrap_or(if f.url.is_empty() {
                "no page yet"
            } else {
                &f.url
            });
            out += &format!(
                "\n{} · {} ({}) · {}{picked} · {src}",
                f.id, f.name, f.kind, f.state
            );
            for a in self.agents.iter().filter(|a| a.frame == f.id) {
                out += &format!("\n  {} {} · {} · {}", a.role, a.id, a.state, a.line);
            }
            for p in self.pins.iter().filter(|p| p.frame == f.id) {
                out += &format!(
                    "\n  {} {} ({}) at {},{}: {}",
                    p.kind,
                    p.n,
                    p.state,
                    p.x.round(),
                    p.y.round(),
                    p.text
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
    serde_json::from_slice(&fs::read(path(session)).ok()?).ok()
}

pub fn write(session: &Path, board: &Board) -> io::Result<()> {
    fs::create_dir_all(dir(session))?;
    crate::write_atomic(&path(session), &serde_json::to_vec_pretty(board)?)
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

/// A new board in place of any old one, under the same lock.
pub fn start(session: &Path, board: &Board) -> Result<(), String> {
    let _lock = crate::projects::lock(&dir(session), "board.lock").map_err(|e| e.to_string())?;
    write(session, board).map_err(|e| format!("Could not save the Mockups board: {e}"))
}
