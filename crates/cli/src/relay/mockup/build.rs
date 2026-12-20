//! Build: the picked direction, an empty Built frame beside it, and the reviewed build's phase.

use brigadier_core::board::{Board, Frame, GAP, Part};

/// Picks `frame` to build: an empty Built frame goes right beside it, pushing the frames after it
/// along. Returns the lead's build request, as the owner's message, and the other designers to stop.
pub(super) fn pick(b: &mut Board, frame: &str, at: u64) -> Result<(String, Vec<String>), String> {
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
        step: Some("Waiting for the build".into()),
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
    let level = match f.level {
        0 => "It uses only the project's own components.",
        1 => "It uses the project's components plus a few new pieces in their style.",
        _ => "It is a new look.",
    };
    let line = format!(
        "Build the \"{}\" mockup from the Mockups board for real in the app. Its page is {page}; read it for the layout, the words and the styles. {level}\nHand it to a worker, and have them run `brigadier mockup built <address>` with the built screen's local address once it runs: a reviewer then compares it with the mockup and pins what differs on the board.",
        f.name
    );
    Ok((line, stop))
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
