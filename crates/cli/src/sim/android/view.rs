//! Owner input on a view streamed over adb, on the same shell as agent input.

use super::{kept, keycode};
use crate::sim::lock;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::mpsc::{Sender, channel};
use std::time::{Duration, Instant};

struct Queue {
    send: Sender<Vec<String>>,
    last: Option<Instant>,
}

static QUEUES: Mutex<Option<HashMap<String, Queue>>> = Mutex::new(None);

pub(in crate::sim) fn post(req: &Value) -> Result<(), String> {
    let serial = req["serial"].as_str().ok_or("No emulator given.")?;
    let unsupported =
        "Not sent: this action needs gRPC. Boot the emulator from Brigadier to use it.";
    let mut args = vec!["input".to_string()];
    let mut moved = false;
    match req["op"].as_str() {
        Some("press") => {
            let at = |k: &str, n: &str| {
                let size = req["full"][n]
                    .as_f64()
                    .ok_or("The screen size hasn't arrived. Try the touch again.")?;
                let fraction = req[k].as_f64().unwrap_or_default().clamp(0.0, 1.0);
                Ok::<_, String>(((fraction * size) as u32).to_string())
            };
            let phase = match req["phase"].as_str() {
                Some("down") => "DOWN",
                Some("up") => "UP",
                _ => "MOVE",
            };
            moved = phase == "MOVE";
            args.extend([
                "motionevent".into(),
                phase.into(),
                at("x", "w")?,
                at("y", "h")?,
            ]);
        }
        Some("key") => {
            let k = req["key"].as_str().unwrap_or("");
            let code = match k {
                "Delete" => Some("KEYCODE_FORWARD_DEL".into()),
                "Home" => Some("KEYCODE_MOVE_HOME".into()),
                "End" => Some("KEYCODE_MOVE_END".into()),
                "ArrowUp" => keycode("up"),
                "ArrowDown" => keycode("down"),
                "ArrowLeft" => keycode("left"),
                "ArrowRight" => keycode("right"),
                _ if k.chars().count() != 1 => keycode(k),
                _ => None,
            };
            if let Some(code) = code {
                args.extend(["keyevent".into(), code]);
            } else if k.chars().count() == 1 {
                args.extend(["text".into(), k.replace(' ', "%s")]);
            } else {
                return Err(unsupported.into());
            }
        }
        Some("button") if req["phase"] == "up" => return Ok(()),
        Some("button") => {
            let code = keycode(req["name"].as_str().unwrap_or("")).ok_or(unsupported)?;
            args.extend(["keyevent".into(), code]);
        }
        _ => return Err(unsupported.into()),
    }
    let mut queues = lock(&QUEUES);
    let queue = queues
        .get_or_insert_default()
        .entry(serial.into())
        .or_insert_with(|| {
            let (send, recv) = channel::<Vec<String>>();
            let serial = serial.to_string();
            std::thread::spawn(move || {
                for args in recv {
                    let args: Vec<&str> = args.iter().map(String::as_str).collect();
                    if let Err(error) = kept::run(&serial, &args, 5) {
                        eprintln!("sim: {serial}: {error}");
                    }
                }
            });
            Queue { send, last: None }
        });
    if !moved
        || queue
            .last
            .is_none_or(|at| at.elapsed() >= Duration::from_millis(30))
    {
        queue
            .send
            .send(args)
            .map_err(|_| "The emulator's input queue stopped.")?;
        queue.last = Some(Instant::now());
    }
    Ok(())
}
