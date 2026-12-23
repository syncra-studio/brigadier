//! A direction's page that broke: the shared server's log watched for build errors, the frame kept
//! at its last good picture, and its designer told once. The same watch lets that server go.

use super::{live, plain, setup, talk};
use brigadier_core::board::{self, Board};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Before a build error in the server's log.
const FAULT: &str = "[mockup error] ";
/// The session folders whose server's log is being watched.
static WATCHED: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());

/// While the shared server is up, a build error it logs for a direction's page goes to its frame and
/// its designer at once: directions are drawn and changed during a build, and after it, too. Once
/// every feature is built and nothing has been at work for `plain::AWAKE`, nor played, it ends the
/// server. One watch a session: a direction or feature added later is watched already.
pub(super) fn watch(data: &Path, dir: &Path, owner: &str, log: &Path) {
    let watched = || WATCHED.lock().unwrap_or_else(|e| e.into_inner());
    if !watched().insert(dir.into()) {
        return;
    }
    let mut from = fs::metadata(log).map_or(0, |m| m.len());
    let marker = format!("{}/", setup::FOLDER);
    let mut busy = Instant::now();
    loop {
        // Asked under the lock: a feature started just now finds this watch gone, or is seen here.
        let mut dirs = watched();
        let b = board::read(dir);
        if b.as_ref().is_some_and(|b| !live::done(b)) {
            busy = Instant::now();
        }
        let over = busy.elapsed() >= plain::AWAKE && !plain::woken(owner);
        if b.is_none() || over {
            dirs.remove(dir);
            drop(dirs);
            if over {
                live::end(dir);
            }
            return;
        }
        drop(dirs);
        std::thread::sleep(Duration::from_secs(1));
        let Ok(text) = fs::read(log) else {
            watched().remove(dir);
            return;
        };
        let new =
            String::from_utf8_lossy(text.get(from as usize..).unwrap_or_default()).into_owned();
        from = text.len() as u64;
        let frame = |l: &str| Some(l.split(&marker).nth(1)?.split('/').next()?.to_string());
        let bad: BTreeMap<&str, &str> = (new.lines())
            .filter_map(|l| l.split_once(FAULT))
            .filter_map(|(_, why)| Some((why.split_once('/')?.0, why.trim())))
            .collect();
        for (frame, line) in &bad {
            broken(data, dir, frame, line);
        }
        // A broken page edited again: looked at, so its frame is live as soon as it's whole.
        let edited: BTreeSet<String> = (new.lines())
            .filter(|l| l.contains("page reload ") || l.contains("hmr update "))
            .filter_map(frame)
            .collect();
        let b = board::read(dir);
        for f in b.iter().flat_map(Board::all).flat_map(|b| &b.frames) {
            if f.error.is_some() && edited.contains(&f.id) && !bad.contains_key(f.id.as_str()) {
                live::check(data, owner, &f.id);
            }
        }
    }
}

/// Frame `frame`'s page has an error: its frame keeps its last good picture, and its designer hears
/// of it once.
pub(super) fn broken(data: &Path, dir: &Path, frame: &str, why: &str) {
    if let Some(who) = flag(dir, frame, why) {
        let words = format!(
            "Your page in frame {frame} has an error now: {why}\nFix it first, before the next section."
        );
        talk::steer(data, &[who], &words);
    }
}

/// Marks `frame`'s page broken, so the canvas keeps its last good picture: its designer, if newly.
pub(super) fn flag(dir: &Path, frame: &str, why: &str) -> Option<String> {
    let mut why = why.to_string();
    if why.len() > 400 {
        why.truncate(why.floor_char_boundary(400));
    }
    let told = board::update_on(
        dir,
        |b| b.has(frame),
        |b| {
            let who = talk::live_on(b, frame).ok_or("")?;
            let f = b
                .frame_mut(frame)
                .filter(|f| f.error.as_deref() != Some(&why))
                .ok_or("")?;
            f.error = Some(why.clone());
            let Some(a) = b.agent_mut(&who).filter(|a| a.state != "waiting") else {
                return Ok(None);
            };
            a.line = "Fixing a page error".into();
            Ok(Some(who))
        },
    );
    told.ok().and_then(|(_, who)| who)
}

/// Whether a capture's failure is the page's own, not the browser's.
pub(super) fn page_fault(e: &str) -> bool {
    !e.starts_with("it could not be rendered") && !e.starts_with("no picture")
}
