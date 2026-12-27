//! `brigadier mockup …` as the agents run it: the chat's draw, continue and build, its drawing worker's look,
//! its builder's building and built.

use super::build::By;
use super::{designers, gate, pages, plain, words};
use crate::agent::form::{listed, taught};
use crate::agent::refuse;
use crate::workers;
use brigadier_core::board::{self, Board};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::fs;
use std::path::Path;

/// Flags that take a value.
pub(crate) const VALUES: &[&str] = &[
    "--level", "--count", "--design", "--screen", "--dir", "--width", "--click", "--type",
    "--press",
];
pub(super) const NONE: &str = "This chat has no mockups.";

pub(super) struct Args<'a> {
    words: Vec<&'a str>,
    values: Vec<(&'a str, &'a str)>,
}

impl Args<'_> {
    pub(super) fn value(&self, k: &str) -> Option<&str> {
        self.all(k).pop()
    }

    pub(super) fn all(&self, k: &str) -> Vec<&str> {
        self.values
            .iter()
            .filter(|(f, _)| *f == k)
            .map(|(_, v)| *v)
            .collect()
    }

    /// How an agent's look for itself is taken: at a width of its own, else `wide`, after its clicks
    /// and keys in their order. None: it's the plain look.
    fn tried(&self, wide: f64) -> Result<Option<Value>, String> {
        let steps: Vec<Value> = (self.values.iter())
            .filter(|(f, _)| matches!(*f, "--click" | "--type" | "--press"))
            .map(|(f, v)| json!({"do": f.trim_start_matches('-'), "with": v}))
            .collect();
        let width = match self.value("--width") {
            Some(w) => Some(
                (w.trim_end_matches("px").parse::<u32>().ok())
                    .filter(|w| (200..=4096).contains(w))
                    .ok_or("--width is CSS pixels, from 200 to 4096.")?,
            ),
            None => None,
        };
        let plain = steps.is_empty() && width.is_none();
        let width = width.map_or(wide, f64::from);
        Ok((!plain).then(|| json!({"width": width, "steps": steps})))
    }
}

fn parse<'a>(args: &'a [String], guide: &str) -> Result<Args<'a>, String> {
    let mut out = Args {
        words: vec![],
        values: vec![],
    };
    let mut rest = args.iter().skip(1).map(String::as_str);
    while let Some(a) = rest.next() {
        if VALUES.contains(&a) {
            let why = format!("{a} needs a value.");
            let v = rest.next().ok_or_else(|| taught(&why, guide, args))?;
            out.values.push((a, v));
        } else if a == "--json" {
        } else if a.starts_with("--") && !a.contains(char::is_whitespace) {
            let why = format!("`brigadier mockup` doesn't take `{a}`.");
            return Err(taught(&why, guide, args));
        } else {
            out.words.push(a.trim());
        }
    }
    Ok(out)
}

/// The session whose board it is: a worker's parent's, else its own.
fn owner_of(data: &Path, me: &str) -> String {
    workers::link(data, me).map_or_else(|| me.to_string(), |l| l.parent)
}

pub(crate) fn run(data: &Path, me: &str, args: &[String]) -> Value {
    if !crate::mods::mockups_on(data) {
        return refuse(super::OFF);
    }
    let owner = owner_of(data, me);
    let guide = if me == owner {
        super::HELP
    } else {
        words::WORKER
    };
    let a = match parse(args, guide) {
        Ok(a) => a,
        Err(e) => return refuse(&e),
    };
    let dir = core::session_dir(data, &owner);
    let verb = a.words.first().copied().unwrap_or("list");
    let rest = a.words.get(1).copied().filter(|w| !w.is_empty());
    let more = a.words.get(2).copied().filter(|w| !w.is_empty());
    let page = || {
        rest.ok_or_else(|| {
            format!("Pass the page: `brigadier mockup {verb} <folder or .html file>`.")
        })
    };
    let done = match verb {
        "list" => board::read(&dir)
            .map(|b| b.listing())
            .ok_or_else(|| NONE.into()),
        "draw" if me == owner => match (rest, more) {
            (Some(to), Some(said)) => designers::draw(data, &owner, to, said, &a),
            _ => Err("Say what and how: `brigadier mockup draw \"<set or design>\" \"<the user's words, whole>\"`.".into()),
        },
        "build" if me == owner => match rest {
            Some(design) => super::build::start(data, &owner, design, By::Chat),
            None => Err("Name the design: `brigadier mockup build <design>`.".into()),
        },
        "continue" if me == owner => match rest {
            Some(set) => super::go_on::go_on(data, &owner, set, By::Chat, || ()),
            None => Err("Name the set: `brigadier mockup continue \"<set>\"`.".into()),
        },
        "draw" | "build" | "continue" => Err("Only the chat the mockups are in runs it.".into()),
        // `show`: a worker briefed before a look did all of it.
        "look" | "show" => page().and_then(|p| look(data, &owner, me, p, &a)),
        "building" | "built" => super::build::shown(data, &owner, me, rest, verb == "built"),
        "resolve" => resolve(data, &owner, me, rest, more),
        other if me != owner => Err(taught(&format!("There's no `{other}`."), guide, args)),
        other => Err(listed(
            &format!("There's no `{other}`."),
            super::HELP,
            "mockup",
        )),
    };
    match done {
        Ok(text) => json!({"ok": true, "text": text}),
        Err(e) => refuse(&e),
    }
}

/// The caller's agent and frame on the board.
pub(super) fn mine(b: &Board, me: &str) -> Result<(String, String), String> {
    (b.agent(me))
        .map(|a| (a.role.clone(), a.frame.clone()))
        .ok_or_else(|| "You aren't an agent of this chat's mockups.".into())
}

/// The id of the frame named by its id or its name, unless it's a design that is still drawn.
pub(super) fn frame_id(b: &Board, named: &str) -> Result<String, String> {
    let f = (b.find_frame(named))
        .ok_or_else(|| format!("No design {named}: `brigadier mockup list` has them."))?;
    match f.kind == "direction" && f.state == "drawing" {
        true => Err(format!(
            "{} is still being drawn: run this again once its round is ready.",
            f.called()
        )),
        false => Ok(f.id.clone()),
    }
}

/// `--design "<name>|<angle>"`, each.
pub(super) fn named<'a>(a: &'a Args) -> Vec<(&'a str, &'a str)> {
    let two = |d: &'a str| {
        let (name, why) = d.split_once('|').unwrap_or((d, ""));
        (name.trim(), why.trim())
    };
    a.all("--design").into_iter().map(two).collect()
}

/// A page being drawn, checked with a picture of each design; or the picture of a design shown, of
/// the `built` screen or of a local page, as the user sees it.
fn look(data: &Path, owner: &str, me: &str, what: &str, a: &Args) -> Result<String, String> {
    let dir = core::session_dir(data, owner);
    let b = board::read(&dir);
    let built = || {
        let mut built = b.iter().flat_map(Board::all).flat_map(|b| &b.frames);
        built.rfind(|f| f.kind == "built")
    };
    let shown = match what {
        "built" => Some(built().ok_or("Nothing is built yet.")?),
        _ => b.as_ref().and_then(|b| b.find_frame(what)),
    };
    let (url, phone, name) = match shown {
        Some(f) => {
            // Its server, ended since, back for the look.
            let _ = plain::wake(data, owner, &f.id, plain::Start::WithFull);
            let b = board::read(&dir).ok_or(NONE)?;
            let f = b.find_frame(&f.id).ok_or("That design is gone.")?;
            (f.url.clone(), f.w < 600.0, f.id.clone())
        }
        None if gate::loopback(what) => (what.into(), false, "page".into()),
        None => {
            return match a.tried(pages::wide(data, owner, me, what))? {
                Some(how) => pages::peek(data, owner, me, what, &how),
                None => pages::look(data, owner, me, what),
            };
        }
    };
    if url.is_empty() {
        return Err("It has no page yet.".into());
    }
    let how = a.tried(if phone { 393.0 } else { 1440.0 })?;
    let taken = match &how {
        Some(how) => gate::capture_as(&url, how),
        None => gate::capture(&url, phone),
    };
    let (png, warnings) = taken.map_err(|e| format!("{url}: {e}"))?;
    let to = board::dir(&dir).join("looks");
    let file = to.join(format!("{name}.png"));
    fs::create_dir_all(&to)
        .and_then(|_| core::write_atomic(&file, &png))
        .map_err(|e| format!("Could not save its picture: {e}"))?;
    let warn = match warnings.is_empty() {
        true => String::new(),
        false => format!(" Its console: {}", warnings.join("; ")),
    };
    Ok(format!("Its picture: {}. Read it.{warn}", file.display()))
}

/// A frame's picture kept as the session's attachment `att`: its address.
pub(super) fn keep(
    dir: &Path,
    owner: &str,
    att: &str,
    frame: &str,
    png: &[u8],
) -> Result<String, String> {
    let file = (dir.join("attachments").join(att)).join(format!("{frame}.png"));
    (file.parent().map_or(Ok(()), fs::create_dir_all))
        .and_then(|_| core::write_atomic(&file, png))
        .map_err(|e| format!("Could not save its picture: {e}"))?;
    Ok(format!("/attachment/{owner}/{att}?v={}", now_ms()))
}

/// A design's picture, and its small copy where one could be made: an attachment serves one file.
pub(super) fn keep_both(
    dir: &Path,
    owner: &str,
    att: &str,
    frame: &str,
    png: &[u8],
) -> Result<(String, Option<String>), String> {
    let shot = keep(dir, owner, att, frame, png)?;
    let (all, name) = (dir.join("attachments"), format!("{frame}.png"));
    let small = format!("{att}-small");
    let made = fs::create_dir_all(all.join(&small)).and_then(|_| {
        core::images::small(&all.join(att).join(&name), &all.join(&small).join(&name))
    });
    let small = made
        .is_ok()
        .then(|| format!("/attachment/{owner}/{small}?v={}", now_ms()));
    Ok((shot, small))
}

fn resolve(
    data: &Path,
    owner: &str,
    me: &str,
    n: Option<&str>,
    what: Option<&str>,
) -> Result<String, String> {
    let n: u32 = n
        .and_then(|n| n.trim().trim_start_matches('#').parse().ok())
        .ok_or("Pass the pin's number: `brigadier mockup resolve <n> \"<what you changed>\"`.")?;
    what.map(str::trim)
        .filter(|w| !w.is_empty())
        .ok_or("Say what you changed.")?;
    let dir = core::session_dir(data, owner);
    // The lead too: a comment it was sent, its builder gone.
    let on = |b: &Board| b.pins.iter().any(|p| p.n == n);
    let (b, said) = board::update_on(&dir, on, |b| {
        if me != owner {
            mine(b, me)?;
        }
        let pin = b
            .pins
            .iter_mut()
            .find(|p| p.n == n)
            .ok_or_else(|| format!("No pin {n}."))?;
        pin.state = "done".into();
        let frame = pin.frame.clone();
        if let Some(f) = b.frame_mut(&frame) {
            f.at = now_ms();
        }
        // Its last comment settles the builder at once, before its turn ends.
        let more = (b.pins.iter()).any(|p| p.frame == frame && p.state != "done");
        if let Some(a) = b.agent_mut(me) {
            if a.role == "builder" && !more {
                (a.state, a.line) = ("idle".into(), "Built".into());
            } else {
                a.line = if a.role == "builder" {
                    "Building"
                } else {
                    "Drawing"
                }
                .into();
            }
        }
        Ok(format!("Comment {n} is marked done on the board."))
    })?;
    // It changed the build: the Built frame's picture shows it now.
    let built = (b.pins.iter().find(|p| p.n == n))
        .and_then(|p| b.frame(&p.frame))
        .filter(|f| f.kind == "built" && !f.url.is_empty());
    if let Some(f) = built
        && let Ok((png, _)) = gate::capture(&f.url, f.w < 600.0)
        && let Ok(shot) = keep(&dir, owner, &format!("board-{}", f.id), &f.id, &png)
    {
        let _ = board::update_on(
            &dir,
            |b| b.has(&f.id),
            |b| {
                if let Some(f) = b.frame_mut(&f.id) {
                    f.shot = Some(shot);
                }
                Ok(())
            },
        );
    }
    Ok(said)
}
