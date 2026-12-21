//! `brigadier mockup …` as the agents run it: the lead's tell and stop, the designers' section,
//! page, look, done and resolve.

use super::{files, gate, kept, lead, live, setup};
use crate::agent::refuse;
use crate::workers;
use brigadier_core::board::{self, Board};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

/// Flags that take a value.
const VALUES: [&str; 6] = [
    "--title",
    "--direction",
    "--level",
    "--feature",
    "--el",
    "--dir",
];
pub(super) const NONE: &str = "This chat has no Mockups board.";
const PLAN: &str = "Plan your page first: `brigadier mockup plan \"<section>\" \"<section>\" \"<section>\"…`, at least 3 sections, top to bottom. Then announce each with `brigadier mockup section \"<section>\"` and build just it.";
const UNSEEN: &str = "You haven't looked at your page since you last changed it. Run `brigadier mockup look` and read the picture it saves as a strict reviewer: layout, alignment, spacing, contrast, clipped or missing text, and components that don't look like the project's own. Fix every flaw, then run `brigadier mockup done`.";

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
        "build" if me == owner => super::build::chosen(data, &owner, rest),
        "start" | "stop" | "tell" | "add" | "round" | "drop" | "build" => {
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

/// The designer's sections, top to bottom: placeholders on its starter page at once.
fn plan(data: &Path, dir: &Path, me: &str, names: &[&str]) -> Result<String, String> {
    let names: Vec<String> = (names.iter().map(|n| n.trim()))
        .filter(|n| !n.is_empty())
        .map(String::from)
        .collect();
    if names.len() < 3 || names.len() > 12 {
        return Err(format!("{PLAN} At most 12."));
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
            (a.state, a.line) = ("working".into(), format!("Planned {n} sections"));
        }
        Ok(format!(
            "{n} sections show on your page. Announce the first with `brigadier mockup section \"{}\"`, then build it as the real, styled screen, from the theme and components your level has you use.",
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
        f.looked_at = None;
        if let Some(a) = b.agent_mut(me) {
            (a.state, a.line) = ("working".into(), format!("Drawing {name}"));
        }
        let said = format!(
            "Drawing {name} on the board: build it now with the real components your level has you use and its real content, in small, clean edits that each leave the page working, so the user watches it fill in."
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
    let b = my_board(&dir, me)?;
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
        if b.frame(&frame).map_or(b.level, |f| f.level) < 2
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

/// The render gate: the designer's page drew, and its picture is kept for the phone and the build.
fn finish(data: &Path, owner: &str, me: &str) -> Result<String, String> {
    let dir = core::session_dir(data, owner);
    let b = my_board(&dir, me)?;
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
    if f.url.is_empty() {
        return Err(
            "Show your page first: `brigadier mockup page <localhost address or .html file>`."
                .into(),
        );
    }
    if f.looked_at.is_none() {
        return Err(UNSEEN.into());
    }
    // Last: it stamps the page, so a refusal after it would want one more change.
    live::undrawn(&dir, me)?;
    let refused = |e: String| {
        let line = format!("Page refused: {}", e.trim_end_matches(['.', ' ']));
        let _ = as_agent(&dir, me, |b, _, _| {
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
    kept::keep_page(&dir, f);
    let ready = as_agent(&dir, me, |b, _, frame| {
        let f = b.frame_mut(frame).ok_or("Your frame is gone.")?;
        f.drawn += u32::from(f.step.is_some());
        (f.shot, f.step, f.error, f.good) = (Some(shot.clone()), None, None, true);
        // A change asked for while its picture was taken: it goes on drawing.
        if f.looked_at.is_none() {
            return Ok(false);
        }
        f.state = "ready".into();
        // Its page is done though its turn still ends: no cursor, no "drawing", nothing to stop.
        if let Some(a) = b.agent_mut(me) {
            (a.state, a.line) = ("idle".into(), "Ready".into());
        }
        super::designed(b);
        Ok(true)
    })?;
    if !ready {
        return Ok("A change to your page was asked for just now: its message comes to you. Make it, then `brigadier mockup look` and `brigadier mockup done`.".into());
    }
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
    what.map(str::trim)
        .filter(|w| !w.is_empty())
        .ok_or("Say what you changed.")?;
    let dir = core::session_dir(data, owner);
    // The lead too: a finding it was sent to fix, its builder gone.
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
        (pin.state, pin.fix) = ("done".into(), None);
        let kind = if pin.kind == "finding" {
            "Finding"
        } else {
            "Comment"
        };
        // Its last fix settles the builder at once, before its turn ends.
        let fixing = (b.pins.iter()).any(|p| p.kind == "finding" && p.state == "working");
        if let Some(a) = b.agent_mut(me) {
            a.line = format!("Resolved {} {n}", kind.to_lowercase());
            if a.role == "builder" && !fixing {
                a.state = "idle".into();
            }
        }
        super::build::reviewed(b);
        Ok(format!("{kind} {n} is marked done on the board."))
    })?;
    // A fixed finding changed the build: the Built frame's picture shows it now.
    let built = (b.pins.iter().find(|p| p.n == n && p.kind == "finding"))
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
