//! Build: one path, for the app's Build and the chat's `brigadier mockup build` alike. The design is
//! marked and its Built frame put beside it under the board's lock, then its builder starts here:
//! the chat's agent starts none, and its frame says why when it didn't start.

use super::{cmd, designers, gate, old, plain, stop, talk};
use crate::overnight::png;
use brigadier_core::board::{self, Board, Frame, GAP};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use std::fs;
use std::path::Path;

/// How long a Built frame waits for its builder to join: past it, the start was lost with the
/// daemon that made it.
const JOINS_MS: u64 = 60_000;
const GONE: &str = "That design is gone.";
const OVER: &str = "The user switched this build to another mockup: yours is over. Change nothing more and end your turn.";
const STOPPED: &str =
    "The user stopped the build. End your turn now: the board starts it again when they continue.";

/// Who asked for the build.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum By {
    Click,
    Chat,
}

/// What a build of a design comes to, decided under the board's lock.
enum Next {
    /// It's built or being built: nothing changes. Why, for whoever asked.
    Same(String),
    /// Its builder goes on, its Built frame having been in `state`.
    GoOn { wid: String, state: String },
    /// A new builder for `built`; the design built before, on a change of mind, and its builders:
    /// those whose work goes, and those only stopped, their finished build kept.
    Begin {
        built: String,
        was: Option<String>,
        undo: Vec<String>,
        halt: Vec<String>,
    },
}

/// Builds `design`, a frame's id or name: marks it and starts its builder, or has the one it had go
/// on where it stopped, failed or the design changed since. Again while it builds changes nothing.
/// Gives what the chat reads.
pub(super) fn start(data: &Path, owner: &str, design: &str, by: By) -> Result<String, String> {
    let dir = core::session_dir(data, owner);
    let (b, (id, next)) = board::update(&dir, |b| {
        let mut id = cmd::frame_id(b, design)?;
        // The feature worked on from now.
        b.bring(|b| b.has(&id));
        if b.frame(&id).is_some_and(|f| f.kind == "built") {
            id = b.picked.clone().ok_or(GONE)?;
        }
        let next = mark(data, b, &id, now_ms())?;
        Ok((id, next))
    })?;
    let mut f = b.frame(&id).ok_or(GONE)?.clone();
    let (data, owner, name) = (data.to_path_buf(), owner.to_string(), f.name.clone());
    // One from before packed pages is built from its page; without one, from its picture.
    let renew = move |f: &mut Frame, data: &Path, owner: &str| {
        if let Ok(true) = old::renew(data, owner, &f.id)
            && let Some(now) = board::read_on(&core::session_dir(data, owner), |b| b.has(&f.id))
                .and_then(|b| b.frame(&f.id).cloned())
        {
            *f = now;
        }
    };
    let go = move || match next {
        Next::Same(said) => Ok(said),
        Next::GoOn { wid, state } => {
            renew(&mut f, &data, &owner);
            let now = sources(&dir, &f);
            let words = format!("{}\nThe design now: {now}", talk::go_on(&state));
            talk::steer_as(&data, Some(&owner), &[wid], &words);
            Ok(format!(
                "The builder of \"{name}\" goes on with it. Start none yourself."
            ))
        }
        Next::Begin {
            built,
            was,
            undo,
            mut halt,
        } => {
            // A name in a question is the newest design's called so.
            if by == By::Click && b.design(&name, 0).is_some_and(|d| d.id == f.id) {
                answer(&data, &owner, &b, &name);
            }
            // One back at work on its finished build: the board needn't know.
            if !halt.is_empty() {
                let all = brigadier_frames::procs::all();
                halt.retain(|w| crate::workers::at_work(&data, w, &all));
                stop::stop(&data, &owner, &halt);
            }
            if !undo.is_empty() {
                let (data, owner) = (data.clone(), owner.clone());
                std::thread::spawn(move || {
                    if let Err(e) = stop::undo(&data, &owner, &undo) {
                        eprintln!("brigadierd: the earlier build in {owner}: {e}");
                        // Its work stays, but it changes nothing more.
                        stop::stop(&data, &owner, &undo);
                    }
                });
            }
            renew(&mut f, &data, &owner);
            let brief = order(&dir, &f, was);
            let wid = begin(&data, &owner, &name, &built, &brief).inspect_err(|e| {
                designers::unstarted(&data, &owner, &built, e);
            })?;
            let said = format!(
                "\"{name}\" is being built: Brigadier started its builder, {wid}. Start none yourself and don't ask which design."
            );
            if by == By::Click {
                let text = format!("Mockups: the user chose Build. {said}");
                let key = format!("build-{built}-{wid}");
                if let Err(e) = crate::workers::board_notice(&data, &owner, &built, &key, text) {
                    eprintln!("brigadierd: board notice in {owner}: {e}");
                }
            }
            Ok(said)
        }
    };
    // A click never waits on the start: its frame says how it went.
    if by == By::Chat {
        return go();
    }
    std::thread::spawn(go);
    Ok(String::new())
}

/// Marks `design` as the one being built, its Built frame beside it, showing its picture until the
/// builder gives it the screen, and says what is left to do. Another design's build in the set
/// leaves the board first.
fn mark(data: &Path, b: &mut Board, design: &str, at: u64) -> Result<Next, String> {
    let f = b.frame(design).ok_or(GONE)?.clone();
    let old = b.frames.iter().rev().find(|f| f.kind == "built").cloned();
    if let Some(old) = old.as_ref().filter(|_| b.picked.as_deref() == Some(design)) {
        let who = b.on(&old.id, "builder").cloned();
        let on_it = match &who {
            Some(a) => talk::live(&a.state),
            None => at.saturating_sub(old.at) < JOINS_MS,
        };
        if old.state == "drawing" && on_it {
            return Ok(Next::Same(format!(
                "\"{}\" is already being built. Start no builder yourself.",
                f.name
            )));
        }
        if old.state == "ready" && f.at <= old.at {
            return Ok(Next::Same(format!(
                "\"{}\" is already built. For a change to it, tell its builder.",
                f.name
            )));
        }
        // One that ended before its first turn never had its brief: a new one starts.
        let ran = (who.map(|a| a.id)).filter(|w| talk::briefed(data, &b.session, w));
        if ran.as_deref().is_some_and(stop::stopping) {
            return Err("It's still stopping: continue in a moment.".into());
        }
        let built = b.frame_mut(&old.id).ok_or(GONE)?;
        (built.state, built.step, built.error, built.at) = ("drawing".into(), None, None, at);
        b.phase = "building".into();
        let Some(wid) = ran else {
            (b.agents).retain(|a| !(a.role == "builder" && a.frame == old.id));
            return Ok(Next::Begin {
                built: old.id.clone(),
                was: None,
                undo: vec![],
                halt: vec![],
            });
        };
        if let Some(a) = b.agent_mut(&wid) {
            (a.state, a.line) = ("working".into(), "Building".into());
        }
        return Ok(Next::GoOn {
            wid,
            state: old.state.clone(),
        });
    }
    if f.state == "drawing" || !f.seen() {
        return Err(format!("\"{}\" isn't drawn yet.", f.called()));
    }
    // A new id, never the earlier build's: the app keeps a frame's view by its id.
    let id = b.next_frame();
    let was = (b.picked.take())
        .and_then(|p| b.frame(&p))
        .map(|p| p.name.clone());
    let built = b.frames.iter().filter(|o| o.kind == "built").cloned();
    let (mut undo, mut halt) = (Vec::new(), Vec::new());
    for old in built.collect::<Vec<_>>() {
        let on = b.agents.iter().filter(|a| a.frame == old.id);
        // A finished build is kept, for the chat to land or drop.
        let ids = if old.state == "ready" {
            &mut halt
        } else {
            &mut undo
        };
        ids.extend(on.map(|a| a.id.clone()));
        b.remove_frame(&old.id);
    }
    let f = b.frame(design).ok_or(GONE)?.clone();
    let x = f.x + f.w + GAP;
    for o in b.frames.iter_mut().filter(|o| o.y == f.y && o.x >= x) {
        o.x += f.w + GAP;
    }
    b.frames.push(Frame {
        id: id.clone(),
        name: format!("Built: {}", f.name),
        kind: "built".into(),
        x,
        y: f.y,
        w: f.w,
        h: f.h,
        shot: f.shot.clone(),
        state: "drawing".into(),
        level: f.level,
        round: f.round,
        at,
        ..Frame::default()
    });
    (b.picked, b.phase) = (Some(design.into()), "building".into());
    Ok(Next::Begin {
        built: id,
        was,
        undo,
        halt,
    })
}

/// Starts the builder of Built frame `built` and puts it on the board: its worker id, else why it
/// didn't start.
fn begin(data: &Path, owner: &str, name: &str, built: &str, brief: &str) -> Result<String, String> {
    let flags = |k: &str| match k {
        "--title" => Some(format!("Build {name}")),
        "--job" => Some("Write code".into()),
        "board" => Some("builder".into()),
        _ => None,
    };
    let reply = crate::workers::ours(data, owner, brief, &flags);
    let Some(wid) = reply["id"].as_str().filter(|_| reply["ok"] == true) else {
        return Err(reply["error"]
            .as_str()
            .unwrap_or("no reason given")
            .to_string());
    };
    let held = designers::held_at_start(data, owner, wid, &reply);
    let joined = board::update_on(
        &core::session_dir(data, owner),
        |b| b.has(built),
        |b| {
            if !b.frame(built).is_some_and(|f| f.state == "drawing")
                || talk::live_on(b, built).is_some()
            {
                return Err("the build was stopped or switched meanwhile".into());
            }
            b.add_agent(wid, "builder", built, "Builder", "");
            if let (Some(line), Some(a)) = (held, b.agent_mut(wid)) {
                (a.state, a.line) = ("waiting".into(), line);
            }
            Ok(())
        },
    );
    if let Err(e) = joined {
        if let Err(kept) = stop::undo(data, owner, &[wid.to_string()]) {
            eprintln!("brigadierd: board build stop: {kept}");
        }
        return Err(e);
    }
    // It failed before it was on the board, so nothing there heard of it.
    if let Some(r) = crate::workers::record(data, owner, wid).filter(|r| r.state == "failed") {
        let why = r.error.unwrap_or_else(|| "no reason given".into());
        designers::ended(data, owner, wid, "failed", Some(&why));
        return Err(why);
    }
    Ok(wid.to_string())
}

/// Answers the chat's open question for the user, whose Build says it already: only one that asks
/// them alone which of this set's designs to take.
fn answer(data: &Path, owner: &str, b: &Board, name: &str) {
    let Ok(f) = core::fold(&core::session_dir(data, owner), true) else {
        return;
    };
    let plain = |s: &str| {
        let s = s.trim().to_lowercase();
        s.strip_suffix("(recommended)")
            .unwrap_or(&s)
            .trim()
            .to_string()
    };
    let names: Vec<String> = (b.frames.iter().filter(|f| f.kind == "direction"))
        .map(|f| plain(&f.name))
        .collect();
    let open = f.fold.turn.iter().flat_map(|t| &t.asks).chain(&f.fold.kept);
    for (request, r) in open.filter(|(_, r)| r["to"].is_null()) {
        let Some([item]) = r["items"].as_array().map(Vec::as_slice) else {
            continue;
        };
        let labels: Vec<&str> = (item["options"].as_array().into_iter().flatten())
            .filter_map(|o| o["label"].as_str())
            .collect();
        let Some(label) = labels.iter().find(|l| plain(l) == plain(name)) else {
            continue;
        };
        if !labels.iter().all(|l| names.contains(&plain(l))) {
            continue;
        }
        let said = serde_json::json!([label]).to_string();
        let args = ["answer", owner, request, "--answers", &said].map(String::from);
        if let Err(e) = crate::control::answer(data, &args) {
            eprintln!("brigadierd: board answer in {owner}: {e}");
        }
    }
}

/// Where the builder reads design `f`: its source while it's on disk, and the picture it has.
fn sources(dir: &Path, f: &Frame) -> String {
    let picture = talk::shot(dir, f);
    let source = f.path.as_deref().filter(|p| Path::new(p).exists());
    match (source, picture) {
        (Some(s), Some(p)) => format!("its source is {s} and its picture {}.", p.display()),
        (Some(s), None) => format!("its source is {s}."),
        (None, Some(p)) => format!("its picture is {}.", p.display()),
        (None, None) => format!("`brigadier mockup look {}` gives you its picture.", f.id),
    }
}

/// The builder's brief for design `f`. `was`: the one built before, on a change of mind.
fn order(dir: &Path, f: &Frame, was: Option<String>) -> String {
    let level = match f.level {
        0 => {
            "It uses the project's own components when the project has them, or simple pieces in its style if it has none."
        }
        1 => "It uses the project's components plus a few new pieces in their style.",
        _ => "It is a new look.",
    };
    let instead = was.map_or(String::new(), |w| format!(" The user chose this one instead of \"{w}\": that earlier build may already be in the code, so replace it with this one, keeping nothing of it this design doesn't have."));
    format!(
        "Build the \"{0}\" mockup ({1}) for real in this project. The design: {2} Read it for the layout, the words and the styles. {level}{instead} Change the project's real screen: the design only shows how it should look.

1. Run the project its own way. When it answers at a local address, run it as `brigadier preview web -- '<its command>'` and show the screen you will change as it runs now: `brigadier mockup building <its local address>`. The user then watches it change. Show the screen itself, never a splash, a loading page or a sign-in. When it needs more than a plain browser gives it (a desktop shell, a backend, an account), make a page kept out of git that mounts the real screen with made-up data, and show that.
2. When it has no local address, as a phone, desktop or terminal app, run it and take a picture of the screen instead, a PNG file: `brigadier mockup building <file>`.
3. Change the real screen in small edits that each leave it working. It fills its window edge to edge and resizes with it: no wrapper that centres it, caps its width or draws a window around it.
4. Look at it with `brigadier mockup look <its local address>`, then read the picture it names. Never `brigadier browser` or `brigadier show`: they open tabs in front of the user.
5. Compare it with the design's picture. Fix everything that differs in layout, words, components, colours and spacing, and look again until only what you mean to differ does.
6. The design is a sketch of one moment, at one width, in one theme and one language. Finish what it leaves out, in its style and by the project's own rules: what each control does and opens, the empty, loading and error states and long text, every width the screen is used at, the keyboard, light and dark, and each language, where the project has them. Go through it from start to end with real clicks and keys, `brigadier mockup look <address> --width <pixels> --click \"<words>\" --press <key>`, and fix what breaks.
7. Then `brigadier mockup built <its local address or picture file>`. End your turn by naming, in plain words, only what you left different from the design on purpose; if nothing, just say it's built.",
        f.name,
        f.id,
        sources(dir, f)
    )
}

/// Built frames no builder joined, their start lost with the daemon that made it: failed, with Try
/// again. A no-op off a board.
pub(super) fn lost(data: &Path, owner: &str) {
    let dir = core::session_dir(data, owner);
    let late = |f: &Frame| {
        f.kind == "built" && f.state == "drawing" && now_ms().saturating_sub(f.at) >= JOINS_MS
    };
    let Some(b) = board::read(&dir) else {
        return;
    };
    for b in b.all() {
        for f in (b.frames.iter()).filter(|f| late(f) && talk::live_on(b, &f.id).is_none()) {
            designers::unstarted(data, owner, &f.id, "its builder never came up");
        }
    }
}

/// The Built frame `me` builds in, as long as the build is still its own.
fn mine(b: &Board, owner: &str, me: &str) -> Result<String, String> {
    let frame = (b.having(me))
        .and_then(|b| b.frame(&b.agent(me).filter(|a| a.role == "builder")?.frame))
        .filter(|f| f.kind == "built")
        .ok_or(match me == owner {
            true => "You build nothing here: `brigadier mockup build <design>` starts its builder.",
            false => OVER,
        })?;
    match frame.state.as_str() {
        "stopped" => Err(STOPPED.into()),
        _ => Ok(frame.id.clone()),
    }
}

/// The builder's `building` and, with `done`, `built`: its screen in the Built frame, live at a
/// local address, else as the picture file it took of an app that has none.
pub(super) fn shown(
    data: &Path,
    owner: &str,
    me: &str,
    what: Option<&str>,
    done: bool,
) -> Result<String, String> {
    let verb = if done { "built" } else { "building" };
    let what = what.map(str::trim).filter(|w| !w.is_empty()).ok_or_else(|| format!("Pass the screen: `brigadier mockup {verb} <its local address, or a PNG file of an app that has none>`."))?;
    let dir = core::session_dir(data, owner);
    let b = board::read_on(&dir, |b| b.agent(me).is_some()).ok_or(cmd::NONE)?;
    let fid = mine(&b, owner, me)?;
    let live = gate::loopback(what);
    // Checked before it shows: a splash, a broken page or a mockup never does.
    let png = if live {
        if mockup_page(&b, what) {
            return Err(format!(
                "{what} is a mockup's page. Show the project's real screen."
            ));
        }
        screen(what, b.frame(&fid).is_some_and(|f| f.w < 600.0))
    } else if what.contains("://") {
        return Err(format!("{what} isn't an address on this computer."));
    } else {
        let cwd = core::load(data, me)
            .map_err(|_| "Could not load your session.")?
            .cwd;
        (fs::read(Path::new(&cwd).join(what)).map_err(|e| e.to_string()))
            .and_then(|png| gate::drawn(&png).map(|()| png))
    }
    .map_err(|e| {
        format!("{what} was refused: {e}. Fix it and run `brigadier mockup {verb}` again.")
    })?;
    let size = png::inspect(&png);
    let server = (live.then(|| plain::remember(data, owner, me, what))).flatten();
    board::update_on(
        &dir,
        |b| b.has(&fid),
        |b| {
            // Again here: the build may have switched or stopped while its screen was taken.
            mine(b, owner, me)?;
            let shot = cmd::keep(&dir, owner, &format!("board-{fid}"), &fid, &png)?;
            let f = b.frame_mut(&fid).ok_or(OVER)?;
            (f.shot, f.step, f.error, f.at) = (Some(shot), None, None, now_ms());
            // Its place takes the screen's own shape, not its design's.
            if size.width > 0 {
                f.h = (f.w * f64::from(size.height) / f64::from(size.width)).round();
            }
            f.url = if live { what.into() } else { String::new() };
            f.server = if live {
                server.or(f.server.take())
            } else {
                None
            };
            // Back at work after it failed: building again. One built stays so while it's changed.
            if done || f.state == "failed" {
                f.state = if done { "ready" } else { "drawing" }.into();
            }
            if let Some(a) = b.agent_mut(me) {
                (a.state, a.line) = match done {
                    true => ("idle".into(), "Built".into()),
                    false => ("working".into(), "Building".into()),
                };
            }
            if done {
                (b.pins.iter_mut().filter(|p| p.frame == fid))
                    .for_each(|p| p.state = "done".into());
                b.phase = "built".into();
            }
            Ok(())
        },
    )?;
    Ok(if done {
        "The build shows beside its design. End your turn by naming, in plain words, only what you left different from it on purpose.".into()
    } else {
        format!(
            "The user sees {what} now. Change the real screen in small edits; once it's done, `brigadier mockup built <its local address or picture file>`."
        )
    })
}

/// Whether `url` is a direction's own page: the Built frame never shows another direction.
fn mockup_page(b: &Board, url: &str) -> bool {
    let bare = |u: &str| {
        u.trim_end_matches("index.html")
            .trim_end_matches('/')
            .to_string()
    };
    (b.all().flat_map(|b| &b.frames))
        .any(|f| f.kind == "direction" && !f.url.is_empty() && bare(&f.url) == bare(url))
}

/// The built screen's picture, refused when it isn't the screen: it didn't load or draw, or its
/// script threw before the app could mount, which leaves an app's splash or a white page.
fn screen(url: &str, mobile: bool) -> Result<Vec<u8>, String> {
    let (png, warnings) = gate::capture(url, mobile)?;
    let threw = warnings
        .iter()
        .find(|w| w.starts_with("Uncaught ") && !w.starts_with("Uncaught (in promise)"));
    match threw {
        Some(w) => Err(format!(
            "its script threw as it loaded, so the app never drew: {w}"
        )),
        None => Ok(png),
    }
}
