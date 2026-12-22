use super::super::faults::watch;
use super::super::{cmd, gate, plain};
use super::{SERVER, shared, up};
use crate::sessions::servers;
use brigadier_core as core;
use brigadier_core::board::{self, Board};
use brigadier_frames::log::now_ms;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// When Play last had a session's page server up (`wake`).
static WOKEN: Mutex<BTreeMap<String, Instant>> = Mutex::new(BTreeMap::new());
/// How long a server stays up after that, and the shared one once every feature is built.
pub(crate) const AWAKE: Duration = Duration::from_secs(60 * 60);

/// Whether every feature is built and nothing on the board is at work: its live pages can go.
pub(in crate::relay::mockup) fn done(b: &Board) -> bool {
    b.all().all(|b| {
        b.phase == "built"
            && !(b.agents.iter()).any(|a| matches!(a.state.as_str(), "working" | "waiting"))
            && !b.frames.iter().any(|f| f.state == "drawing")
    })
}

/// Whether Play had session `id`'s page server up lately: its board done, it still isn't ended.
pub(crate) fn woken(id: &str) -> bool {
    let woken = WOKEN.lock().unwrap_or_else(|e| e.into_inner());
    woken.get(id).is_some_and(|at| at.elapsed() < AWAKE)
}

fn mark_woken(id: &str) {
    WOKEN
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id.into(), Instant::now());
}

/// Moves every frame on `was` to `base` (when the port changed) and advances `at` so live views
/// reload; optionally backfills `server` for older boards woken from a preview record.
fn moved(dir: &Path, was: &str, base: &str, save: Option<&board::Server>) -> Result<(), String> {
    let at = now_ms();
    board::update(dir, |b| {
        b.each(|b| {
            for f in (b.frames.iter_mut()).filter(|f| servers::origin(&f.url) == was) {
                if base != was {
                    f.url = format!("{base}{}", &f.url[was.len()..]);
                }
                if f.server.is_none()
                    && let Some(s) = save
                {
                    f.server = Some(s.clone());
                }
                f.at = at.max(f.at + 1);
            }
        });
        Ok(())
    })?;
    Ok(())
}

/// Why an agent below full access has to start its page's server itself.
const ASLEEP: &str = "This page's server isn't running: start it again with `brigadier preview`.";

/// Play's frame live again: its page's server started where it no longer answers — a remembered
/// plain preview, a Vite direction's shared server, or a Vite Built frame's `web` — and every
/// frame on the old address moved to the new. One start of a server at a time (`preview::hold_in`):
/// a second call finds the first's. Err: why its page can't be had. Not `by_user`, a plain
/// preview's command starts only for a session with full access: an agent can write it, and here it
/// would run past that agent's level.
pub(in crate::relay::mockup) fn wake(
    data: &Path,
    owner: &str,
    frame: &str,
    by_user: bool,
) -> Result<(), String> {
    let dir = core::session_dir(data, owner);
    let b = board::read_on(&dir, |b| b.has(frame)).ok_or(cmd::NONE)?;
    let f = b.frame(frame).ok_or("That frame is gone.")?;
    if f.url.is_empty() {
        return Err("This frame has no live page yet.".into());
    }
    // The board's own copy: no server to start.
    if f.url.starts_with("mockup://") {
        return Ok(());
    }
    let built = f.kind == "built";
    let who: &str = if let Some(s) = f.server.as_ref().filter(|s| plain::valid(data, owner, s)) {
        &s.session
    } else if built {
        &b.on(frame, "builder").ok_or("Its builder is gone.")?.id
    } else if f.path.is_none() {
        b.on(frame, "designer").map_or(owner, |a| a.id.as_str())
    } else {
        owner
    };
    // First, so what ends a finished worker's servers and frees its folder leaves them.
    mark_woken(who);
    if let Some(a) = b.on(frame, if built { "builder" } else { "designer" })
        && a.id != who
    {
        mark_woken(&a.id);
    }
    let was = servers::origin(&f.url);
    if servers::answers(was) {
        return Ok(());
    }
    let may = |s: &str| {
        let full = || core::load(data, s).is_ok_and(|s| s.level.as_deref() == Some("full"));
        (by_user || full()).then_some(()).ok_or(ASLEEP)
    };
    if let Some(srv) = &f.server {
        may(&srv.session)?;
        let base = plain::start(data, owner, frame, srv)?;
        return moved(&dir, was, &base, None);
    }
    if let Some(s) = shared(data, who) {
        let path = gate::parts(&f.url).map_or("", |(.., path)| path);
        let file = path.split('?').next().unwrap_or("").trim_matches('/');
        if !built && !s.root.join(file).exists() {
            return Err("This page's files are gone.".into());
        }
        let (name, watched) = match built {
            true => ("web", &s.root),
            false => (SERVER, &s.fixtures),
        };
        let home = core::session_dir(data, who);
        let (base, log) = up(&home, name, (&s.cwd, &s.root, watched))
            .map_err(|_| "This page's dev server didn't answer.")?;
        moved(&dir, was, servers::origin(&base), None)?;
        // A finished builder's servers are ended by its daemon's pass; the lead's by its watch.
        if let Some(log) = log.filter(|_| !built) {
            let (data, owner) = (data.to_path_buf(), owner.to_string());
            std::thread::spawn(move || watch(&data, &dir, &owner, &log));
        }
        return Ok(());
    }
    // Older boards without `server`: fall back to a preview record still on disk for that port.
    if let Some(rec) = plain::from_record(data, owner, who, &f.url) {
        may(&rec.session)?;
        mark_woken(&rec.session);
        let base = plain::start(data, owner, frame, &rec)?;
        return moved(&dir, was, &base, Some(&rec));
    }
    if !core::load(data, who).is_ok_and(|s| Path::new(&s.cwd).is_dir()) {
        return Err("The folder this page ran from is gone.".into());
    }
    Err("Brigadier didn't start this page's server, so it can't start it again.".into())
}

/// Ends the shared server, the board done with it.
pub(in crate::relay::mockup) fn end(dir: &Path) {
    let _ = crate::preview::hold_on(dir, &[SERVER.into(), "--stop".into()], None);
}
