//! A set while it's drawn: its stage in the chat, the designs of it that work already, which the user
//! tries there before the set is shown, and what its worker does now.

use super::checks::{Checked, address};
use super::pages::same;
use super::rounds::{self, Take};
use brigadier_core::board::{self, Board, Frame, Pin, Stage};
use brigadier_core::{self as core, fold::Fold};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::{fs, time::UNIX_EPOCH};

/// No call for this long, and its worker is past reading.
const THOUGHT: u64 = 15_000;

/// Set `id` is being drawn, by `worker`, else by the chat's own agent: the round and designs of `take`.
/// `going`: it was already, so what is drawn of it stays.
pub(super) fn start(
    data: &Path,
    owner: &str,
    id: u32,
    worker: Option<&str>,
    take: &Take,
    going: bool,
) {
    let dir = core::session_dir(data, owner);
    let started = board::update_on(
        &dir,
        |b| b.id == id,
        |b| {
            if b.id != id {
                return Err("That set is gone.".into());
            }
            if !going {
                clear(&dir, b);
            }
            let s = b.stage.get_or_insert_with(|| Stage {
                at: now_ms(),
                ..Stage::default()
            });
            s.round = take.round;
            for name in &take.names {
                if !s.names.iter().any(|n| alike(n, name)) {
                    s.names.push(name.clone());
                }
            }
            Ok(())
        },
    );
    let b = match started {
        Ok((b, ())) => b,
        Err(e) => return eprintln!("brigadierd: board stage in {owner}: {e}"),
    };
    // A change that names none could be to any of those there: its card says none.
    let mut names = take.names.clone();
    if names.is_empty() && !b.designs().any(|f| f.nth_round() == take.round) {
        names.push(b.title.clone());
    }
    let screen = if b.screen == "phone" {
        "phone"
    } else {
        "desktop"
    };
    let card = json!({"event": "board", "card": "stage", "feature": b.id, "title": b.title,
        "screen": screen, "names": names, "worker": worker});
    super::note(data, owner, card);
}

/// Set `id` isn't being drawn any more: its drafts go with its stage, their source stays.
pub(super) fn end(data: &Path, owner: &str, id: u32) {
    let dir = core::session_dir(data, owner);
    let _ = board::update_on(
        &dir,
        |b| b.id == id,
        |b| match b.id == id && b.stage.is_some() {
            true => {
                clear(&dir, b);
                Ok(())
            }
            false => Err(String::new()),
        },
    );
}

fn clear(dir: &Path, b: &mut Board) {
    for d in b.stage.take().into_iter().flat_map(|s| s.drafts) {
        gone(dir, b, &d);
    }
}

/// Draft `d` left the stage: its comments go to the design of its name that took its place, else
/// the newest, its picture goes, and its page unless a design shown has it.
fn gone(dir: &Path, b: &mut Board, d: &Frame) {
    let mut drafts = b.stage.iter().flat_map(|s| &s.drafts);
    let now = (drafts.find(|f| alike(&f.name, &d.name)))
        .or_else(|| b.design(&d.name, d.round))
        .or_else(|| b.design(&d.name, 0))
        .map(|f| f.id.clone());
    if let Some(now) = now {
        for p in b.pins.iter_mut().filter(|p| p.frame == d.id) {
            p.frame.clone_from(&now);
        }
    }
    if let Some(shot) = super::talk::shot(dir, d).as_deref().and_then(Path::parent) {
        let _ = fs::remove_dir_all(shot);
    }
    unused(dir, b, &d.url);
}

/// Removes the page of the design at `url` when none of the set's has it.
pub(super) fn unused(dir: &Path, b: &Board, url: &str) {
    if !all(b).any(|f| page(&f.url) == page(url))
        && let Some(file) = file(dir, url)
    {
        let _ = fs::remove_file(file);
    }
}

/// The set's designs, its drafts first.
pub(super) fn all(b: &Board) -> impl Iterator<Item = &Frame> + Clone {
    b.stage.iter().flat_map(|s| &s.drafts).chain(b.designs())
}

/// A design's page, without which design of it.
pub(super) fn page(url: &str) -> &str {
    url.split('#').next().unwrap_or(url)
}

/// The packed page of `url`, `mockup://<owner>/p<n>/page`.
pub(super) fn file(dir: &Path, url: &str) -> Option<PathBuf> {
    let n = url.strip_prefix("mockup://")?.split('/').nth(1)?;
    let n: u32 = n.strip_prefix('p')?.parse().ok()?;
    Some(board::dir(dir).join("pages").join(format!("{n}.html")))
}

/// The designs of a page just checked join set `b`'s stage by name; those that look as they were
/// shown leave it. A draft's comments its worker `had` are dealt with once a newer one takes its place.
pub(super) fn add(
    dir: &Path,
    owner: &str,
    b: &mut Board,
    c: &Checked,
    had: &[u32],
) -> Result<(), String> {
    // A page the set shows already is no draft, as `show` has it.
    let shown = b.frames.iter().any(|f| page(&f.url) == c.url);
    let differ: Vec<bool> = (c.designs.iter())
        .map(|d| !shown && !same(dir, b, d, had) && !rounds::left(dir, b, d))
        .collect();
    let (wide, round) = (b.wide(), b.round());
    for (i, (d, differs)) in c.designs.iter().zip(differ).enumerate() {
        let s = b.stage.as_mut().ok_or("It isn't being drawn.")?;
        let at = s.drafts.iter().position(|o| alike(&o.name, &d.name));
        let url = address(&c.url, &d.name);
        if differs && at.is_some_and(|at| s.drafts[at].url == url) {
            continue;
        }
        let old = if differs {
            let id = format!("d{}-{i}", c.n);
            let (shot, _) = super::cmd::keep_as(dir, owner, &format!("board-{id}"), &id, &d.png)?;
            let new = Frame {
                id,
                name: d.name.clone(),
                kind: "direction".into(),
                url,
                shot: Some(shot),
                w: wide,
                h: d.h,
                state: "ready".into(),
                at: now_ms(),
                round,
                ..Frame::default()
            };
            match at {
                Some(at) => Some(std::mem::replace(&mut s.drafts[at], new)),
                None => {
                    s.drafts.push(new);
                    None
                }
            }
        } else {
            at.map(|at| s.drafts.remove(at))
        };
        if let Some(old) = old {
            let its = |p: &&mut Pin| p.frame == old.id && had.contains(&p.n);
            for p in b.pins.iter_mut().filter(its) {
                p.state = "done".into();
            }
            gone(dir, b, &old);
        }
    }
    Ok(())
}

/// Whether a page is the set's: it holds a design the set knows, and that design has no page of its
/// own beside it. A new design joins by a page named as it is, unless a first drawing has all its names.
/// Any other is one its agent tries parts on, which the user never sees.
pub(super) fn ours(b: &Board, c: &Checked) -> bool {
    let plain = |s: &str| slug(s).replace('-', "");
    let names = || b.stage.iter().flat_map(|s| &s.names);
    let known =
        |name: &str| all(b).any(|f| alike(&f.name, name)) || names().any(|n| alike(n, name));
    let named = names().count();
    let first = named > 0 && named >= b.count as usize && b.designs().next().is_none();
    alike(&c.file, "index")
        || c.designs.iter().any(|d| {
            let own = Path::new(&b.folder).join(format!("{}.html", slug(&d.name)));
            match plain(&d.name) == plain(&c.file) {
                true => known(&d.name) || !first,
                false => known(&d.name) && !own.is_file(),
            }
        })
}

pub(super) fn alike(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// A design's file name, as the guide has it: "Waiting for you" is `waiting-for-you`.
fn slug(name: &str) -> String {
    let words = name.split(|c: char| !c.is_alphanumeric());
    let words: Vec<String> = words
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect();
    words.join("-")
}

/// What worker `wid`, folded as `f`, does now on the set it draws: `reading`, `drawing`,
/// `changing` (one its round shows already), `improving` (a draft the user tries) or `checking`, and
/// which design where that's known. From its calls and files, never its words, so it stays true
/// while it thinks or writes with no call at work.
pub(crate) fn step(b: &Board, wid: &str, f: &Fold) -> Option<Value> {
    let b = b.having(wid)?;
    let s = b.stage.as_ref()?;
    let looks = f.calls.iter().rev().find_map(|c| {
        let said = format!("{}{}", c["command"], c["input"]);
        ["mockup look", "mockup show"]
            .iter()
            .any(|v| said.contains(v))
            .then_some(said)
    });
    let last = newest(Path::new(&b.folder)).filter(|(at, _)| *at > s.at);
    let ready = |n: &&String| !s.drafts.iter().any(|d| alike(&d.name, n));
    let next = s.names.iter().find(ready);
    // Its last file is a design's that no look has passed as it is now.
    let looked = s.drafts.iter().map(|d| d.at).max().unwrap_or(0);
    let open = last.as_ref().filter(|(at, _)| *at > looked);
    let known = || s.names.iter().chain(all(b).map(|d| &d.name));
    let at_work = open.and_then(|(_, stem)| known().find(|n| slug(n) == *stem));
    let quiet = (f.turn.as_ref()).is_some_and(|t| {
        t.tools.is_empty() && t.tools_since > 0 && now_ms() > t.tools_since + THOUGHT
    });
    let (kind, name) = if let Some(said) = looks {
        let named = known().filter(|n| said.contains(&format!("{}.html", slug(n))));
        let named = named.max_by_key(|n| n.len());
        ("checking", named.or(at_work))
    } else if last.is_none() && !quiet && !b.folder.is_empty() {
        ("reading", None)
    } else if at_work.or(next).is_none() && open.is_none() && !s.drafts.is_empty() {
        ("checking", None)
    } else if at_work.is_some_and(|n| !ready(&n)) {
        ("improving", at_work)
    } else {
        let name = at_work.or(next);
        let round = b.round();
        let mut shown = (b.designs()).filter(|f| f.nth_round() == round && !f.url.is_empty());
        let again = shown.any(|f| name.map_or(s.names.is_empty(), |n| alike(&f.name, n)));
        (if again { "changing" } else { "drawing" }, name)
    };
    Some(json!({"kind": kind, "name": name}))
}

/// The newest thing in the folder a set is drawn in: when it changed (ms), and its name without
/// its extension.
fn newest(folder: &Path) -> Option<(u64, String)> {
    let at = |e: fs::DirEntry| {
        let at = e.metadata().ok()?.modified().ok()?;
        let at = at.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
        Some((at, e.path().file_stem()?.to_str()?.to_lowercase()))
    };
    fs::read_dir(folder).ok()?.flatten().filter_map(at).max()
}
