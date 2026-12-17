//! The owner's and agents' input to an emulator: touches, keys and text, on its gRPC.

use super::{Emu, lock, pb, words};
use pb::keyboard_event::KeyEventType;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

/// By emulator, when its owner last took it over, in the order requests came; each request is
/// stamped with that order as it comes, before it waits in its emulator's queue.
static TAKEN: Mutex<Option<HashMap<String, u64>>> = Mutex::new(None);
static CAME: AtomicU64 = AtomicU64::new(1);

/// An emulator's requests in order. When a drag falls behind, skip superseded moves; the owner's
/// text typed meanwhile goes as one, so a burst is one paste, not several racing the guest's clipboard.
pub(super) async fn run_queue(mut rx: tokio::sync::mpsc::UnboundedReceiver<Value>) {
    let mut next = None;
    let moved = |r: &Value| {
        r["id"].is_null() && r["op"] == "press" && r["phase"] == "move" && r["confirm"] != true
    };
    let typed = |r: &Value| r["id"].is_null() && r["op"] == "keys" && r["text"].is_string();
    while let Some(mut req) = match next.take() {
        None => rx.recv().await,
        req => req,
    } {
        if moved(&req) {
            next = rx.try_recv().ok();
            if next.as_ref().is_some_and(moved) {
                continue;
            }
        }
        while typed(&req) {
            let Ok(more) = rx.try_recv() else { break };
            if !typed(&more) {
                next = Some(more);
                break;
            }
            req["text"] = format!(
                "{}{}",
                req["text"].as_str().unwrap_or(""),
                more["text"].as_str().unwrap_or("")
            )
            .into();
        }
        super::reply(&req, super::handle(&req).await);
    }
}

/// Stamps a request as it comes. The owner's input (the view's, marked `owner` and posted with no
/// id: a press or two fingers down, a key, a button or the menus' Shake) takes the emulator over
/// then, not when its turn in the queue comes, so an agent's gesture ahead of it stops at its next
/// step.
pub(super) fn came(req: &mut Value) {
    let at = CAME.fetch_add(1, Ordering::Relaxed);
    req["came"] = at.into();
    let down = |p: &Value| p["down"] != false;
    let owner = (req["owner"] == true || req["id"].is_null())
        && match req["op"].as_str() {
            Some("press") => req["phase"] == "down",
            Some("touches") => req["points"].as_array().is_some_and(|p| p.iter().any(down)),
            Some("key" | "keys" | "take") => true,
            Some("button") => req["phase"] != "up",
            _ => false,
        };
    if owner {
        let grpc = req["grpc"].as_str().unwrap_or("").to_string();
        lock(&TAKEN).get_or_insert_default().insert(grpc, at);
    }
}

/// Whether the owner took the emulator over since this agent's request came.
pub(super) fn taken(req: &Value) -> bool {
    let at = req["came"].as_u64().unwrap_or(0);
    (lock(&TAKEN).as_ref()).and_then(|t| t.get(req["grpc"].as_str().unwrap_or("")).copied())
        > Some(at)
}

/// The owner's live input goes on one stream per emulator, as Android Studio's: in order, without a
/// call for each event; one that ended opens again with the next event. An agent's is a call each, so
/// a failure is heard and the daemon goes by adb instead (droid.rs).
pub(super) async fn send(e: &Emu, ev: pb::input_event::Type, live: bool) -> Result<(), String> {
    use pb::input_event::Type;
    if !live {
        let mut c = e.client.clone();
        let sent = match ev {
            Type::KeyEvent(k) => c.send_key(k).await.map(drop),
            Type::TouchEvent(t) => c.send_touch(t).await.map(drop),
            _ => Ok(()),
        };
        return sent.map_err(words);
    }
    let mut ev = pb::InputEvent { r#type: Some(ev) };
    let mut tx = lock(&e.input);
    if let Some(t) = tx.as_ref() {
        match t.send(ev) {
            Ok(()) => return Ok(()),
            Err(back) => ev = back.0,
        }
    }
    let (t, rx) = tokio::sync::mpsc::unbounded_channel();
    let mut client = e.client.clone();
    let slot = e.input.clone();
    let handle = t.clone();
    tokio::spawn(async move {
        let events = tokio_stream::wrappers::UnboundedReceiverStream::new(rx);
        if let Err(s) = client.stream_input_event(events).await {
            eprintln!("input: {}", words(s));
        }
        let mut current = lock(&slot);
        if current.as_ref().is_some_and(|s| s.same_channel(&handle)) {
            *current = None;
        }
    });
    t.send(ev).map_err(|_| "The input stream didn't open.")?;
    *tx = Some(t);
    Ok(())
}

pub(super) async fn key(e: &Emu, key: &str, kind: KeyEventType, live: bool) -> Result<(), String> {
    let ev = pb::KeyboardEvent {
        event_type: kind as i32,
        key: key.into(),
        ..Default::default()
    };
    send(e, pb::input_event::Type::KeyEvent(ev), live).await
}

/// Keys held down around the last: `cmd+a`, `shift+tab`.
pub(super) async fn combo(e: &Emu, keys: &[String], live: bool) -> Result<(), String> {
    let Some((last, held)) = keys.split_last() else {
        return Err("No key given.".into());
    };
    for m in held {
        key(e, m, KeyEventType::Keydown, live).await?;
    }
    let sent = key(e, last, KeyEventType::Keypress, live).await;
    for m in held.iter().rev() {
        key(e, m, KeyEventType::Keyup, live).await?;
    }
    sent
}

pub(super) async fn touch(e: &Emu, x: i32, y: i32, down: bool, live: bool) -> Result<(), String> {
    let touch = pb::Touch {
        x,
        y,
        identifier: 0,
        pressure: i32::from(down),
        expiration: pb::touch::EventExpiration::NeverExpire as i32,
        ..Default::default()
    };
    let ev = pb::TouchEvent {
        touches: vec![touch],
        display: 0,
    };
    send(e, pb::input_event::Type::TouchEvent(ev), live).await
}

/// A failure after part of the input went: the daemon mustn't send it all again by adb (droid.rs).
/// One finger along `points` over `ms`, `taps` times, 80 ms apart as a finger's double-tap: one
/// point is a tap.
pub(super) async fn stroke(
    e: &Emu,
    points: &[(i32, i32)],
    ms: f64,
    taps: u64,
) -> Result<(), String> {
    let (Some(first), Some(last)) = (points.first(), points.last()) else {
        return Err("No points.".into());
    };
    let step = std::time::Duration::from_millis((ms / (points.len().max(2) - 1) as f64) as u64);
    touch(e, first.0, first.1, true, false).await?;
    let rest = async {
        for n in 0..taps {
            if n > 0 {
                tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                touch(e, first.0, first.1, true, false).await?;
            }
            for p in &points[1..] {
                tokio::time::sleep(step).await;
                touch(e, p.0, p.1, true, false).await?;
            }
            touch(e, last.0, last.1, false, false).await?;
        }
        Ok(())
    };
    rest.await.map_err(partly)
}

pub(super) fn partly(e: String) -> String {
    format!("{e}; part of it was sent, so it may or may not have been done: read the screen again.")
}

/// An agent's text: printable ASCII as key events; anything else pasted from the clipboard, which is
/// put back after (the emulator's keyboard has no keys for it). Not after the owner's (`live`): the
/// guest hears clipboards late, so putting one back would race the next letter they type.
pub(super) async fn text(e: &Emu, text: &str, live: bool) -> Result<(), String> {
    if text.chars().all(|c| (' '..='~').contains(&c)) {
        let chars: Vec<char> = text.chars().collect();
        // The proto warns against more than ~1 kB a call.
        for (i, part) in chars.chunks(500).enumerate() {
            let ev = pb::KeyboardEvent {
                text: part.iter().collect(),
                ..Default::default()
            };
            let sent = send(e, pb::input_event::Type::KeyEvent(ev), live).await;
            sent.map_err(|err| if i > 0 { partly(err) } else { err })?;
        }
        return Ok(());
    }
    let mut c = e.client.clone();
    let was = match live {
        true => None,
        false => c.get_clipboard(()).await.ok().map(|r| r.into_inner()),
    };
    c.set_clipboard(pb::ClipData { text: text.into() })
        .await
        .map_err(words)?;
    // The guest hears the host's clipboard a moment later: 150 ms was too soon on a busy emulator.
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    let pasted = combo(e, &["Control".into(), "v".into()], live).await;
    // A busy app reads the clipboard well after the keys land: changing it sooner pastes the next
    // text. Text typed meanwhile queues up and goes as one paste.
    tokio::time::sleep(std::time::Duration::from_millis(1000)).await;
    if let Some(was) = was {
        let _ = c.set_clipboard(was).await;
    }
    pasted
}

/// The agent's points, read on the screen as the guest shows it turned `turns` quarters to the
/// left (`screen` its size as read), in the panel's own pixels, which the emulator's touches are in:
/// `size`, the panel's upright.
pub(crate) fn panel(
    (nw, nh): (f64, f64),
    screen: Option<(f64, f64)>,
    points: &Value,
    turns: i64,
) -> Vec<(i32, i32)> {
    let (dw, dh) = if turns % 2 == 1 { (nh, nw) } else { (nw, nh) };
    let (w, h) = screen.unwrap_or((dw, dh));
    (points.as_array().into_iter().flatten())
        .map(|p| {
            let x = (p[0].as_f64().unwrap_or(0.0) * dw / w).clamp(0.0, dw - 1.0);
            let y = (p[1].as_f64().unwrap_or(0.0) * dh / h).clamp(0.0, dh - 1.0);
            let (px, py) = match turns {
                1 => (nw - 1.0 - y, x),
                2 => (nw - 1.0 - x, nh - 1.0 - y),
                3 => (y, nh - 1.0 - x),
                _ => (x, y),
            };
            (px as i32, py as i32)
        })
        .collect()
}
