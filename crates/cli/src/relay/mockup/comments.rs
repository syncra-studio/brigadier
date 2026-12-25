//! The user's comments on designs: parts of a message, pins on the board once it went, and marks in
//! the one picture of each design its worker gets.

use super::{drafts, gate, talk};
use brigadier_core::board::{self, Board, Frame, Pin};
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::collections::BTreeMap;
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
    let to = dir.file_name().and_then(|n| n.to_str());
    let new = |dir: &Path| board::read(dir).is_some_and(|mut b| b.comment(parts, to));
    let Some(on) =
        (Some(dir.to_path_buf()).filter(|d| new(d))).or_else(|| lead().filter(|d| new(d)))
    else {
        return;
    };
    if let Err(e) = board::update(&on, |b| Ok(b.comment(parts, to))) {
        eprintln!("brigadierd: comments on {}: {e}", on.display());
    }
}

/// The comments still to be dealt with on those of set `b`'s designs and drafts that `its` holds for, as its
/// worker reads them: each design's in one picture, marked by number, or one for each width they were made at.
/// And their numbers, for `told` once it has them.
pub(super) fn marked(dir: &Path, b: &Board, its: impl Fn(&Frame) -> bool) -> (String, Vec<u32>) {
    let (mut out, mut all) = (String::new(), Vec::new());
    for f in drafts::all(b).filter(|f| its(f)) {
        let wide = |p: &Pin| p.w.unwrap_or(f.w).round();
        let mut widths: BTreeMap<u32, Vec<&Pin>> = BTreeMap::new();
        for p in (b.pins.iter()).filter(|p| p.frame == f.id && p.state != "done") {
            widths.entry(wide(p) as u32).or_default().push(p);
        }
        for (width, pins) in widths {
            out += &format!("\n\nOpen comments on {}", f.name);
            if b.last_round().max(b.round()) > 1 {
                out += &format!(" of round {}", f.nth_round());
            }
            out += &format!(", {width} wide");
            out += &match picture(dir, f, width, &pins) {
                (Some(p), true) => format!(", marked by number in {}:", p.display()),
                (Some(p), false) => format!(", its picture without them in {}:", p.display()),
                (None, _) => ":".into(),
            };
            for p in pins {
                all.push(p.n);
                out += &format!(
                    "\n- {}, at {},{}: {}",
                    p.n,
                    p.x.round(),
                    p.y.round(),
                    p.text
                );
            }
        }
    }
    (out, all)
}

/// Set `id`'s worker has comments `all`.
pub(super) fn told(dir: &Path, id: u32, all: &[u32]) {
    let done = board::update_on(
        dir,
        |b| b.id == id,
        |b| {
            let its = |p: &&mut Pin| all.contains(&p.n) && p.state == "open";
            for p in b.pins.iter_mut().filter(its) {
                p.state = "working".into();
            }
            Ok(())
        },
    );
    if let Err(e) = done {
        eprintln!("brigadierd: comments on {}: {e}", dir.display());
    }
}

/// The comments on set `b` that `me`, who draws it, has: a page of its made after this answers them.
/// One that comes later, or that only the chat has, stays open.
pub(super) fn had(b: &Board, owner: &str, me: &str) -> Vec<u32> {
    let has = |p: &&Pin| p.state == "working" || me == owner && p.state == "open";
    b.pins.iter().filter(has).map(|p| p.n).collect()
}

/// Design `f`'s picture, and whether `pins` are marked in it: else the one the board has. It's taken
/// at the width they were made at, as the page may put things elsewhere at another.
fn picture(dir: &Path, f: &Frame, width: u32, pins: &[&Pin]) -> (Option<PathBuf>, bool) {
    let marked = || {
        let url = (f.url.starts_with("mockup://") && f.url.contains('#')).then_some(&f.url)?;
        let pins: Vec<Value> = (pins.iter())
            .map(|p| json!({"n": p.n, "x": p.x.round(), "y": p.y.round()}))
            .collect();
        // `designUrl`'s hash in app/shared/design.ts.
        let pins = json!(pins).to_string().replace('"', "%22");
        let png = gate::capture_at(&format!("{url}&pins={pins}"), width.into()).ok()?;
        let file = (board::dir(dir).join("looks")).join(format!("comments-{}-{width}.png", f.id));
        fs::create_dir_all(file.parent()?).ok()?;
        core::write_atomic(&file, &png).ok()?;
        Some(file)
    };
    match marked() {
        Some(file) => (Some(file), true),
        None => (talk::shot(dir, f), false),
    }
}
