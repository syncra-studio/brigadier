//! What the app asks of a session's board (app/shared/mockup.ts `BoardAsk`):
//! `mockup <session> <verb> <json of the rest>`. Each changes the board under its lock and answers
//! at once; what it tells the board's agents goes off the caller's thread. `wake` alone waits: its
//! answer is a page's server up. A comment comes with a message instead (`comments`).

use super::build::{self, By};
use super::{app, old, pages, plain, rounds, stop};
use brigadier_core::board;
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

const GONE: &str = "That frame is gone.";

fn frame_of(v: &Value) -> Result<String, String> {
    v["frame"]
        .as_str()
        .filter(|f| !f.is_empty())
        .map(String::from)
        .ok_or_else(|| "Name a frame.".into())
}

fn feature_of(v: &Value) -> Option<u64> {
    v["feature"]
        .as_u64()
        .or_else(|| v["feature"].as_str().and_then(|s| s.parse().ok()))
}

/// The feature currently shown in front on a Mockups tab, from `focus.json`.
fn focused_feature(dir: &Path) -> Option<u64> {
    let focus = core::message::context::focus(dir);
    let from_mockup = focus["mockup"]["feature"].as_u64().or_else(|| {
        focus["mockup"]["feature"]
            .as_str()
            .and_then(|s| s.parse().ok())
    });
    from_mockup.or_else(|| {
        (focus["tab"]["kind"] == "mockups")
            .then(|| focus["tab"]["target"].as_str()?.parse().ok())
            .flatten()
    })
}

pub(super) fn run(data: &Path, session: &str, verb: &str, v: &Value) -> io::Result<Value> {
    let dir = core::session_dir(data, session);
    let done = match verb {
        // Without `start` it only says whether the page answers.
        // A design from before packed pages gets one first; it needs no server then.
        "wake" => frame_of(v).and_then(|f| match old::renew(data, session, &f) {
            Ok(true) => Ok(()),
            _ if v["start"] == true => plain::wake(data, session, &f, plain::Start::Always),
            _ => plain::wake(data, session, &f, plain::Start::Never),
        }),
        "failed" => frame_of(v).and_then(|f| {
            let of = |k: &str| v[k].as_str().unwrap_or("");
            pages::failed(data, session, &f, of("url"), of("error"))
        }),
        "build" => frame_of(v)
            .and_then(|f| build::start(data, session, &f, By::Click))
            .map(drop),
        // The unfinished rest of `frame`'s round is drawn, in that round.
        "continue" => frame_of(v).and_then(|f| go_on(data, session, f)),
        "stop" => halt(data, session, &dir, v),
        // Its tab came in front.
        "seen" => board::update_on(
            &dir,
            |b| Some(u64::from(b.id)) == feature_of(v),
            |b| {
                b.unseen &= feature_of(v) != Some(u64::from(b.id));
                Ok(())
            },
        )
        .map(drop),
        _ => Err(format!("Unknown mockup verb: {verb}")),
    };
    done.map_err(io::Error::other)?;
    Ok(json!({"ok": true, "board": app::board(&dir)}))
}

/// Continue and Try again on a design: answered once the board shows it, or with why not.
fn go_on(data: &Path, session: &str, frame: String) -> Result<(), String> {
    let (data, session) = (data.to_path_buf(), session.to_string());
    let (tell, told) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let on = || drop(tell.send(Ok(())));
        let done = super::go_on::go_on(&data, &session, &frame, By::Click, on);
        let _ = tell.send(done.map(drop));
    });
    told.recv().map_err(|e| e.to_string())?
}

/// Stop: a frame's agents, a named or focused feature's, or every one's when none is scoped. A build
/// not done yet goes with its Stop; a change to one already built stops alone and the build stays.
fn halt(data: &Path, session: &str, dir: &Path, v: &Value) -> Result<(), String> {
    let (mut live, mut ended) = (Vec::new(), Vec::new());
    // What a Stop ended, for the chat: nothing where it changed nothing.
    let mut said = |was: Vec<String>, b: &board::Board| {
        let now = stop::doing(b);
        ended.extend(was.into_iter().filter(|w| !now.contains(w)));
    };
    if let Some(fid) = v["frame"].as_str().filter(|f| !f.is_empty()) {
        let b = board::read_on(dir, |b| b.has(fid)).ok_or(super::cmd::NONE)?;
        let f = b.frame(fid).ok_or(GONE)?;
        let built = b.frames.iter().rev().find(|f| f.kind == "built");
        if built.is_some_and(|o| {
            o.state != "ready" && (o.id == f.id || b.picked.as_deref() == Some(fid))
        }) {
            return stop::cancel(data, session, fid);
        }
        board::update_on(
            dir,
            |b| b.has(fid),
            |b| {
                let was = stop::doing(b);
                stop::mark_frame(dir, b, fid, &mut live);
                said(was, b);
                rounds::clear_looks(dir, b);
                Ok(())
            },
        )?;
    } else {
        let all = v["all"] == true;
        let one = feature_of(v).or_else(|| focused_feature(dir).filter(|_| !all));
        board::update(dir, |b| {
            if feature_of(v).is_some() && !b.all().any(|b| Some(u64::from(b.id)) == one) {
                return Err("That feature is gone.".into());
            }
            // The one in front may be gone by now: then all of them.
            let one = one.filter(|id| b.all().any(|b| u64::from(b.id) == *id));
            b.each(|b| {
                if one.is_none_or(|id| id == u64::from(b.id)) {
                    let was = stop::doing(b);
                    stop::mark(dir, b, None, &mut live);
                    said(was, b);
                }
            });
            rounds::clear_looks(dir, b);
            Ok(())
        })?;
    }
    stop::stop(data, session, &live);
    if !ended.is_empty() {
        super::press(data, session, &format!("Stopped {}", ended.join(" and ")));
    }
    Ok(())
}
