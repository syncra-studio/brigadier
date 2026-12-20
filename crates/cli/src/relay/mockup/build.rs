//! Build: the picked direction, an empty Built frame beside it, and the reviewed build's phase.

use super::{cmd, gate, live, words};
use brigadier_core::board::{self, Board, El, Frame, GAP, Part, Pin};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use serde_json::json;
use std::path::Path;

/// Picks `frame` to build: an empty Built frame goes right beside it, pushing the frames after it
/// along. Returns the lead's build request, as the owner's message, and the other designers to stop.
pub(super) fn pick(
    b: &mut Board,
    frame: &str,
    at: u64,
    dir: &Path,
) -> Result<(String, Vec<String>), String> {
    let f = b.frame(frame).ok_or("That frame is gone.")?.clone();
    if f.kind != "direction" {
        return Err("Pick a direction to build.".into());
    }
    if f.state != "ready" {
        return Err("That direction isn't drawn yet.".into());
    }
    if b.picked.is_some() {
        return Err("A direction is already being built.".into());
    }
    let x = f.x + f.w + GAP;
    for o in b.frames.iter_mut().filter(|o| o.x >= x) {
        o.x += f.w + GAP;
    }
    let id = b.next_frame();
    b.frames.push(Frame {
        id: id.clone(),
        name: format!("Built: {}", f.name),
        kind: "built".into(),
        x,
        y: f.y,
        w: f.w,
        h: f.h,
        state: "drawing".into(),
        level: f.level,
        step: Some("Starting its builder".into()),
        at,
        ..Frame::default()
    });
    let stop: Vec<String> = (b.agents.iter())
        .filter(|a| {
            a.role == "designer"
                && a.frame != frame
                && matches!(a.state.as_str(), "working" | "idle")
        })
        .map(|a| a.id.clone())
        .collect();
    for a in b.agents.iter_mut().filter(|a| stop.contains(&a.id)) {
        (a.state, a.line) = ("stopped".into(), "Stopped for the build".into());
    }
    for o in b
        .frames
        .iter_mut()
        .filter(|o| o.kind == "direction" && o.state == "drawing")
    {
        (o.state, o.step) = ("stopped".into(), None);
    }
    (b.picked, b.phase) = (Some(frame.into()), "building".into());
    b.say("you", vec![Part::Words(format!("Build {}", f.name))], at);
    let page = f.path.as_deref().unwrap_or(&f.url);
    let picture = dir.join(format!("attachments/board-{0}/{0}.png", f.id));
    let level = match f.level {
        0 => "It uses only the project's own components.",
        1 => "It uses the project's components plus a few new pieces in their style.",
        _ => "It is a new look.",
    };
    let line = format!(
        "Build the \"{0}\" mockup from the Mockups board. Start its builder now, before anything else: one worker, `--title \"Build {0}\"`, with this brief as it stands:\n\nBuild the \"{0}\" mockup from the Mockups board for real in the app. Its page is {page} and its picture {1}: read them for the layout, the words and the styles. {level}\n1. First, run `brigadier mockup building`: you join the board as its builder, and the user watches you there.\n2. Before you read any code: have the app's dev server up, the one that command names, else your own with `brigadier preview`, and run `brigadier mockup building <its localhost address of the screen>`. The board's Built frame shows it live as you build, so work in small edits that each leave the screen working.\n3. Once the built screen runs, `brigadier mockup built <its address>`: a reviewer then compares it with the mockup and pins what differs on the board.",
        f.name,
        picture.display()
    );
    Ok((line, stop))
}

/// The builder's `building [<address>]`: on the board as its builder at once, and its dev server's
/// page live in the Built frame as soon as it answers.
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
    let first = board::read(&dir).is_some_and(|b| b.agent(me).is_none());
    board::update(&dir, |b| {
        let fid = (b.frames.iter().rev().find(|f| f.kind == "built")).map(|f| f.id.clone());
        let fid =
            fid.ok_or("Nothing on the board is being built: the user picks a direction first.")?;
        if b.agent(me).is_none() {
            b.add_agent(me, "builder", &fid, "Builder", &model);
        }
        if let Some(a) = b.agent_mut(me) {
            let line = if url.is_some() {
                "Building"
            } else {
                "Starting the build"
            };
            (a.state, a.line) = ("working".into(), line.into());
        }
        let f = b.frame_mut(&fid).ok_or("The Built frame is gone.")?;
        f.step = Some("Building".into());
        if let Some(u) = url {
            (f.url, f.at) = (u.into(), now_ms());
        }
        Ok(())
    })?;
    Ok(match url {
        Some(u) => format!("The Built frame shows {u} live. Once the built screen runs, `brigadier mockup built <its address>`."),
        None if first && live::build(data, owner, me) => "You're on the board as its builder. Brigadier is starting your app's dev server as your preview `web`, so start none of your own: `brigadier preview` has its address. It shows live in the Built frame; point the frame at the screen you build with `brigadier mockup building <its address>`.".into(),
        None => "You're on the board as its builder. As soon as your dev server answers, `brigadier mockup building <its address>`.".into(),
    })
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
    let b = board::read(&dir).ok_or(cmd::NONE)?;
    let fid = (b.frames.iter().rev().find(|f| f.kind == "built")).map(|f| f.id.clone());
    let fid =
        fid.ok_or("Nothing on the board is being built: the user picks a direction first.")?;
    let picked = (b.picked.as_deref()).and_then(|p| b.frame(p)).cloned();
    let picked = picked.ok_or("The picked direction is gone.")?;
    let (png, _) = gate::capture(url, picked.w < 600.0).map_err(|e| {
        format!("{url} was refused: {e}. Fix it and run `brigadier mockup built` again.")
    })?;
    let (shot, _) = cmd::keep(&dir, owner, &fid, &png)?;
    // Who built it, so the reviewer comes from another company.
    let spec = core::load(data, me).map_err(|e| e.to_string())?;
    let model = spec.model.clone().unwrap_or_else(|| spec.backend.clone());
    let author = json!({"agent": spec.backend, "model": spec.model.as_deref().unwrap_or("")});
    board::update(&dir, |b| {
        let f = b.frame_mut(&fid).ok_or("The Built frame is gone.")?;
        (f.url, f.shot, f.state, f.step, f.at) = (
            url.into(),
            Some(shot.clone()),
            "ready".into(),
            None,
            now_ms(),
        );
        if b.agent(me).is_none() {
            b.add_agent(me, "builder", &fid, "Builder", &model);
        }
        if let Some(a) = b.agent_mut(me) {
            (a.state, a.line) = ("idle".into(), "Built".into());
        }
        b.phase = "reviewing".into();
        Ok(())
    })?;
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
    let _ = board::update(&dir, |b| {
        match started {
            Some(wid) => {
                let model = reply["model"]
                    .as_str()
                    .or(reply["agent"].as_str())
                    .unwrap_or("");
                b.add_agent(wid, "reviewer", &fid, "Reviewer", model);
            }
            None => {
                let why = reply["error"].as_str().unwrap_or("no reason given");
                b.say(
                    "brigadier",
                    vec![Part::Words(format!("The reviewer didn't start: {why}"))],
                    now_ms(),
                );
                b.phase = "reviewed".into();
            }
        }
        Ok(())
    });
    if started.is_some() {
        super::card(data, owner, "review");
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
    board::update(dir, |b| {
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
        });
        b.say(
            me,
            vec![Part::Words(format!("Finding {n}: {text}"))],
            now_ms(),
        );
        if let Some(a) = b.agent_mut(me) {
            a.line = format!("Pinned finding {n}");
        }
        Ok(format!("Finding {n} is pinned on the build."))
    })
    .map(|(_, t)| t)
}

/// The review is over once its reviewer is done and no finding is still open or being fixed.
pub(super) fn reviewed(b: &mut Board) {
    let busy = (b.agents.iter()).any(|a| a.role == "reviewer" && a.state == "working");
    let open = (b.pins.iter())
        .any(|p| p.kind == "finding" && matches!(p.state.as_str(), "open" | "working"));
    if b.phase == "reviewing" && !busy && !open {
        b.phase = "reviewed".into();
    }
}
