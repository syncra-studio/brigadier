//! `brigadier mockup …` as the agents run it: the lead's start and stop, the designers' section,
//! page, look, done and resolve.

use super::{designers, files, gate, live, setup};
use crate::agent::refuse;
use crate::workers;
use brigadier_core::board::{self, Board};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

/// Flags that take a value.
const VALUES: [&str; 5] = ["--title", "--direction", "--level", "--el", "--dir"];
const NAME_MAX: usize = 60;
pub(super) const NONE: &str = "This chat has no Mockups board.";
const PLAN: &str = "Plan your page first: `brigadier mockup plan \"<section>\" \"<section>\" \"<section>\"…`, at least 3 sections, top to bottom. Then announce each with `brigadier mockup section \"<section>\"` and draw just it, one edit per section.";

struct Args<'a> {
    words: Vec<&'a str>,
    values: Vec<(&'a str, &'a str)>,
}

impl Args<'_> {
    fn value(&self, k: &str) -> Option<&str> {
        self.values
            .iter()
            .rev()
            .find(|(f, _)| *f == k)
            .map(|(_, v)| *v)
    }

    fn all(&self, k: &str) -> Vec<&str> {
        self.values
            .iter()
            .filter(|(f, _)| *f == k)
            .map(|(_, v)| *v)
            .collect()
    }
}

fn parse(args: &[String]) -> Result<Args<'_>, String> {
    let mut out = Args {
        words: vec![],
        values: vec![],
    };
    let mut rest = args.iter().skip(1).map(String::as_str);
    while let Some(a) = rest.next() {
        if VALUES.contains(&a) {
            out.values
                .push((a, rest.next().ok_or_else(|| format!("{a} needs a value."))?));
        } else if a == "--json" {
        } else if a.starts_with("--") {
            return Err(format!(
                "`{a}` isn't an option of `brigadier mockup`. `brigadier mockup --help` shows its options."
            ));
        } else {
            out.words.push(a);
        }
    }
    Ok(out)
}

fn said(text: String) -> Value {
    json!({"ok": true, "text": text})
}

/// The session whose board it is: a worker's parent's, else its own.
fn owner_of(data: &Path, me: &str) -> String {
    workers::link(data, me).map_or_else(|| me.to_string(), |l| l.parent)
}

pub(crate) fn run(data: &Path, me: &str, args: &[String]) -> Value {
    if !crate::mods::mockups_on(data) {
        return refuse(super::OFF);
    }
    let a = match parse(args) {
        Ok(a) => a,
        Err(e) => return refuse(&e),
    };
    let owner = owner_of(data, me);
    let dir = core::session_dir(data, &owner);
    let verb = a.words.first().copied().unwrap_or("list");
    let rest = a.words.get(1).copied();
    let done = match verb {
        "list" => board::read(&dir)
            .map(|b| b.listing())
            .ok_or_else(|| NONE.into()),
        "start" if me == owner => start(data, &owner, rest, &a),
        "stop" if me == owner => super::ask::run(data, &owner, "stop", &json!({}))
            .map(|_| "Stopped the board's agents.".into())
            .map_err(|e| e.to_string()),
        "tell" if me == owner => match (rest, a.words.get(2).map(|w| w.trim())) {
            (Some(to), Some(words)) if !words.is_empty() => {
                super::talk::tell(data, &owner, to, words)
            }
            _ => Err("Say who and what: `brigadier mockup tell <frame|all> \"<words>\"`.".into()),
        },
        "add" if me == owner => add(data, &owner, rest),
        "drop" if me == owner => drop_frame(data, &owner, rest),
        "start" | "stop" | "tell" | "add" | "drop" => {
            Err("Only the chat the board is on runs it.".into())
        }
        "setup" => match core::load(data, me) {
            Ok(spec) => return setup::run(&spec.dir, Path::new(&spec.cwd), a.value("--dir")),
            Err(_) => Err("Could not load your session.".into()),
        },
        "building" => super::build::building(data, &owner, me, rest),
        "built" => super::build::built(data, &owner, me, rest),
        "finding" => super::build::finding(&dir, me, rest, a.value("--el")),
        "plan" => plan(data, &dir, me, &a.words[1..]),
        "section" => section(data, &owner, me, rest),
        "page" => page(data, &owner, me, rest),
        "look" => look(&dir, me, rest),
        "done" => finish(data, &owner, me),
        "resolve" => resolve(data, &owner, me, rest, a.words.get(2).copied()),
        other => Err(format!(
            "No `brigadier mockup {other}`. `brigadier mockup --help` lists them."
        )),
    };
    match done {
        Ok(text) => said(text),
        Err(e) => refuse(&e),
    }
}

/// The caller's agent and frame on the board.
pub(super) fn mine(b: &Board, me: &str) -> Result<(String, String), String> {
    (b.agent(me))
        .map(|a| (a.role.clone(), a.frame.clone()))
        .ok_or_else(|| "You aren't an agent on the Mockups board.".into())
}

/// Changes the board for its agent `me`: its role, its frame and the board.
fn as_agent<T>(
    dir: &Path,
    me: &str,
    change: impl FnOnce(&mut Board, &str, &str) -> Result<T, String>,
) -> Result<T, String> {
    board::update(dir, |b| {
        let (role, frame) = mine(b, me)?;
        change(b, &role, &frame)
    })
    .map(|(_, t)| t)
}

/// A direction's name and why, from "<name>|<why>".
fn direction(raw: &str) -> Result<(String, Option<String>), String> {
    let (name, why) = raw
        .split_once('|')
        .map_or((raw.trim(), ""), |(n, w)| (n.trim(), w.trim()));
    if name.is_empty() || name.chars().count() > NAME_MAX {
        return Err(format!(
            "Invalid direction {raw:?}. Use \"<name>|<why>\", the name 60 characters or fewer."
        ));
    }
    Ok((name.into(), (!why.is_empty()).then(|| why.into())))
}

/// The lead's `add "<name>|<why>"`: one more direction, beside the others, with its own designer.
fn add(data: &Path, owner: &str, raw: Option<&str>) -> Result<String, String> {
    let (name, why) = direction(raw.ok_or("Name it: `brigadier mockup add \"<name>|<why>\"`.")?)?;
    let dir = core::session_dir(data, owner);
    let (b, frame) = board::update(&dir, |b| {
        if !matches!(b.phase.as_str(), "designing" | "designed") {
            return Err("A direction is already picked on this board.".into());
        }
        if b.frames.iter().filter(|f| f.kind == "direction").count() >= 4 {
            return Err(
                "At most 4 directions: drop one first, `brigadier mockup drop <frame>`.".into(),
            );
        }
        b.phase = "designing".into();
        Ok(b.add_direction(&name, why, now_ms()))
    })?;
    live::open(data, owner);
    if let Err(e) = designers::start(data, owner, &b, &frame) {
        designers::unstarted(data, owner, &frame, &e);
        return Err(format!("{frame} · {name}: its designer didn't start: {e}"));
    }
    Ok(format!("{frame} · {name} is being drawn on the board."))
}

/// The lead's `drop <frame>`: the direction, its designer and its comments leave the board.
fn drop_frame(data: &Path, owner: &str, frame: Option<&str>) -> Result<String, String> {
    let frame = frame.ok_or("Name the frame: `brigadier mockup drop <frame>`.")?;
    let dir = core::session_dir(data, owner);
    let (_, (name, gone)) = board::update(&dir, |b| {
        let f = (b.frame(frame)).ok_or("No such frame: `brigadier mockup list` has them.")?;
        if f.kind != "direction" || b.picked.as_deref() == Some(frame) {
            return Err("Only a direction that isn't picked is dropped.".into());
        }
        let name = f.name.clone();
        let gone: Vec<String> = (b.agents.iter())
            .filter(|a| a.frame == frame)
            .map(|a| a.id.clone())
            .collect();
        b.frames.retain(|f| f.id != frame);
        b.agents.retain(|a| a.frame != frame);
        b.pins.retain(|p| p.frame != frame);
        super::designed(b);
        Ok((name, gone))
    })?;
    super::talk::stop(data, owner, &gone);
    Ok(format!("Dropped {frame} · {name} from the board."))
}

fn start(data: &Path, owner: &str, brief: Option<&str>, a: &Args) -> Result<String, String> {
    let brief = brief.map(str::trim).filter(|b| !b.is_empty()).ok_or("Pass the brief: `brigadier mockup start \"<brief>\" --title \"<screen>\" --direction \"<name>|<why>\"…`.")?;
    let title = a
        .value("--title")
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .ok_or("Pass --title \"<screen>\": what the board is for.")?;
    if title.chars().count() > NAME_MAX {
        return Err("--title is 60 characters or fewer.".into());
    }
    let level = match a.value("--level") {
        None => 0,
        Some(l) => l
            .trim()
            .parse::<u8>()
            .ok()
            .filter(|l| *l <= 2)
            .ok_or("--level is 0, 1 or 2.")?,
    };
    let mut directions: Vec<(String, Option<String>)> = Vec::new();
    for raw in a.all("--direction") {
        directions.push(direction(raw)?);
    }
    if directions.is_empty() {
        directions.push((title.into(), None));
    }
    if directions.len() > 4 {
        return Err("At most 4 directions.".into());
    }
    let dir = core::session_dir(data, owner);
    if board::read(&dir).is_some_and(|b| {
        b.agents
            .iter()
            .any(|a| matches!(a.state.as_str(), "working" | "idle"))
            && b.phase != "shipped"
    }) {
        return Err("A Mockups board is running in this chat: `brigadier mockup stop` stops its agents, then start again.".into());
    }
    let at = now_ms();
    let mut b = super::ask::new_board(owner, title, brief, level, at);
    let frames: Vec<String> = (directions.iter())
        .map(|(name, why)| b.add_direction(name, why.clone(), at))
        .collect();
    board::start(&dir, &b)?;
    // Behind the chat, from the first second.
    let tab = format!("t-{}", crate::control::new_cid());
    let _ = crate::tabs::run(
        data,
        &["tabs", owner, "open", &tab, "mockups", "--behind"].map(String::from),
    );
    super::card(data, owner, "live");
    live::open(data, owner);
    let mut lines = Vec::new();
    for (fid, (name, _)) in frames.iter().zip(&directions) {
        b = board::read(&dir).unwrap_or(b);
        match designers::start(data, owner, &b, fid) {
            Ok(wid) => lines.push(format!("- {fid} · {name}: designer {wid}")),
            Err(e) => {
                designers::unstarted(data, owner, fid, &e);
                lines.push(format!("- {fid} · {name}: its designer didn't start: {e}"));
            }
        }
    }
    Ok(format!(
        "Started the Mockups board \"{title}\" in a tab beside the user's chat:\n{}\nThe designers are the board's, not your workers: what they say shows in the user's chat, and you aren't woken for it. The user talks to you on the board too: `brigadier help mockup` says what to do with each ask. When the user picks a direction to build, you get the build as their message. End your turn.",
        lines.join("\n")
    ))
}

/// The designer's sections, top to bottom: placeholders on its starter page at once.
fn plan(data: &Path, dir: &Path, me: &str, names: &[&str]) -> Result<String, String> {
    let names: Vec<String> = (names.iter().map(|n| n.trim()))
        .filter(|n| !n.is_empty())
        .map(String::from)
        .collect();
    if names.len() < 3 || names.len() > 12 {
        return Err(format!("{PLAN} At most 12."));
    }
    let b = board::read(dir).ok_or(NONE)?;
    let (_, frame) = mine(&b, me)?;
    live::planned(data, dir, &b, &frame, &names);
    let n = names.len() as u32;
    as_agent(dir, me, |b, _, frame| {
        let f = b.frame_mut(frame).ok_or("Your frame is gone.")?;
        (f.of, f.drawn, f.step, f.at) = (Some(n), 0, None, now_ms());
        f.state = "drawing".into();
        if let Some(a) = b.agent_mut(me) {
            (a.state, a.line) = ("working".into(), format!("Planned {n} sections"));
        }
        Ok(format!(
            "{n} sections show on your page. Now, before you read any code, sketch the whole screen on it in one quick edit. Then `brigadier mockup section \"{}\"` and draw just it.",
            names[0]
        ))
    })
}

fn section(data: &Path, owner: &str, me: &str, name: Option<&str>) -> Result<String, String> {
    let name = name
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .ok_or("Name the section: `brigadier mockup section \"<section>\"`.")?;
    let dir = core::session_dir(data, owner);
    live::undrawn(&dir, me)?;
    let (frame, said) = as_agent(&dir, me, |b, _, frame| {
        let f = b.frame_mut(frame).ok_or("Your frame is gone.")?;
        if f.of.is_none() {
            return Err(PLAN.into());
        }
        let drawn = f.drawn + u32::from(f.step.is_some());
        (f.step, f.drawn, f.state) = (Some(name.into()), drawn, "drawing".into());
        f.of = f.of.map(|n| n.max(drawn + 1));
        if let Some(a) = b.agent_mut(me) {
            (a.state, a.line) = ("working".into(), format!("Drawing {name}"));
        }
        let said = format!(
            "Drawing {name} on the board: fill its box with its real words and rows now, then swap in the real components, one command per edit of 60 lines or fewer: the page stands still while you write."
        );
        Ok((frame.to_string(), said))
    })?;
    // The page as the last section left it.
    live::check(data, owner, &frame);
    Ok(said)
}

/// The page a designer draws: a localhost address, or an .html file copied into its frame's folder.
fn page(data: &Path, owner: &str, me: &str, src: Option<&str>) -> Result<String, String> {
    let src = src
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Pass the page: `brigadier mockup page <localhost address or .html file>`.")?;
    let dir = core::session_dir(data, owner);
    let b = board::read(&dir).ok_or(NONE)?;
    let (_, frame) = mine(&b, me)?;
    let at = now_ms();
    let (url, path) = if gate::loopback(src) {
        (src.to_string(), None)
    } else if src.contains("://") {
        return Err(format!("{src} isn't a localhost page."));
    } else {
        let spec = core::load(data, me).map_err(|_| "Could not load your session.")?;
        let page = PathBuf::from(&spec.cwd).join(src);
        let html = page
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm"));
        if !html || !page.is_file() {
            return Err(format!("No .html file at {}.", page.display()));
        }
        if b.level < 2
            && let Some(app) = setup::app(&spec.dir, Path::new(&spec.cwd))
        {
            return Err(gate::standalone(&app));
        }
        let to = board::dir(&dir).join(&frame);
        (fs::create_dir_all(&to).and_then(|_| fs::copy(&page, to.join("page.html"))))
            .and_then(|_| files::copy_assets(&page, &to))
            .map_err(|e| format!("Could not copy {}: {e}", page.display()))?;
        (
            format!("mockup://{owner}/{frame}/page?{at}"),
            Some(to.join("page.html").to_string_lossy().into_owned()),
        )
    };
    as_agent(&dir, me, |b, _, frame| {
        let f = b.frame_mut(frame).ok_or("Your frame is gone.")?;
        (f.url, f.path, f.at) = (url.clone(), path.clone(), at);
        if f.state != "ready" {
            f.state = "drawing".into();
        }
        if let Some(a) = b.agent_mut(me) {
            (a.state, a.line) = ("working".into(), "Page is up".into());
        }
        Ok(format!(
            "Your page shows in frame {frame}. Announce each section as you draw it, then `brigadier mockup done`."
        ))
    })
}

/// A frame's picture, or a localhost page's, as the user sees it: its file, to read.
fn look(dir: &Path, me: &str, what: Option<&str>) -> Result<String, String> {
    let b = board::read(dir).ok_or(NONE)?;
    // The lead, with no frame of its own, names one.
    let own = match (mine(&b, me), what) {
        (Ok((_, own)), _) => own,
        (Err(_), Some(_)) => String::new(),
        (Err(_), None) => return Err("Name the frame: `brigadier mockup look <frame>`.".into()),
    };
    let built = || {
        b.frames
            .iter()
            .rev()
            .find(|f| f.kind == "built")
            .map(|f| f.id.clone())
    };
    let fid = match what.map(str::trim) {
        None | Some("") => Some(own.clone()),
        Some("built") => Some(built().ok_or("Nothing is built yet.")?),
        Some(u) if gate::loopback(u) => None,
        Some(id) => Some(
            b.frame(id)
                .map(|f| f.id.clone())
                .ok_or_else(|| format!("No frame {id}: `brigadier mockup list` has them."))?,
        ),
    };
    let (url, mobile, name) = match &fid {
        Some(id) => {
            let f = b.frame(id).ok_or("That frame is gone.")?;
            (f.url.clone(), f.w < 600.0, f.id.clone())
        }
        None => (what.unwrap_or("").trim().to_string(), false, "page".into()),
    };
    if url.is_empty() {
        return Err("That frame has no page yet.".into());
    }
    let mine = (fid.as_deref() == Some(own.as_str())).then_some(own.as_str());
    let (png, warnings) = live::capture(dir, me, mine, &url, mobile)
        .map_err(|e| format!("{url} couldn't be seen: {e}"))?;
    let to = board::dir(dir).join("looks");
    let file = to.join(format!("{name}.png"));
    fs::create_dir_all(&to)
        .and_then(|_| core::write_atomic(&file, &png))
        .map_err(|e| format!("Could not save its picture: {e}"))?;
    if let Some(id) = &fid {
        let _ = board::update(dir, |b| {
            if let Some(f) = b.frame_mut(id) {
                f.looked_at = Some(now_ms());
                f.error = f.error.take().filter(|_| mine.is_none());
            }
            Ok(())
        });
    }
    let warn = if warnings.is_empty() {
        String::new()
    } else {
        format!(" Its console: {}", warnings.join("; "))
    };
    Ok(format!("Its picture: {}. Read it.{warn}", file.display()))
}

/// The render gate: the designer's page drew, and its picture is kept for the phone and the build.
fn finish(data: &Path, owner: &str, me: &str) -> Result<String, String> {
    let dir = core::session_dir(data, owner);
    let b = board::read(&dir).ok_or(NONE)?;
    let (_, frame) = mine(&b, me)?;
    let f = b.frame(&frame).ok_or("Your frame is gone.")?;
    let drawn = f.drawn + u32::from(f.step.is_some());
    match f.of {
        Some(of) if of >= 3 && drawn >= of => {}
        Some(of) if of >= 3 => {
            return Err(format!("You announced {drawn} of {of} sections. {PLAN}"));
        }
        _ => return Err(format!("A whole page in one step is refused. {PLAN}")),
    }
    live::undrawn(&dir, me)?;
    if f.url.is_empty() {
        return Err(
            "Show your page first: `brigadier mockup page <localhost address or .html file>`."
                .into(),
        );
    }
    let refused = |e: String| {
        let line = format!("Page refused: {}", e.trim_end_matches(['.', ' ']));
        let _ = board::update(&dir, |b| {
            if let Some(a) = b.agent_mut(me) {
                a.line = line.clone();
            }
            Ok(())
        });
        format!(
            "{} ({}) was refused: {e}. Fix it and run `brigadier mockup done` again.",
            f.name, f.url
        )
    };
    let (png, warnings) = gate::capture(&f.url, f.w < 600.0).map_err(refused)?;
    let (shot, file) = keep(&dir, owner, &frame, &png)?;
    as_agent(&dir, me, |b, _, frame| {
        let f = b.frame_mut(frame).ok_or("Your frame is gone.")?;
        f.drawn += u32::from(f.step.is_some());
        (f.state, f.shot, f.step, f.error) = ("ready".into(), Some(shot.clone()), None, None);
        if let Some(a) = b.agent_mut(me) {
            a.line = "Ready".into();
        }
        super::designed(b);
        Ok(())
    })?;
    let warn = if warnings.is_empty() {
        String::new()
    } else {
        format!(" Its console: {}", warnings.join("; "))
    };
    Ok(format!(
        "Frame {frame} is ready on the board. Its picture: {}.{warn}",
        file.display()
    ))
}

/// A frame's picture kept as the session's attachment, for the phone and the reviewer: its address and file.
pub(super) fn keep(
    dir: &Path,
    owner: &str,
    frame: &str,
    png: &[u8],
) -> Result<(String, PathBuf), String> {
    let att = format!("board-{frame}");
    let file = dir
        .join("attachments")
        .join(&att)
        .join(format!("{frame}.png"));
    (file.parent().map_or(Ok(()), fs::create_dir_all))
        .and_then(|_| core::write_atomic(&file, png))
        .map_err(|e| format!("Could not save its picture: {e}"))?;
    Ok((format!("/attachment/{owner}/{att}?v={}", now_ms()), file))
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
    let what = what
        .map(str::trim)
        .filter(|w| !w.is_empty())
        .ok_or("Say what you changed.")?;
    let dir = core::session_dir(data, owner);
    let (said, builder) = as_agent(&dir, me, |b, role, _| {
        let pin = b
            .pins
            .iter_mut()
            .find(|p| p.n == n)
            .ok_or_else(|| format!("No pin {n}."))?;
        pin.state = "done".into();
        let kind = if pin.kind == "finding" {
            "Finding"
        } else {
            "Comment"
        };
        // The builder isn't the board's worker, so no turn's end settles it: its last fix does.
        let fixing = (b.pins.iter()).any(|p| p.kind == "finding" && p.state == "working");
        if let Some(a) = b.agent_mut(me) {
            a.line = format!("Resolved {} {n}", kind.to_lowercase());
            if a.role == "builder" && !fixing {
                a.state = "idle".into();
            }
        }
        super::build::reviewed(b);
        let builder = b.agent(me).filter(|_| role == "builder").cloned();
        Ok((
            format!("{kind} {n} is marked done on the board."),
            builder.map(|a| (a, format!("{kind} {n}: {what}"))),
        ))
    })?;
    // A designer's closing line says it as its turn ends; the builder's turn isn't the board's.
    if let Some((a, line)) = builder.filter(|_| me != owner) {
        super::line(data, owner, &a, &line);
    }
    Ok(said)
}
