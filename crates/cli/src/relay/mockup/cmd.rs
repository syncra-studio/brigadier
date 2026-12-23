//! `brigadier mockup …` as the agents run it: the lead's tell and stop, the designers' section,
//! page, look, done and resolve.

use super::{build, files, gate, kept, lead, live, plain, setup};
use crate::agent::refuse;
use crate::workers;
use brigadier_core::board::{self, Board};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

/// Flags that take a value.
const VALUES: [&str; 5] = ["--title", "--direction", "--level", "--feature", "--dir"];
pub(super) const NONE: &str = "This chat has no Mockups board.";

pub(super) struct Args<'a> {
    words: Vec<&'a str>,
    values: Vec<(&'a str, &'a str)>,
    flags: Vec<&'a str>,
}

impl Args<'_> {
    pub(super) fn has(&self, k: &str) -> bool {
        self.flags.contains(&k)
    }

    pub(super) fn value(&self, k: &str) -> Option<&str> {
        self.values
            .iter()
            .rev()
            .find(|(f, _)| *f == k)
            .map(|(_, v)| *v)
    }

    pub(super) fn all(&self, k: &str) -> Vec<&str> {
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
        flags: vec![],
    };
    let mut rest = args.iter().skip(1).map(String::as_str);
    while let Some(a) = rest.next() {
        if VALUES.contains(&a) {
            out.values
                .push((a, rest.next().ok_or_else(|| format!("{a} needs a value."))?));
        } else if a == "--replace" {
            out.flags.push(a);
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
        "start" if me == owner => lead::start(data, &owner, rest, &a),
        "stop" if me == owner => lead::halt(data, &owner, &a),
        "tell" if me == owner => match (rest, a.words.get(2).map(|w| w.trim())) {
            (Some(to), Some(words)) if !words.is_empty() => {
                super::talk::tell(data, &owner, to, words, &a)
            }
            _ => Err(
                "Say who and what: `brigadier mockup tell <frame|drawing|latest|all> \"<words>\"`."
                    .into(),
            ),
        },
        "add" if me == owner => lead::add(data, &owner, rest, a.words.get(2).copied(), &a),
        "round" if me == owner => lead::round(data, &owner, rest, &a),
        "drop" if me == owner => lead::drop_frames(data, &owner, &a.words[1..], &a),
        "build" if me == owner => match rest {
            Some(design) => build::start(data, &owner, design, build::By::Chat),
            None => Err("Name the design: `brigadier mockup build <its frame or name>`.".into()),
        },
        "start" | "stop" | "tell" | "add" | "round" | "drop" | "build" => {
            Err("Only the chat the board is on runs it.".into())
        }
        "setup" => match core::load(data, me) {
            Ok(spec) => return setup::run(&spec.dir, Path::new(&spec.cwd), a.value("--dir")),
            Err(_) => Err("Could not load your session.".into()),
        },
        "building" | "built" => build::shown(data, &owner, me, rest, verb == "built"),
        "plan" => plan(data, &dir, me, &a.words[1..]),
        "section" => section(data, &owner, me, rest),
        "page" => page(data, &owner, me, rest),
        "look" => look(data, &dir, me, rest),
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

/// The board with the caller's own feature on top.
fn my_board(dir: &Path, me: &str) -> Result<Board, String> {
    board::read_on(dir, |b| b.agent(me).is_some()).ok_or_else(|| NONE.into())
}

/// The caller's agent and frame on the board.
pub(super) fn mine(b: &Board, me: &str) -> Result<(String, String), String> {
    (b.agent(me))
        .map(|a| (a.role.clone(), a.frame.clone()))
        .ok_or_else(|| "You aren't an agent on the Mockups board.".into())
}

/// The id of the frame named by its id or its name.
pub(super) fn frame_id(b: &Board, named: &str) -> Result<String, String> {
    (b.find_frame(named))
        .map(|f| f.id.clone())
        .ok_or_else(|| format!("No frame {named}: `brigadier mockup list` has them."))
}

/// Changes its agent `me`'s feature: its role, its frame and the feature.
fn as_agent<T>(
    dir: &Path,
    me: &str,
    change: impl FnOnce(&mut Board, &str, &str) -> Result<T, String>,
) -> Result<T, String> {
    let on = |b: &Board| b.agent(me).is_some();
    let changed = board::update_on(dir, on, |b| {
        let (role, frame) = mine(b, me)?;
        change(b, &role, &frame)
    });
    changed.map(|(_, t)| t)
}

/// Optional section plan kept for compatibility; no longer required before `done`.
fn plan(data: &Path, dir: &Path, me: &str, names: &[&str]) -> Result<String, String> {
    let names: Vec<String> = (names.iter().map(|n| n.trim()))
        .filter(|n| !n.is_empty())
        .map(String::from)
        .collect();
    if names.is_empty() || names.len() > 12 {
        return Err("Pass 1 to 12 section names, or skip `plan` and draw directly.".into());
    }
    let b = my_board(dir, me)?;
    let (_, frame) = mine(&b, me)?;
    live::planned(data, dir, &b, &frame, &names);
    let n = names.len() as u32;
    as_agent(dir, me, |b, _, frame| {
        let f = b.frame_mut(frame).ok_or("Your frame is gone.")?;
        (f.of, f.drawn, f.step, f.at) = (Some(n), 0, None, now_ms());
        (f.state, f.looked_at) = ("drawing".into(), None);
        if let Some(a) = b.agent_mut(me) {
            (a.state, a.line) = ("working".into(), "Drawing".into());
        }
        Ok(format!(
            "Planned {n} sections. Draw your page, then run `brigadier mockup done`."
        ))
    })
}

fn section(data: &Path, owner: &str, me: &str, name: Option<&str>) -> Result<String, String> {
    let name = name
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .ok_or("Name the section: `brigadier mockup section \"<section>\"`.")?;
    let dir = core::session_dir(data, owner);
    let (frame, said) = as_agent(&dir, me, |b, _, frame| {
        let f = b.frame_mut(frame).ok_or("Your frame is gone.")?;
        let drawn = f.drawn + u32::from(f.step.is_some());
        (f.step, f.drawn, f.state) = (Some(name.into()), drawn, "drawing".into());
        f.of = f.of.map(|n| n.max(drawn + 1));
        if let Some(a) = b.agent_mut(me) {
            (a.state, a.line) = ("working".into(), "Drawing".into());
        }
        Ok((
            frame.to_string(),
            format!("Drawing {name}. Finish with `brigadier mockup done`."),
        ))
    })?;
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
    let b = my_board(&dir, me)?;
    let (_, frame) = mine(&b, me)?;
    let at = now_ms();
    let (url, path, server) = if gate::loopback(src) {
        (
            src.to_string(),
            None,
            super::plain::remember(data, owner, me, src),
        )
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
        if b.frame(&frame).map_or(b.level, |f| f.level) < 2
            && let Some(app) = setup::app(&spec.dir, Path::new(&spec.cwd))
        {
            return Err(gate::standalone(&app));
        }
        let to = board::dir(&dir).join(&frame);
        files::install_page(&page, &to)
            .map_err(|e| format!("Could not copy {}: {e}", page.display()))?;
        (
            format!("mockup://{owner}/{frame}/page"),
            Some(to.join("page.html").to_string_lossy().into_owned()),
            None,
        )
    };
    as_agent(&dir, me, |b, _, frame| {
        let f = b.frame_mut(frame).ok_or("Your frame is gone.")?;
        (f.url, f.path, f.server, f.at) = (url.clone(), path.clone(), server.clone(), at);
        if f.state != "ready" {
            f.state = "drawing".into();
        }
        if let Some(a) = b.agent_mut(me) {
            (a.state, a.line) = ("working".into(), "Drawing".into());
        }
        Ok(format!(
            "Your page shows in frame {frame}. Run `brigadier mockup done` when it's ready."
        ))
    })
}

/// A frame's picture, or a localhost page's, as the user sees it: its file, to read.
fn look(data: &Path, dir: &Path, me: &str, what: Option<&str>) -> Result<String, String> {
    let b = my_board(dir, me)?;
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
        Some(named) => Some(frame_id(&b, named)?),
    };
    let (url, mobile, name) = match &fid {
        Some(id) => {
            // Its server, let go with a built board, back for the look.
            let _ = plain::wake(data, &b.session, id, false);
            live::sync(dir, &b.session, id);
            let b = my_board(dir, me)?;
            let f = b.find_frame(id).ok_or("That frame is gone.")?;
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
        let on = |b: &Board| b.has(id);
        let _ = board::update_on(dir, on, |b| {
            // Only its own designer's look counts for `done`.
            if let Some(f) = b.frame_mut(id).filter(|_| mine.is_some()) {
                (f.looked_at, f.error) = (Some(now_ms()), None);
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

/// The render gate: checks the page is neither broken nor blank, keeps its picture and saves it
/// as the newest version, then notifies the lead once in one line.
fn finish(data: &Path, owner: &str, me: &str) -> Result<String, String> {
    let dir = core::session_dir(data, owner);
    let b = my_board(&dir, me)?;
    let (_, frame) = mine(&b, me)?;
    let _ = plain::wake(data, owner, &frame, false);
    live::sync(&dir, owner, &frame);
    let b = my_board(&dir, me)?;
    let f = b.frame(&frame).ok_or("Your frame is gone.")?;
    if f.url.is_empty() {
        return Err(
            "Show your page first: `brigadier mockup page <localhost address or .html file>`."
                .into(),
        );
    }
    let refused = |e: String| {
        format!(
            "{} ({}) was refused: {e}. Fix it and run `brigadier mockup done` again.",
            f.name, f.url
        )
    };
    let (png, warnings) = gate::ready(&f.url, f.w < 600.0, f.path.as_deref()).map_err(refused)?;
    let server = gate::loopback(&f.url)
        .then(|| super::plain::remember(data, owner, me, &f.url))
        .flatten();
    let (shot, file) = keep(&dir, owner, &frame, &png)?;
    let saved_ver = kept::keep_page(data, owner, &b, f, Some(&png));
    let (title, name, ver, at) = as_agent(&dir, me, |b, _, frame| {
        let title = b.title.clone();
        let f = b.frame_mut(frame).ok_or("Your frame is gone.")?;
        let name = f.name.clone();
        f.drawn = f.drawn.max(1);
        (f.shot, f.step, f.error, f.good) = (Some(shot.clone()), None, None, true);
        if let Some(s) = server.clone() {
            f.server = Some(s);
        }
        if let Some(v) = saved_ver {
            (f.versions, f.version) = (v, v);
        }
        f.state = "ready".into();
        f.at = now_ms();
        let (ver, at) = (f.versions, f.at);
        if let Some(a) = b.agent_mut(me) {
            (a.state, a.line) = ("idle".into(), "Ready".into());
        }
        super::designed(b);
        Ok((title, name, ver, at))
    })?;
    super::notify_ready(data, owner, &title, &frame, &name, ver, at);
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

/// A frame's picture kept as the session's attachment, for the phone: its address and file.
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
        let more = (b.pins.iter()).any(|p| p.frame == frame && p.state == "open");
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
        && let Ok((shot, _)) = keep(&dir, owner, &f.id, &png)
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
