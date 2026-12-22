//! Build: the picked direction, an empty Built frame beside it, and the build in it.

use super::lines::BOARD;
use super::{cmd, gate, live};
use brigadier_core::board::{self, Board, Frame, GAP};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use std::path::Path;

/// Picks `frame` to build, or switches the build to it: a Built frame goes right beside it at once,
/// showing its picture dimmed until the builder gives it the screen, and the frames after it move
/// along. A switch takes the earlier build off the board first. The other directions and their
/// designers go on as they were. Returns the lead's build request, as the owner's message, and the
/// agents to stop: on a switch, the earlier build's.
pub(super) fn pick(
    b: &mut Board,
    frame: &str,
    cid: Option<String>,
    at: u64,
    dir: &Path,
) -> Result<(String, Vec<String>, Option<String>), String> {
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
    let old_cid = b.build_cid.take();
    let was = (b.picked.take())
        .and_then(|p| b.frame(&p))
        .map(|p| p.name.clone());
    let mut stop: Vec<String> = Vec::new();
    let old: Vec<String> = (b.frames.iter())
        .filter(|o| o.kind == "built")
        .map(|o| o.id.clone())
        .collect();
    for oid in &old {
        stop.extend((b.agents.iter().filter(|a| a.frame == *oid)).map(|a| a.id.clone()));
        b.remove_frame(oid);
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
        step: None,
        at,
        ..Frame::default()
    });
    (b.picked, b.build_cid, b.phase) = (Some(frame.into()), cid, "building".into());
    Ok((order(&f, was, dir), stop, old_cid))
}

/// The lead's order to build direction `f`: its builder's start, with its brief. `was`: the
/// direction built before, on a change of mind.
pub(super) fn order(f: &Frame, was: Option<String>, dir: &Path) -> String {
    let page = super::kept::build_source(dir, f);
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
        "Build the \"{0}\" mockup (frame {2}) from the Mockups board. Start its builder now, before anything else: one worker, `--title \"Build {0}\"`, with this brief as it stands:\n\nBuild the \"{0}\" mockup (frame {2}) from the Mockups board for real in the app. Its page is {page} and its picture {1}: read them for the layout, the words and the styles. {level}{instead} Change the app's real screen; the mockup's page is only its picture.\n1. First, run `brigadier mockup building`: you join the board as its builder, and it names your dev server.\n2. Before you change any code, give the board's Built frame the screen you will change, as it runs now: `brigadier mockup building <its localhost address>`. Brigadier opens it first and refuses a page that is broken or blank; until one passes, the frame shows the mockup's picture, dimmed. Give it the screen itself, never a splash or a loading page. Where the app's own page doesn't run in a plain browser (it needs its desktop shell, a backend or a sign-in), make a page in your fixtures folder that mounts the real screen's own component with made-up data, as the mockup's page does, but with nothing of the mockup drawn over it, and give that.\n3. Then change the real screen in small edits that each leave it working: the user watches the frame follow them.\n4. The screen fills its window edge to edge and resizes with it, as in the app: no wrapper that centres it, insets it, caps its width or draws a window, sidebar or tab bar around it.\n5. To see it as the user does: `brigadier mockup look`, then read the picture it names. Never `brigadier browser` or `brigadier show`: they open tabs in front of the user.\n6. Once the built screen runs, compare it with the mockup before you finish: `brigadier mockup look`, then read its picture beside the mockup's own, {1}. Fix everything that differs in layout, words, components, colours and spacing, and look again until only what you mean to differ does.\n7. Then `brigadier mockup built <its address>`: Brigadier checks it once more and the board shows it. End your turn by naming, in plain words, only what you left different from the mockup on purpose; if nothing, just say it's built. No review follows and nothing is listed for the user.",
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
    let (_, (line, stop, old_cid)) = board::update(&dir, |b| {
        let id = cmd::frame_id(b, frame)?;
        b.bring(|b| b.has(&id));
        pick(b, &id, None, now_ms(), &dir)
    })?;
    if let Some(old) = old_cid {
        unqueue(data, owner, &old);
    }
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
    let server = url.and_then(|u| super::plain::remember(data, owner, me, u));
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
            let first = b.agent(me).is_none() || b.frame(&fid).is_some_and(|f| f.url.is_empty());
            if b.agent(me).is_none() {
                b.add_agent(me, "builder", &fid, "Builder", "");
            }
            if let Some(a) = b.agent_mut(me) {
                (a.state, a.line) = ("working".into(), "Building".into());
            }
            let f = b.frame_mut(&fid).ok_or("The Built frame is gone.")?;
            // Its builder back at work after it ended: building again.
            if matches!(f.state.as_str(), "failed" | "stopped") {
                f.state = "drawing".into();
            }
            if let Some(u) = url {
                (f.url, f.at, f.step) = (u.into(), now_ms(), None);
                f.server = server.clone();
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

/// The Built frame feature `b` waits with for the builder `brief` started, which joins the board
/// only at its `brigadier mockup building`; None once a builder is there.
pub(crate) fn awaits(b: &Board, brief: &str) -> Option<String> {
    if b.phase != "building" || !brief_for(brief, picked(b)?) {
        return None;
    }
    let built = (b.frames.iter().rev()).find(|f| f.kind == "built" && f.state == "drawing")?;
    let joined = (b.agents.iter()).any(|a| {
        a.frame == built.id
            && a.role == "builder"
            && matches!(a.state.as_str(), "working" | "idle" | "waiting")
    });
    (!joined).then(|| built.id.clone())
}

/// Takes back a waiting `Build` message if it still sits untouched in `session`'s queue.
pub(super) fn unqueue(data: &Path, session: &str, cid: &str) {
    let args = ["queue", session, "remove", cid, "--untouched"].map(String::from);
    let _ = crate::queue::run(data, &args);
}

/// Refuses a lead's `brigadier start` of a mockup builder whose direction is no longer picked
/// (when a queued Build message was delivered at the same moment the user stopped or switched it).
pub(crate) fn unpicked_build(data: &Path, owner: &str, brief: &str) -> Option<String> {
    if !super::builds(brief) {
        return None;
    }
    let b = board::read(&core::session_dir(data, owner))?;
    let active = b
        .all()
        .any(|b| b.phase == "building" && picked(b).is_some_and(|p| brief_for(brief, p)));
    (!active).then(|| {
        "That mockup is no longer picked to build (the user stopped or switched the build). Start no builder for it and end your turn.".into()
    })
}

/// The number of the feature `me` builds: the one whose pick its brief names. Refused once the user
/// has switched that build to another direction: it never takes the new build's frame. The lead,
/// building itself, has no brief to check: the one it's building, else the one being built last,
/// else the one it's on.
fn feature(data: &Path, me: &str, b: &Board) -> Result<u32, String> {
    let brief = crate::workers::link(data, me)
        .map(|l| l.brief)
        .unwrap_or_default();
    if super::builds(&brief) {
        return (b.all().find(|b| picked(b).is_some_and(|p| brief_for(&brief, p))))
            .map(|b| b.id)
            .ok_or_else(|| "The user switched this build to another mockup: yours is over. Change nothing more and end your turn.".into());
    }
    // Its own build first: a pick in another feature since must not take its screen.
    let on = b.having(me);
    let building = |b: &&Board| b.phase == "building";
    Ok((on.filter(building))
        .or(Some(b).filter(building))
        .or(on)
        .unwrap_or(b)
        .id)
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

/// The builder's `built <address>`: the built screen, live in its frame, and the feature built.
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
    let server = super::plain::remember(data, owner, me, url);
    board::update_on(
        &dir,
        |b| b.id == id,
        |b| {
            // Again here: the build may have switched or stopped while its screen was taken.
            feature(data, me, b)?;
            let f = b.frame(&fid).ok_or("The Built frame is gone.")?;
            if f.state == "stopped" {
                return Err("The user stopped the build. End your turn now: the board starts it again when they continue.".into());
            }
            let (shot, _) = cmd::keep(&dir, owner, &fid, &png)?;
            let f = b.frame_mut(&fid).ok_or("The Built frame is gone.")?;
            (f.url, f.shot, f.state, f.step, f.at) =
                (url.into(), Some(shot), "ready".into(), None, now_ms());
            f.server = server.clone().or(f.server.take());
            if b.agent(me).is_none() {
                b.add_agent(me, "builder", &fid, "Builder", "");
            }
            if let Some(a) = b.agent_mut(me) {
                (a.state, a.line) = ("idle".into(), "Built".into());
            }
            b.phase = "built".into();
            Ok(())
        },
    )?;
    Ok("The build is on the board beside its mockup. End your turn by naming, in plain words, only what you left different from it on purpose.".into())
}

/// Whether builder worker `wid` already merged commits into its base branch.
fn already_merged(data: &Path, wid: &str) -> bool {
    let dir = core::session_dir(data, wid);
    if crate::workers::link(data, wid).is_some_and(|l| l.last["merged"] == true) {
        return true;
    }
    if crate::workers::read_json::<serde_json::Value>(&dir.join("merge.json"))
        .is_some_and(|m| m["state"] == "merged")
    {
        return true;
    }
    let merged_rec = |rec: &Path| {
        let Some(lands) = core::worktrees::lands(rec).ok().flatten() else {
            return false;
        };
        let Some(branch) = lands.branch.as_deref() else {
            return false;
        };
        let ahead = crate::workers::git(
            &lands.repo.to_string_lossy(),
            &[
                "rev-list",
                "--count",
                &format!("{}..{branch}", lands.base_commit),
            ],
        )
        .and_then(|n| n.trim().parse::<u64>().ok())
        .unwrap_or(0);
        ahead > 0 && core::worktrees::merged(rec).unwrap_or(false)
    };
    merged_rec(&dir)
        || core::folder::claims(&dir)
            .iter()
            .any(|(_, r)| merged_rec(r))
}

/// Stops building `frame` (the picked direction or its Built frame): ends its builder, drops its
/// unmerged work, clears the pick and removes the Built frame so the board is as before Build this.
/// Refuses without undoing if the builder already merged or didn't stop.
pub(super) fn cancel(data: &Path, session: &str, frame: &str) -> Result<Board, String> {
    let dir = core::session_dir(data, session);
    let b = board::read_on(&dir, |b| b.has(frame)).ok_or(cmd::NONE)?;
    let fid = b.id;
    let is_building =
        b.picked.as_deref() == Some(frame) || b.frame(frame).is_some_and(|f| f.kind == "built");
    if !is_building {
        return Err("That frame isn't being built.".into());
    }
    let mut builders: Vec<String> = (b.agents.iter())
        .filter(|a| a.role == "builder" && a.id != session)
        .map(|a| a.id.clone())
        .collect();
    for r in crate::workers::records(data, session) {
        if awaits(&b, &r.brief).is_some() && !builders.contains(&r.wid) {
            builders.push(r.wid);
        }
    }
    if builders.iter().any(|w| already_merged(data, w))
        || (b.phase == "built" && builders.is_empty())
    {
        return Err("This build already merged, so stopping it won't undo those changes.".into());
    }
    // One whose worker was deleted has nothing left to stop.
    builders.retain(|w| crate::workers::record(data, session, w).is_some());
    let before = b.clone();
    let build = |b: &Board| {
        let built = b.frames.iter().filter(|f| f.kind == "built");
        let built: Vec<String> = built.map(|f| f.id.clone()).collect();
        (b.id, b.picked.clone(), b.build_cid.clone(), built)
    };
    let stop_builders = |ids: &[String]| -> Result<(), String> {
        if ids.is_empty() {
            return Ok(());
        }
        let mut args = vec!["workers".into(), session.into(), "stop".into()];
        args.extend(ids.iter().cloned());
        let kept = |e: String| format!("The builder didn't stop, so its work was kept: {e}");
        crate::workers::run(data, &args).map_err(|e| kept(e.to_string()))?;
        for w in ids {
            let _ = crate::workers::write_ended(data, w, false);
            let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
            while crate::workers::result_writing(w) && std::time::Instant::now() < until {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            if crate::workers::result_writing(w) {
                return Err(kept("it's still finishing. Try again in a moment.".into()));
            }
        }
        if ids.iter().any(|w| already_merged(data, w)) {
            return Err(
                "This build already merged before it stopped, so its changes weren't undone."
                    .into(),
            );
        }
        for w in ids {
            super::stop::drop_unmerged(data, w);
        }
        Ok(())
    };
    stop_builders(&builders)?;
    let (board, (cid, same)) = board::update(&dir, |b| {
        let at = b.bring(|b| b.id == fid);
        // Another build was picked while this one's builder stopped: that one goes on.
        if build(b) != build(&before) {
            if let Some(i) = at {
                b.swap(i);
            }
            return Ok((None, false));
        }
        let old: Vec<String> = (b.frames.iter())
            .filter(|o| o.kind == "built")
            .map(|o| o.id.clone())
            .collect();
        for oid in &old {
            b.remove_frame(oid);
        }
        b.agents.retain(|a| a.role != "builder");
        b.picked = None;
        let cid = b.build_cid.take();
        let drawing = b
            .frames
            .iter()
            .any(|f| f.kind == "direction" && f.state == "drawing");
        b.phase = if drawing { "designing" } else { "designed" }.into();
        if let Some(i) = at {
            b.swap(i);
        }
        Ok((cid, true))
    })?;
    if !same {
        return Ok(board);
    }
    if let Some(cid) = cid {
        unqueue(data, session, &cid);
    }
    let raced: Vec<String> = crate::workers::records(data, session)
        .into_iter()
        .filter(|r| !builders.contains(&r.wid) && awaits(&before, &r.brief).is_some())
        .map(|r| r.wid)
        .collect();
    if let Err(e) = stop_builders(&raced) {
        eprintln!("brigadierd: board build stop: {e}");
    }
    Ok(board)
}
