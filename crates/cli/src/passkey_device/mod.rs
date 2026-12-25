//! `brigadier browser - passkey-device`: one passkey request answered by a phone (its QR code), a USB security
//! key or Apple's own window, which main opens for it. Electron's main process runs it, writes the request as the
//! first line of stdin, and hears one JSON event a line. It ends with its answer, on `cancel`, or with its stdin, and
//! the system lets Bluetooth and the key go then.

mod apple;
mod ctap;
mod extensions;
mod large_blobs;
mod noise;
mod phone;
mod pin_protocol;
mod usb;

use brigadier::browser::passkeys::{Ask, Refusal};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{BufRead, Write};
use std::process;
use std::sync::mpsc;

#[derive(Deserialize)]
struct Request {
    /// `apple`, `qr` or `usb`.
    mode: String,
    #[serde(flatten)]
    ask: Ask,
}

/// What didn't work, in the user's words; the page hears of it only where it ends the request.
fn failed(why: impl Into<String>) -> Refusal {
    Refusal::new("NotAllowedError", why)
}

fn random<const N: usize>() -> Result<[u8; N], Refusal> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|e| failed(format!("No random bytes: {e}")))?;
    Ok(bytes)
}

/// One event for main. With nobody left to hear it, the work is over too.
fn tell(event: Value) {
    let mut out = std::io::stdout();
    if writeln!(out, "{event}").and_then(|()| out.flush()).is_err() {
        process::exit(1);
    }
}

fn status(status: &str) {
    tell(json!({"event": "status", "status": status}));
}

/// The key's PIN or Apple's answer, as main passes it on. `cancel` and the end of stdin stop everything at once.
fn listen(heard: mpsc::Sender<String>) {
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Ok(said) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let given = match said["cmd"].as_str() {
            Some("cancel") => break,
            Some("pin") => said["pin"].as_str(),
            Some("apple") => said["answer"].as_str(),
            _ => None,
        };
        if let Some(given) = given {
            drop(heard.send(given.to_owned()));
        }
    }
    process::exit(0);
}

fn answer() -> Result<Value, Refusal> {
    let mut line = String::new();
    let unread = || Refusal::new("TypeError", "The passkey request can't be read.");
    (std::io::stdin().read_line(&mut line)).map_err(|_| unread())?;
    let request: Request = serde_json::from_str(&line).map_err(|_| unread())?;
    let rt = tokio::runtime::Runtime::new().map_err(|e| failed(e.to_string()))?;
    let asked = ctap::Asked::new(request.ask)?;
    // Only now: two readers of one stdin would split its lines.
    let (heard, said) = mpsc::channel();
    std::thread::spawn(move || listen(heard));
    match request.mode.as_str() {
        "apple" => apple::answer(asked, said),
        "qr" => phone::answer(&rt, &asked),
        "usb" => usb::answer(&rt, &asked, said),
        _ => Err(unread()),
    }
}

pub fn run() -> ! {
    let ended = answer();
    match &ended {
        Ok(response) => tell(json!({"event": "done", "response": response})),
        Err(refusal) => {
            let mut event = refusal.json();
            event["event"] = json!("error");
            tell(event);
        }
    }
    process::exit(i32::from(ended.is_err()));
}
