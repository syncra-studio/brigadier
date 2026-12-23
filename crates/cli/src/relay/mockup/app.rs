//! What the app reads and asks of a session's board, and its push with the thread.

use super::{ask, faults, live};
use crate::sessions::servers;
use brigadier_core::board::{self, Board};
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::Path;
use std::time::{Duration, Instant, SystemTime};

pub(crate) const OFF: &str =
    "Mockups is off. If the task needs it: `brigadier offer mockups --why \"…\"`.";
/// Why a board agent can't open a tab: they show in front of the user.
pub(crate) const NO_TABS: &str = "Your work shows on the Mockups board, so no tab opened: `brigadier mockup look` shows you your frame's page, or `brigadier mockup look <its local address>` another.";

/// Whether a tab of `kind` may open: the board's only while Mockups is on.
pub(crate) fn tab(data: &Path, kind: &str) -> io::Result<()> {
    match kind == "mockups" && !crate::mods::mockups_on(data) {
        true => Err(io::Error::other(OFF)),
        false => Ok(()),
    }
}

/// Mockups turned off: every board's open tab closes.
pub(crate) fn off(data: &Path) {
    let boards = core::sessions(data).into_iter();
    for s in boards.filter(|s| board::path(&core::session_dir(data, s)).exists()) {
        let open = crate::tabs::run(data, &["tabs".into(), s.clone()]).unwrap_or_default();
        for t in (open["tabs"].as_array().into_iter().flatten()).filter(|t| t["kind"] == "mockups")
        {
            let id = t["id"].as_str().unwrap_or_default();
            let _ = crate::tabs::run(data, &["tabs", &s, "close", id].map(String::from));
        }
    }
}

/// At the daemon's start: each board's watch over its shared server, gone with the last daemon, back
/// on that server's log while it still answers.
pub fn started(data: &Path) {
    let data = data.to_path_buf();
    std::thread::spawn(move || {
        for owner in core::sessions(&data) {
            let dir = core::session_dir(&data, &owner);
            let Some(b) = board::read(&dir) else {
                continue;
            };
            let up = (b.all().flat_map(|b| &b.frames)).any(|f| {
                f.kind == "direction"
                    && f.url.starts_with("http")
                    && servers::answers(servers::origin(&f.url))
            });
            let log = core::background::temp(&dir).join(format!("previews/{}.log", live::SERVER));
            if up && log.is_file() {
                let data = data.clone();
                std::thread::spawn(move || faults::watch(&data, &dir, &owner, &log));
            }
        }
    });
}

/// Why a lead or worker isn't given a tab of a page the board already shows.
const IN_MOCKUPS: &str = "This page is on the Mockups board, so no browser tab opened. `brigadier mockup look <frame>` gives you its picture; `brigadier mockup list` has the frames.";

/// Why the board's lead isn't given a tab of any other local page while the board is on.
const ON_BOARD: &str = "Designs are shown on the Mockups board, so no browser tab opened. Draw there: `brigadier mockup round` for new directions of the same screen, `add` for one more, `tell` to change one, `start` for a different screen or request. `brigadier mockup look <frame or local address>` gives you a page's picture. Only if the user asked for a browser tab in their own words: `brigadier browser open <address> --asked \"<three or more of their words, as written>\"`.";

/// Why `me`'s `brigadier browser|show …` (`args`) opens no tab, if it doesn't: a designer
/// opens none; anyone, no `browser open|navigate` of a page the board has (`board_page`),
/// except a lead or worker the user asked in their own words (`--asked`). `show`, which takes no
/// `--asked`, checks the board's own pages itself.
pub(crate) fn no_tab(data: &Path, me: &str, args: &[String]) -> Option<&'static str> {
    let named = crate::routing::asked::without_asked(args);
    let words: Vec<&str> = named.iter().take(2).map(String::as_str).collect();
    if !matches!(words[..], ["browser" | "show", ..]) {
        return None;
    }
    if crate::workers::link(data, me).is_some_and(|l| l.asked["board"].is_string()) {
        return Some(NO_TABS);
    }
    let show = words[0] == "show";
    if !show && !matches!(words[..], [_, "open" | "navigate"]) {
        return None;
    }
    let url = named[1..].iter().find(|a| a.contains("://"))?;
    let no = board_page(data, me, url)?;
    if show {
        return (no == ON_BOARD).then_some(no);
    }
    let asked = crate::routing::asked::user_asked(&core::session_dir(data, me), args);
    (no == NO_TABS || !asked).then_some(no)
}

/// Why `me` gets no tab of `url`, if it doesn't: an agent of the board (its builder too, who joins
/// by `mockup building`) gets no local page, as its work shows on the board; anyone else in the
/// chat, none of a page a frame shows, whatever its `index.html`, query or anchor, nor the root of
/// the board's shared server, while a direction is on it; the lead, no local page at all till the
/// feature it works on is built.
pub(crate) fn board_page(data: &Path, me: &str, url: &str) -> Option<&'static str> {
    let owner = crate::workers::link(data, me).map_or_else(|| me.to_string(), |l| l.parent);
    let dir = core::session_dir(data, &owner);
    let b = board::read(&dir).filter(|_| crate::mods::mockups_on(data))?;
    let at = page(url)?;
    if b.having(me).is_some() {
        return Some(NO_TABS);
    }
    let shared = || crate::preview::given(&dir, super::live::SERVER) == Some(at.0);
    let on = |f: &board::Frame| match page(&f.url) {
        Some(p) if p == at => true,
        Some((port, _)) => f.kind == "direction" && port == at.0 && at.1.is_empty() && shared(),
        None => false,
    };
    if b.all().flat_map(|b| &b.frames).any(on) {
        return Some(IN_MOCKUPS);
    }
    (me == owner && b.phase != "built").then_some(ON_BOARD)
}

/// The feature id of the board page `url` belongs to, or the front feature's id when `> 0`.
pub(crate) fn board_feature(data: &Path, me: &str, url: &str) -> Option<u32> {
    let owner = crate::workers::link(data, me).map_or_else(|| me.to_string(), |l| l.parent);
    let dir = core::session_dir(data, &owner);
    let b = board::read(&dir).filter(|_| crate::mods::mockups_on(data))?;
    let at = page(url);
    let found = at.and_then(|at| {
        b.all().find(|feat| {
            feat.frames
                .iter()
                .any(|f| page(&f.url).is_some_and(|p| p == at))
        })
    });
    let id = found.map_or(b.id, |f| f.id);
    (id > 0).then_some(id)
}

/// A local address as one page: its port and path, without `index.html`, query or anchor.
fn page(url: &str) -> Option<(u16, String)> {
    let (_, _, port, path) = super::gate::parts(url.trim())?;
    let path = path.split('?').next().unwrap_or("");
    let path = path.strip_suffix("index.html").unwrap_or(path);
    Some((port, path.trim_end_matches('/').to_string()))
}

/// App & mobile RPC:
/// - `brigadier mockup <session>` -> the session's board, or null
/// - `brigadier mockup <session> <verb> <json>` -> a `BoardAsk`, answered with the board as it is now
pub fn app(data: &Path, args: &[String]) -> io::Result<Value> {
    let session = args.get(1).map(String::as_str).unwrap_or("");
    core::check_id(session)?;
    let dir = core::session_dir(data, session);
    let on = crate::mods::mockups_on(data);
    match args.get(2).map(String::as_str) {
        None => Ok(json!({
            "ok": true,
            "board": board::read(&dir).filter(|_| on).map(|b| super::kept::enrich_board(data, &b))
        })),
        Some(_) if !on => Err(io::Error::other(OFF)),
        Some(verb) => {
            let v: Value = match args.get(3) {
                Some(raw) => serde_json::from_str(raw)
                    .map_err(|e| io::Error::other(format!("Bad JSON: {e}")))?,
                None => json!({}),
            };
            ask::run(data, session, verb, &v)
        }
    }
}

/// How often a watch looks whether a page's worktree went, which the board's file doesn't tell.
const LOOK: Duration = Duration::from_secs(2);

/// Watches a session's board file: the board, or null, when it changed.
#[derive(Default)]
pub struct Watch {
    at: Option<SystemTime>,
    board: Option<Board>,
    gone: Vec<(String, bool)>,
    looked: Option<Instant>,
}

impl Watch {
    /// Asked ten times a second: the board is read only when its file changed.
    pub fn changed(&mut self, data: &Path, session: &str, force: bool) -> Option<Value> {
        let dir = core::session_dir(data, session);
        let at = fs::metadata(board::path(&dir))
            .and_then(|m| m.modified())
            .ok()
            .filter(|_| crate::mods::mockups_on(data));
        let new = force || at != self.at;
        if new {
            self.at = at;
            self.board = at.and_then(|_| board::read(&dir));
        } else if self.board.is_none() || self.looked.is_some_and(|l| l.elapsed() < LOOK) {
            return None;
        }
        self.looked = Some(Instant::now());
        let b = self.board.as_ref();
        let gone = b.map_or_else(Vec::new, |b| super::kept::gone_mask(data, b));
        if !new && gone == self.gone {
            return None;
        }
        self.gone = gone;
        Some(b.map_or(Value::Null, |b| super::kept::enrich_board(data, b)))
    }
}
