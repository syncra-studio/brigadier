//! The user's comments on designs: parts of a message, pins on the board once it went, and marks in
//! the one picture of each design its worker gets.

use super::{gate, talk};
use brigadier_core::board::{self, Board, Frame, Pin};
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

/// Pins the comments in a message of session `dir`'s, or of its worker `to`, once its agent has it
/// under `cid`: on that session's board, or its lead's for a worker.
pub(crate) fn pin(dir: &Path, to: Option<&str>, parts: &Value, cid: &str) {
    let mut all = parts["parts"].as_array().into_iter().flatten();
    if !all.any(|p| p["kind"] == "design") {
        return;
    }
    let dir = &to.map_or_else(|| dir.to_path_buf(), |wid| dir.with_file_name(wid));
    // Refused, or still its agent's to give back: its chips come back, so it leaves no pin.
    let went = core::fold(dir, true).is_ok_and(|core::Folded { fold: f, .. }| {
        let refused =
            (f.replies.get(cid)).is_some_and(|r| r["error"].is_string() && r["how"].is_null());
        let held = f
            .waiting
            .iter()
            .any(|w| w.inbox && w.cid.as_deref() == Some(cid));
        f.cids.contains_key(cid) && !refused && !held
    });
    if !went {
        return;
    }
    let lead = || {
        let (id, data) = (dir.file_name()?.to_str()?, dir.parent()?.parent()?);
        Some(core::session_dir(
            data,
            &crate::workers::link(data, id)?.parent,
        ))
    };
    let new = |dir: &Path| board::read(dir).is_some_and(|mut b| b.comment(parts));
    let Some(on) =
        (Some(dir.to_path_buf()).filter(|d| new(d))).or_else(|| lead().filter(|d| new(d)))
    else {
        return;
    };
    if let Err(e) = board::update(&on, |b| Ok(b.comment(parts))) {
        eprintln!("brigadierd: comments on {}: {e}", on.display());
    }
}

/// The open comments on set `b`'s designs, or on `only` one of them, as its worker reads them:
/// each design's in one picture, marked by number.
pub(super) fn marked(dir: &Path, b: &Board, only: Option<&str>) -> String {
    let mut out = String::new();
    for f in (b.frames.iter()).filter(|f| f.kind == "direction" && only.is_none_or(|o| o == f.id)) {
        let open = |p: &&Pin| p.frame == f.id && p.state == "open";
        let pins: Vec<&Pin> = b.pins.iter().filter(open).collect();
        if pins.is_empty() {
            continue;
        }
        out += &format!("\n\nOpen comments on {}", f.name);
        out += &match picture(dir, f, &pins) {
            (Some(p), true) => format!(", marked by number in {}:", p.display()),
            (Some(p), false) => format!(", its picture without them in {}:", p.display()),
            (None, _) => ":".into(),
        };
        for p in pins {
            let (x, y) = (p.x.round(), p.y.round());
            let on = (p.w.zip(p.h)).map_or(String::new(), |(w, h)| {
                format!(" on {} by {}", w.round(), h.round())
            });
            out += &format!("\n- {}, at {x},{y}{on}: {}", p.n, p.text);
        }
    }
    out
}

/// Design `f`'s picture, and whether `pins` are marked in it: else the one the board has.
fn picture(dir: &Path, f: &Frame, pins: &[&Pin]) -> (Option<PathBuf>, bool) {
    let marked = || {
        let url = (f.url.starts_with("mockup://") && f.url.contains('#')).then_some(&f.url)?;
        // Where the spot is at the size its picture is taken, which may not be the one it was made at.
        let to = |at: f64, was: Option<f64>, now: f64| {
            (at * was.filter(|_| now > 0.0).map_or(1.0, |was| now / was)).round()
        };
        let pins: Vec<Value> = (pins.iter())
            .map(|p| json!({"n": p.n, "x": to(p.x, p.w, f.w), "y": to(p.y, p.h, f.h)}))
            .collect();
        // `designUrl`'s hash in app/shared/design.ts.
        let pins = json!(pins).to_string().replace('"', "%22");
        let (png, _) = gate::capture(&format!("{url}&pins={pins}"), f.w < 600.0).ok()?;
        let file = (board::dir(dir).join("looks")).join(format!("comments-{}.png", f.id));
        fs::create_dir_all(file.parent()?).ok()?;
        core::write_atomic(&file, &png).ok()?;
        Some(file)
    };
    match marked() {
        Some(file) => (Some(file), true),
        None => (talk::shot(dir, f), false),
    }
}
