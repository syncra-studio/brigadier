//! Owner input on a view streamed over adb, on the same shell as agent input.

use super::{kept, keycode};
use crate::sim::{live, lock};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::mpsc::{Receiver, Sender, channel};

struct Input {
    args: Vec<String>,
    view: Option<String>,
    op: Value,
    confirm: bool,
    moved: bool,
}

static QUEUES: Mutex<Option<HashMap<String, Sender<Input>>>> = Mutex::new(None);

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
        Some("keys") => {
            let text = req["text"].as_str().unwrap_or("");
            args.extend(["text".into(), text.replace(' ', "%s")]);
        }
        Some("button") if req["phase"] == "up" => return Ok(()),
        Some("button") => {
            let code = keycode(req["name"].as_str().unwrap_or("")).ok_or(unsupported)?;
            args.extend(["keyevent".into(), code]);
        }
        _ => return Err(unsupported.into()),
    }
    lock(&QUEUES)
        .get_or_insert_default()
        .entry(serial.into())
        .or_insert_with(|| {
            let (send, recv) = channel();
            let serial = serial.to_string();
            std::thread::spawn(move || run(&serial, recv));
            send
        })
        .send(Input {
            args,
            view: req["view"].as_str().map(String::from),
            op: req["op"].clone(),
            confirm: req["confirm"] == true,
            moved,
        })
        .map_err(|_| "The emulator's input queue stopped.".into())
}

fn run(serial: &str, recv: Receiver<Input>) {
    let mut next = None;
    let coalesce = |input: &Input| input.moved && !input.confirm;
    while let Some(input) = next.take().or_else(|| recv.recv().ok()) {
        if coalesce(&input) {
            next = recv.try_recv().ok();
            if next.as_ref().is_some_and(coalesce) {
                continue;
            }
        }
        let args: Vec<&str> = input.args.iter().map(String::as_str).collect();
        let result = kept::run(serial, &args, 5);
        if let Some(view) = input.view.filter(|_| result.is_err() || input.confirm) {
            live::event(
                json!({"ev": "input", "view": view, "op": input.op, "ok": result.is_ok(), "error": result.err()}),
            );
        } else if let Err(error) = result {
            eprintln!("sim: {serial}: {error}");
        }
    }
}
