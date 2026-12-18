//! Voice integration (`mods/voice/`) [D151]: turns recorded clips into text offline with Parakeet
//! TDT 0.6B v3 through the separate `brigadier-voice` helper. The model (and, in packaged builds,
//! the signed helper pinned by `voice.json`) download on install to `<data>/mods/voice/`, verified
//! by sha256/cdhash. Both apps send the same `voice` command.

mod helper;

use brigadier_core::adapters::setup;
use brigadier_core::mods::{self, Manifest, State as ModState};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use std::{fs, thread};

const URL: &str = "https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/resolve/main/parakeet-tdt-0.6b-v3-Q5_K_M.gguf";
const SHA256: &str = "cc722e76adc1a629fc0b2535de879d99b8160d07ad4c0215e2ca7d7ea0ae4b8f";
pub const SIZE: u64 = 548_946_272;
const FILE: &str = "parakeet-tdt-0.6b-v3-Q5_K_M.gguf";
const OFFLINE: &str =
    "Couldn't download the voice model. Check that this computer is online, then try again.";
const MISMATCH: &str = "The voice model's download didn't match the one Brigadier expects, so it wasn't used. Try again.";

enum Fetch {
    Idle,
    Running(u64),
    Failed(String),
}

struct Helper {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
}

static FETCH: Mutex<Fetch> = Mutex::new(Fetch::Idle);
static HELPER: Mutex<Option<Helper>> = Mutex::new(None);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn dir(data: &Path) -> PathBuf {
    mods::mod_dir(data, "voice")
}

/// First-party manifest written when Voice is installed or migrated.
pub fn manifest_value() -> Manifest {
    Manifest {
        id: "voice".into(),
        name: "Voice".into(),
        version: env!("CARGO_PKG_VERSION").into(),
        tier: "first_party".into(),
        line: "Dictate messages offline in 25 European languages".into(),
        about: "Turns speech into text locally on this computer using Parakeet TDT 0.6B v3 (549 MB). Works offline in the composer and from your paired phone; audio never leaves your computer.".into(),
        maker: "Brigadier".into(),
        verb: None,
        exec: None,
        help: None,
        skills: vec![],
        mcp: None,
        source: None,
    }
}

/// Moves a pre-mods `<data>/voice/` model into `<data>/mods/voice/` once so existing users keep it.
fn migrate(data: &Path) {
    let old = data.join("voice");
    let old_model = old.join(FILE);
    let root = dir(data);
    if !old_model.is_file() || root.join(FILE).is_file() {
        return;
    }
    if fs::create_dir_all(&root).is_ok() && fs::rename(&old_model, root.join(FILE)).is_ok() {
        let _ = mods::save_manifest(&root, &manifest_value());
        if !root.join("state.json").is_file() {
            let _ = mods::save_state(&root, &ModState::default());
        }
        let _ = fs::remove_dir_all(&old);
    }
}

fn ensure_meta(data: &Path) -> io::Result<()> {
    let root = dir(data);
    fs::create_dir_all(&root)?;
    if !root.join("mod.json").is_file() {
        mods::save_manifest(&root, &manifest_value())?;
    }
    if !root.join("state.json").is_file() {
        mods::save_state(&root, &ModState::default())?;
    }
    Ok(())
}

pub fn is_installed(data: &Path) -> bool {
    migrate(data);
    let root = dir(data);
    root.join("mod.json").is_file() || root.join(FILE).is_file()
}

pub fn is_on(data: &Path) -> bool {
    migrate(data);
    mods::load(data, "voice").is_some_and(|m| m.state.on)
}

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    migrate(data);
    match args.get(1).map(String::as_str) {
        Some("status") => Ok(status(data)),
        Some("get") => {
            install(data)?;
            Ok(status(data))
        }
        Some("remove") => {
            remove(data)?;
            Ok(status(data))
        }
        Some("transcribe") => transcribe(data, args.get(2).map_or("", |s| s)),
        _ => Err(io::Error::other(
            "usage: brigadier voice status|get|remove|transcribe <base64 clip>",
        )),
    }
}

/// The voice integration's live state, for both the composer mic and Extensions.
pub fn status(data: &Path) -> Value {
    migrate(data);
    let installed = is_installed(data);
    let on = is_on(data);
    let root = dir(data);
    if root.join(FILE).is_file() && helper::ready(&root) {
        return json!({"ok": true, "state": "ready", "done": SIZE, "size": SIZE, "installed": installed, "on": on});
    }
    match &*lock(&FETCH) {
        Fetch::Running(done) => {
            json!({"ok": true, "state": "downloading", "done": done, "size": SIZE, "installed": installed, "on": on})
        }
        Fetch::Failed(e) => {
            json!({"ok": true, "state": "failed", "done": 0, "size": SIZE, "error": e, "installed": installed, "on": on})
        }
        Fetch::Idle => {
            json!({"ok": true, "state": "missing", "done": 0, "size": SIZE, "installed": installed, "on": on})
        }
    }
}

pub fn install(data: &Path) -> io::Result<()> {
    migrate(data);
    ensure_meta(data)?;
    mods::save_state(&dir(data), &ModState::default())?;
    start_download(data);
    Ok(())
}

pub fn set_on(data: &Path, on: bool) -> io::Result<()> {
    migrate(data);
    if !is_installed(data) {
        return Err(io::Error::other("Voice isn't installed."));
    }
    if !on {
        stop_helper();
    }
    let mut state = mods::load(data, "voice")
        .map(|m| m.state)
        .unwrap_or_default();
    state.on = on;
    mods::save_state(&dir(data), &state)
}

pub fn remove(data: &Path) -> io::Result<()> {
    if matches!(*lock(&FETCH), Fetch::Running(_)) {
        return Err(io::Error::other("The voice model is still downloading."));
    }
    stop_helper();
    for path in [dir(data), data.join("voice")] {
        match fs::remove_dir_all(path) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
    }
    *lock(&FETCH) = Fetch::Idle;
    Ok(())
}

pub fn started(data: &Path) {
    migrate(data);
    helper::sweep(&dir(data));
}

/// Asks the helper to quit, so it lets the model go itself, and kills it only if it hasn't in 2 s.
pub fn stop_helper() {
    let Some(mut h) = lock(&HELPER).take() else {
        return;
    };
    let _ = writeln!(h.stdin, "{}", json!({"id": 0, "op": "quit"}));
    let _ = h.stdin.flush();
    let deadline = Instant::now() + Duration::from_secs(2);
    while matches!(h.child.try_wait(), Ok(None)) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(20));
    }
    let _ = h.child.kill();
    let _ = h.child.wait();
}

fn start_download(data: &Path) {
    let root = dir(data);
    if root.join(FILE).is_file() && helper::ready(&root) {
        return;
    }
    let mut fetch = lock(&FETCH);
    if matches!(*fetch, Fetch::Running(_)) {
        return;
    }
    *fetch = Fetch::Running(0);
    thread::spawn(move || {
        let done = helper::fetch(&root, OFFLINE, MISMATCH).and_then(|()| download_model(&root));
        *lock(&FETCH) = match done {
            Ok(()) => Fetch::Idle,
            Err(e) => Fetch::Failed(e),
        };
    });
}

fn download_model(root: &Path) -> Result<(), String> {
    if root.join(FILE).is_file() {
        return Ok(());
    }
    let part = root.join(format!("{FILE}.part"));
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let have = fs::metadata(&part).map_or(0, |f| f.len());
    if brigadier_core::os::free_bytes(root).is_some_and(|free| free < SIZE - have.min(SIZE)) {
        return Err(format!(
            "Not enough disk space for the voice model: it needs {} MB free.",
            SIZE.div_ceil(1_000_000)
        ));
    }
    if have < SIZE {
        fetched(&part)?;
    }
    let mut file = fs::File::open(&part).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut buf = vec![0; 1 << 16];
    loop {
        match file.read(&mut buf).map_err(|e| e.to_string())? {
            0 => break,
            n => hash.update(&buf[..n]),
        }
    }
    let sha: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if sha != SHA256 {
        let _ = fs::remove_file(&part);
        return Err(MISMATCH.into());
    }
    fs::rename(&part, root.join(FILE)).map_err(|e| e.to_string())
}

fn fetched(part: &Path) -> Result<(), String> {
    let curl = setup::find("curl", &[]).ok_or("Couldn't find curl to download the voice model.")?;
    let mut child = brigadier_frames::spawn::windowless(curl)
        .args(["-fsSL", "-C", "-", "--connect-timeout", "15"])
        .args(["--speed-limit", "1024", "--speed-time", "30", "-o"])
        .arg(part)
        .arg(URL)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        *lock(&FETCH) = Fetch::Running(fs::metadata(part).map_or(0, |f| f.len()));
        thread::sleep(Duration::from_millis(250));
    };
    let len = fs::metadata(part).map_or(0, |f| f.len());
    match status.code() {
        Some(0) if len == SIZE => Ok(()),
        Some(6 | 7 | 18 | 28 | 35 | 52 | 55 | 56) => Err(OFFLINE.into()),
        Some(23) => Err("Not enough disk space for the voice model.".into()),
        _ if len > SIZE => {
            let _ = fs::remove_file(part);
            Err(MISMATCH.into())
        }
        Some(33 | 36) => {
            let _ = fs::remove_file(part);
            Err(OFFLINE.into())
        }
        code => Err(format!(
            "Couldn't download the voice model (curl {}). Try again.",
            code.unwrap_or(-1)
        )),
    }
}

fn transcribe(data: &Path, clip: &str) -> io::Result<Value> {
    if !is_on(data) {
        return Ok(json!({"ok": false, "error": "Voice is switched off in Extensions."}));
    }
    let root = dir(data);
    let model = root.join(FILE);
    if !model.is_file() {
        return Ok(
            json!({"ok": false, "missing": true, "error": "The voice model isn't on this computer yet."}),
        );
    }
    let exe = match helper::resolve(&root) {
        Ok(p) => p,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return Ok(json!({"ok": false, "missing": true, "error": e.to_string()}));
        }
        Err(e) => return Err(e),
    };
    let mut slot = lock(&HELPER);
    if slot
        .as_mut()
        .is_some_and(|h| h.child.try_wait().ok().flatten().is_some())
    {
        *slot = None;
    }
    if slot.is_none() {
        let mut child = brigadier_frames::spawn::windowless(&exe)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| io::Error::other(format!("Couldn't start voice helper: {e}")))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| io::Error::other("voice helper stdin unavailable"))?;
        let stdout = BufReader::new(
            child
                .stdout
                .take()
                .ok_or_else(|| io::Error::other("voice helper stdout unavailable"))?,
        );
        *slot = Some(Helper {
            child,
            stdin,
            stdout,
            next_id: 1,
        });
    }
    let h = slot.as_mut().expect("spawned above");
    let id = h.next_id;
    h.next_id += 1;
    let req = json!({"id": id, "op": "transcribe", "model": model, "clip": clip});
    if writeln!(h.stdin, "{req}").is_err() || h.stdin.flush().is_err() {
        *slot = None;
        return Err(io::Error::other("The voice helper closed unexpectedly."));
    }
    let mut line = String::new();
    match h.stdout.read_line(&mut line) {
        Ok(0) | Err(_) => {
            *slot = None;
            Err(io::Error::other("The voice helper stopped answering."))
        }
        Ok(_) => serde_json::from_str(&line)
            .map_err(|e| io::Error::other(format!("Bad reply from voice helper: {e}"))),
    }
}
