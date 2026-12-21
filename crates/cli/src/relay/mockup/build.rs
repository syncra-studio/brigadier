//! Build: the picked direction, an empty Built frame beside it, and the reviewed build's phase.

use super::{cmd, gate, live, words};
use brigadier_core::board::{self, Agent, Board, El, Frame, GAP, Pin};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use serde_json::json;
use std::path::Path;

/// Picks `frame` to build, or switches the build to it: a Built frame goes right beside it at once,
/// showing its picture dimmed until the builder gives it the screen, and the frames after it move
/// along. A switch takes the earlier build off the board first. The other directions and their
/// designers go on as they were. Returns the lead's build request, as the owner's message, and the
/// agents to stop: on a switch, the earlier build's builder and reviewer.
pub(super) fn pick(
    b: &mut Board,
    frame: &str,
    at: u64,
    dir: &Path,
) -> Result<(String, Vec<String>), String> {
    if b.phase == "shipped" {
        return Err("The review is finished: the board can't change now.".into());
    }
    let f = b.frame(frame).ok_or("That frame is gone.")?.clone();
    if f.kind != "direction" {
        return Err("Pick a direction to build.".into());
    }
    // A stopped one builds as far as it was drawn.
    if !(f.state == "ready" || (f.state == "stopped" && f.drawn > 0)) {
        return Err("That direction isn't drawn yet.".into());
    }
    if b.picked.as_deref() == Some(frame) {
        return Err(format!("{} is already the one being built.", f.name));
    }
    b.split(frame);
    // A new id, never the earlier build's: the app keeps a frame's view by its id.
    let id = b.next_frame();
    let was = (b.picked.take())
        .and_then(|p| b.frame(&p))
        .map(|p| p.name.clone());
    let mut stop: Vec<String> = Vec::new();
    let old: Vec<Frame> = b
        .frames
        .iter()
        .filter(|o| o.kind == "built")
        .cloned()
        .collect();
    for o in &old {
        stop.extend(
            (b.agents.iter())
                .filter(|a| a.frame == o.id)
                .map(|a| a.id.clone()),
        );
        b.agents.retain(|a| a.frame != o.id);
        b.pins.retain(|p| p.frame != o.id);
        b.frames.retain(|f| f.id != o.id);
        for f in b.frames.iter_mut().filter(|f| f.y == o.y && f.x > o.x) {
            f.x -= o.w + GAP;
        }
    }
    let f = b.frame(frame).ok_or("That frame is gone.")?.clone();
    let x = f.x + f.w + GAP;
    for o in b.frames.iter_mut().filter(|o| o.y == f.y && o.x >= x) {
        o.x += f.w + GAP;
    }
    b.frames.push(Frame {
        id,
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
        step: Some("Starting the build".into()),
        at,
        ..Frame::default()
    });
    (b.picked, b.phase) = (Some(frame.into()), "building".into());
    Ok((order(&f, was, dir), stop))
}

/// The lead's order to build direction `f`: its builder's start, with its brief. `was`: the
/// direction built before, on a change of mind.
pub(super) fn order(f: &Frame, was: Option<String>, dir: &Path) -> String {
    let page = f.path.as_deref().unwrap_or(&f.url);
    let picture = dir.join(format!("attachments/board-{0}/{0}.png", f.id));
    let level = match f.level {
        0 => {
            "It uses the project's own components when the project has them, or simple pieces in its style if it has none."
        }
        1 => "It uses the project's components plus a few new pieces in their style.",
        _ => "It is a new look.",
    };
    let instead = was.map_or(String::new(), |w| format!(" The user chose this one instead of \"{w}\": that earlier build may already be in the code, so replace it with this one, keeping nothing of it this mockup doesn't have."));
    format!(
        "Build the \"{0}\" mockup (frame {2}) from the Mockups board. Start its builder now, before anything else: one worker, `--title \"Build {0}\"`, with this brief as it stands:\n\nBuild the \"{0}\" mockup (frame {2}) from the Mockups board for real in the app. Its page is {page} and its picture {1}: read them for the layout, the words and the styles. {level}{instead} Change the app's real screen; the mockup's page is only its picture.\n1. First, run `brigadier mockup building`: you join the board as its builder, and it names your dev server.\n2. Before you change any code, give the board's Built frame the screen you will change, as it runs now: `brigadier mockup building <its localhost address>`. Brigadier opens it first and refuses a page that is broken or blank; until one passes, the frame shows the mockup's picture, dimmed. Give it the screen itself, never a splash or a loading page. Where the app's own page doesn't run in a plain browser (it needs its desktop shell, a backend or a sign-in), make a page in your fixtures folder that mounts the real screen's own component with made-up data, as the mockup's page does, but with nothing of the mockup drawn over it, and give that.\n3. Then change the real screen in small edits that each leave it working: the user watches the frame follow them.\n4. The screen fills its window edge to edge and resizes with it, as in the app: no wrapper that centres it, insets it, caps its width or draws a window, sidebar or tab bar around it.\n5. To see it as the user does: `brigadier mockup look`, then read the picture it names. Never `brigadier browser` or `brigadier show`: they open tabs in front of the user.\n6. Once the built screen runs, `brigadier mockup built <its address>`: Brigadier checks it again, then a reviewer compares it with the mockup and pins what differs on the board.",
        f.name,
        picture.display(),
        f.id
    )
}

/// The lead's `build <frame>`: the same act as the board's Build this and Build this instead, for
/// a choice or a change of mind said in the chat. Its feature is the one worked on from then. Returns the
/// builder's start, for the lead to run.
pub(super) fn chosen(data: &Path, owner: &str, frame: Option<&str>) -> Result<String, String> {
    let frame = (frame.map(str::trim)).filter(|f| !f.is_empty()).ok_or(
        "Name the direction: `brigadier mockup build <frame>`; `brigadier mockup list` has them.",
    )?;
    let dir = core::session_dir(data, owner);
    let (_, (line, stop)) = board::update(&dir, |b| {
        let id = cmd::frame_id(b, frame)?;
        b.bring(|b| b.has(&id));
        pick(b, &id, now_ms(), &dir)
    })?;
    super::stop::stop(data, owner, &stop, Vec::new());
    Ok(line)
}

/// The builder's `building [<address>]`: on the board as its builder at once, and the screen it
/// gives live in the Built frame once its picture shows it drew.
pub(super) fn building(
    data: &Path,
    owner: &str,
    me: &str,
    url: Option<&str>,
) -> Result<String, String> {
    let url = url.map(str::trim).filter(|u| !u.is_empty());
    if url.is_some_and(|u| !gate::loopback(u)) {
        return Err(
            "Pass its local address: `brigadier mockup building http://localhost:<port>/<page>`."
                .into(),
        );
    }
    let spec = core::load(data, me).map_err(|e| e.to_string())?;
    let model = spec.model.clone().unwrap_or_else(|| spec.backend.clone());
    let dir = core::session_dir(data, owner);
    let b = board::read(&dir).ok_or(cmd::NONE)?;
    let id = feature(data, me, &b)?;
    // The screen the frame shows, checked first: a splash, a broken page or a mockup never shows.
    let shot = match url {
        Some(u) if mockup_page(&b, u) => {
            return Err(format!(
                "{u} is a mockup's page. Give the Built frame the app's real screen, as step 2 of your brief says."
            ));
        }
        Some(u) => {
            let mobile = (b.all().find(|b| b.id == id))
                .and_then(picked)
                .is_some_and(|f| f.w < 600.0);
            Some(screen(u, mobile).map_err(|e| format!("{u} isn't the screen yet: {e}. The Built frame doesn't show it. Fix it, or show the real screen as step 2 of your brief says, and run `brigadier mockup building <its address>` again."))?)
        }
        None => None,
    };
    let (b, first) = board::update_on(
        &dir,
        |b| b.id == id,
        |b| {
            // Again here: the build may have switched while its screen was taken.
            feature(data, me, b)?;
            let fid = (b.frames.iter().rev().find(|f| f.kind == "built")).map(|f| f.id.clone());
            let fid = fid
                .ok_or("Nothing on the board is being built: the user picks a direction first.")?;
            // Stopped before it joined: the user's Continue starts it again.
            if b.frame(&fid).is_some_and(|f| f.state == "stopped") {
                return Err("The user stopped the build. End your turn now: the board starts it again when they continue.".into());
            }
            // A builder held before its first turn is already on the board, its Built frame still at start.
            let first = b.agent(me).is_none()
                || b.frame(&fid).is_some_and(|f| {
                    f.url.is_empty() && f.step.as_deref() == Some("Starting the build")
                });
            if b.agent(me).is_none() {
                b.add_agent(me, "builder", &fid, "Builder", &model);
            }
            if let Some(a) = b.agent_mut(me) {
                if a.model.is_empty() {
                    a.model = model.clone();
                }
                let line = if url.is_some() {
                    "Building"
                } else {
                    "Starting the build"
                };
                (a.state, a.line) = ("working".into(), line.into());
            }
            let f = b.frame_mut(&fid).ok_or("The Built frame is gone.")?;
            // Its builder back at work after it ended: building again.
            if matches!(f.state.as_str(), "failed" | "stopped") {
                f.state = "drawing".into();
            }
            if let Some(u) = url {
                // What it shows until `built`: the app as it is, changing as it's built.
                (f.url, f.at) = (u.into(), now_ms());
                f.step = Some("Today's screen, changing as it's built".into());
            }
            if let Some(png) = &shot {
                f.shot = cmd::keep(&dir, owner, &fid, png)
                    .ok()
                    .map(|(s, _)| s)
                    .or(f.shot.take());
            }
            Ok(first)
        },
    )?;
    let fixtures = if first && url.is_none() {
        live::build(data, owner, me, b.id)
    } else {
        None
    };
    Ok(match (url, fixtures) {
        (Some(u), _) => format!("The Built frame shows {u} live. Change the real screen in small edits; once it runs, `brigadier mockup built <its address>`."),
        (None, Some(f)) => format!("You're on the board as its builder. Brigadier is starting your app's dev server as your preview `web`, so start none of your own: `brigadier preview web` has its address once it answers. Your fixtures folder, kept out of git, is {}. The Built frame shows the mockup's picture, dimmed, until you give it the screen: `brigadier mockup building <its address>`.", f.display()),
        (None, None) => "You're on the board as its builder. As soon as your dev server answers, give the Built frame the screen: `brigadier mockup building <its address>`.".into(),
    })
}

/// The direction feature `b` builds.
pub(super) fn picked(b: &Board) -> Option<&Frame> {
    b.frame(b.picked.as_deref()?)
}

/// Whether `brief` is a builder's brief for direction `f`: by its id, else, as briefs were before
/// ids, by its name.
pub(super) fn brief_for(brief: &str, f: &Frame) -> bool {
    let named = format!("\"{}\" mockup", f.name);
    brief.contains(&format!("{named} (frame {}) {BOARD}", f.id))
        || brief.contains(&format!("{named} {BOARD}"))
}

/// How a builder's brief names where its mockup is.
pub(super) const BOARD: &str = "from the Mockups board";

/// The number of the feature `me` builds: the one whose pick its brief names. Refused once the user
/// has switched that build to another direction: it never takes the new build's frame. The lead,
/// building itself, has no brief to check: the one being built last, else the one it's on.
fn feature(data: &Path, me: &str, b: &Board) -> Result<u32, String> {
    let brief = crate::workers::link(data, me)
        .map(|l| l.brief)
        .unwrap_or_default();
    if brief.contains(BOARD) {
        return (b.all().find(|b| picked(b).is_some_and(|p| brief_for(&brief, p))))
            .map(|b| b.id)
            .ok_or_else(|| "The user switched this build to another mockup: yours is over. Change nothing more and end your turn.".into());
    }
    let last = Some(b).filter(|b| b.phase == "building");
    Ok(last.or_else(|| b.having(me)).unwrap_or(b).id)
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

/// The builder's `built <address>`: the built screen in its frame, and a reviewer started on the
/// owner's Review job, of another company than the builder, to compare it with the mockup.
pub(super) fn built(
    data: &Path,
    owner: &str,
    me: &str,
    url: Option<&str>,
) -> Result<String, String> {
    let url = (url.map(str::trim)).filter(|u| gate::loopback(u)).ok_or(
        "Pass the built screen's local address: `brigadier mockup built http://localhost:<port>/<page>`.",
    )?;
    let dir = core::session_dir(data, owner);
    let mut b = board::read(&dir).ok_or(cmd::NONE)?;
    let id = feature(data, me, &b)?;
    b.bring(|b| b.id == id);
    if b.phase == "shipped" {
        return Err("The review is finished: the board can't change now.".into());
    }
    let fid = (b.frames.iter().rev().find(|f| f.kind == "built")).map(|f| f.id.clone());
    let fid =
        fid.ok_or("Nothing on the board is being built: the user picks a direction first.")?;
    if b.frame(&fid).is_some_and(|f| f.state == "stopped") {
        return Err("The user stopped the build. End your turn now: the board starts it again when they continue.".into());
    }
    let picked = picked(&b).ok_or("The picked direction is gone.")?;
    if mockup_page(&b, url) {
        return Err(format!(
            "{url} is a mockup's page. Pass the app's real screen, as built."
        ));
    }
    let png = screen(url, picked.w < 600.0).map_err(|e| {
        format!("{url} was refused: {e}. Fix it and run `brigadier mockup built` again.")
    })?;
    let spec = core::load(data, me).map_err(|e| e.to_string())?;
    let model = spec.model.clone().unwrap_or_else(|| spec.backend.clone());
    board::update_on(
        &dir,
        |b| b.id == id,
        |b| {
            // Again here: the build may have switched, stopped or shipped while its screen was taken.
            feature(data, me, b)?;
            if b.phase == "shipped" {
                return Err("The review is finished: the board can't change now.".into());
            }
            let f = b.frame(&fid).ok_or("The Built frame is gone.")?;
            if f.state == "stopped" {
                return Err("The user stopped the build. End your turn now: the board starts it again when they continue.".into());
            }
            let (shot, _) = cmd::keep(&dir, owner, &fid, &png)?;
            let f = b.frame_mut(&fid).ok_or("The Built frame is gone.")?;
            (f.url, f.shot, f.state, f.step, f.at) =
                (url.into(), Some(shot), "ready".into(), None, now_ms());
            if b.agent(me).is_none() {
                b.add_agent(me, "builder", &fid, "Builder", &model);
            }
            if let Some(a) = b.agent_mut(me) {
                (a.state, a.line) = ("idle".into(), "Built".into());
            }
            b.phase = "reviewing".into();
            Ok(())
        },
    )?;
    review(data, owner, &fid, me)
}

/// A reviewer started on the screen built in frame `fid`, of another company than its builder `me`.
pub(super) fn review(data: &Path, owner: &str, fid: &str, me: &str) -> Result<String, String> {
    let dir = core::session_dir(data, owner);
    let on = |b: &Board| b.has(fid);
    let b = board::read_on(&dir, on).ok_or(cmd::NONE)?;
    let url = b.frame(fid).ok_or("The Built frame is gone.")?.url.as_str();
    let picked = picked(&b).ok_or("The picked direction is gone.")?;
    // Who built it, so the reviewer comes from another company.
    let spec = core::load(data, me).map_err(|e| e.to_string())?;
    let author = json!({"agent": spec.backend, "model": spec.model.as_deref().unwrap_or("")});
    let picture = dir.join(format!("attachments/board-{0}/{0}.png", picked.id));
    let brief = words::reviewer(
        &picked.name,
        &picked.url,
        &picture.display().to_string(),
        url,
    );
    let title = format!("Review {}", picked.name);
    let authors = json!([author]).to_string();
    let flags = |k: &str| match k {
        "--title" => Some(title.clone()),
        "board" => Some("reviewer".into()),
        "authors" => Some(authors.clone()),
        _ => None,
    };
    let reply = crate::workers::ours(data, owner, &brief, &flags);
    let started = reply["id"].as_str().filter(|_| reply["ok"] == true);
    let held = started.and_then(|wid| super::designers::held_at_start(data, owner, wid, &reply));
    let _ = board::update_on(&dir, on, |b| {
        match started {
            Some(wid) => {
                let model = reply["model"]
                    .as_str()
                    .or(reply["agent"].as_str())
                    .unwrap_or("");
                b.add_agent(wid, "reviewer", fid, "Reviewer", model);
                if let (Some(line), Some(a)) = (held, b.agent_mut(wid)) {
                    (a.state, a.line) = ("waiting".into(), line);
                }
            }
            None => b.phase = "reviewed".into(),
        }
        Ok(())
    });
    super::card(data, owner, b.id, "review");
    if started.is_none() {
        let why = reply["error"].as_str().unwrap_or("no reason given");
        let reviewer = Agent {
            name: "Reviewer".into(),
            color: "grey".into(),
            frame: fid.into(),
            ..Agent::default()
        };
        super::line(data, owner, &reviewer, &format!("Didn't start: {why}"));
        return Ok(format!(
            "The build is on the board. The review didn't start: {why}"
        ));
    }
    Ok("The build is on the board beside its mockup. A reviewer compares them and pins what differs; the user sends you the ones to fix.".into())
}

/// The reviewer's `finding "<x>,<y>|<what differs>" [--el <selector>]`: a numbered pin on the build.
pub(super) fn finding(
    dir: &Path,
    me: &str,
    raw: Option<&str>,
    el: Option<&str>,
) -> Result<String, String> {
    let raw = raw.unwrap_or("");
    let parsed = raw.split_once('|').and_then(|(at, text)| {
        let (x, y) = at.split_once(',')?;
        Some((
            x.trim().parse::<f64>().ok()?,
            y.trim().parse::<f64>().ok()?,
            text.trim(),
        ))
    });
    let Some((x, y, text)) =
        parsed.filter(|(x, y, t)| x.is_finite() && y.is_finite() && !t.is_empty())
    else {
        return Err(format!(
            "Invalid finding {raw:?}. Use \"<x>,<y>|<what differs>\", x,y on the build's page."
        ));
    };
    board::update_on(
        dir,
        |b| b.agent(me).is_some(),
        |b| {
            let a = b
                .agent(me)
                .filter(|a| a.role == "reviewer")
                .ok_or("Only the board's reviewer pins findings.")?;
            let frame = a.frame.clone();
            let el = el.map(|s| El {
                frame: frame.clone(),
                name: s.into(),
                selector: s.into(),
            });
            let n = b.next_pin();
            b.pins.push(Pin {
                n,
                frame,
                x,
                y,
                el,
                text: text.into(),
                kind: "finding".into(),
                state: "open".into(),
                fix: None,
            });
            if let Some(a) = b.agent_mut(me) {
                a.line = format!("Pinned finding {n}");
            }
            Ok(format!("Finding {n} is pinned on the build."))
        },
    )
    .map(|(_, t)| t)
}

/// The review is over once its reviewer is done and no finding is still open or being fixed.
pub(super) fn reviewed(b: &mut Board) {
    let busy = (b.agents.iter())
        .any(|a| a.role == "reviewer" && matches!(a.state.as_str(), "working" | "waiting"));
    let open = (b.pins.iter())
        .any(|p| p.kind == "finding" && matches!(p.state.as_str(), "open" | "working"));
    if b.phase == "reviewing" && !busy && !open {
        b.phase = "reviewed".into();
    }
}
