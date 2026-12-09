//! The daemon writer discards queued video for any view that has fallen behind. The last discarded
//! frame asks for a fresh key frame so even a still screen can catch up.

use super::{LAST, WATCHES, Watch, helper, lock};
use serde_json::Value;
use std::io;

const LIMIT: usize = 6;

#[derive(Default)]
pub(super) struct VideoQueue {
    pending: usize,
    dropping: bool,
    waiting_key: bool,
}

pub(super) fn push(w: &mut Watch, id: &str, mut frame: Value) -> bool {
    let q = &mut w.video;
    if q.dropping {
        return true;
    }
    if q.pending >= LIMIT {
        q.dropping = true;
        q.waiting_key = true;
        return true;
    }
    if q.waiting_key && frame["key"] != true && frame["codec"] != "png" {
        return true;
    }
    q.waiting_key = false;
    frame["sim"] = id.into();
    // Other messages are compact JSON. The prefix lives only in the writer's queue.
    if w.out.send(format!("{id}\n{frame}")).is_err() {
        return false;
    }
    q.pending += 1;
    true
}

/// Write a connection's next message. Video retains its slot until the socket write finishes.
pub fn write_queued(line: &str, write: impl FnOnce(&str) -> io::Result<()>) -> io::Result<()> {
    if line.starts_with('{') {
        return write(line);
    }
    let Some((id, frame)) = line.split_once('\n') else {
        return write(line);
    };
    let current = lock(&WATCHES)
        .as_ref()
        .and_then(|all| all.get(id))
        .is_some_and(|w| !w.video.dropping);
    if current {
        write(frame)?;
    }
    if let Some(req) = drained(id) {
        // The writer also sends replies, so it must never wait for the helper's pipe.
        std::thread::spawn(move || {
            let _ = helper::post(req);
        });
    }
    Ok(())
}

fn drained(id: &str) -> Option<Value> {
    let mut all = lock(&WATCHES);
    let w = all.as_mut()?.get_mut(id)?;
    w.video.pending -= 1;
    if !w.video.dropping || w.video.pending != 0 {
        return None;
    }
    w.video.dropping = false;
    if let Some(frame) = lock(&LAST)
        .as_ref()
        .and_then(|last| last.get(&w.stream))
        .cloned()
    {
        push(w, id, frame);
        return None;
    }
    let mut req = w.target.clone();
    req["op"] = "keyframe".into();
    req["watch"] = w.stream.as_str().into();
    Some(req)
}
