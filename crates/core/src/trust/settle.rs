//! Trust entries a removed project left recorded while their file was busy, put back later.

use super::{RETRIES, RETRY, Records, load, put_back, save};
use crate::projects::Project;
use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

/// The data folders a `settle_later` worker runs for, each with whether it was woken since its
/// last pass: one worker each, which a later call wakes instead of starting another.
static WORKERS: Mutex<BTreeMap<PathBuf, bool>> = Mutex::new(BTreeMap::new());

/// Puts back what projects removed while their file was busy left recorded, till none is left:
/// `RETRIES` tries `RETRY` apart, then each gap twice the last, up to `SETTLE_GAP`; woken by a
/// later call, it starts over. A process that ends stops after the first tries, handing the rest
/// to the daemon when one runs, else to its next sync or start.
pub fn settle_later(data: &Path) {
    let workers = || WORKERS.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = workers();
    if let Some(woken) = all.get_mut(data) {
        *woken = true;
        return;
    }
    all.insert(data.to_path_buf(), false);
    drop(all);
    let data = data.to_path_buf();
    crate::wait_at_exit(std::thread::spawn(move || {
        let (mut tries, mut gap) = (0, RETRY);
        loop {
            workers().insert(data.clone(), false);
            let left = super::locked(&data, |list| -> io::Result<bool> {
                let mut records = load(&data)?;
                let old = records.clone();
                settle(&data, list, &mut records);
                if records != old {
                    save(&data, &records)?;
                }
                // A project still being removed has its record moved here once it's gone.
                let gone = |id: &String| !list.iter().any(|p| &p.id == id && !p.removing);
                Ok(records.keys().any(gone))
            });
            // A record still left is tried again, as is a failed try (a lock waited out). Done,
            // it ends unless woken meanwhile; both under the lock, so no call goes unseen.
            if matches!(left, Ok(Ok(false))) {
                let mut all = workers();
                if all.get(&data) != Some(&true) {
                    all.remove(&data);
                    return;
                }
            }
            tries += 1;
            if tries > RETRIES {
                gap = (gap * 2).min(SETTLE_GAP);
            }
            let start = std::time::Instant::now();
            while start.elapsed() < gap {
                if workers().get(&data) == Some(&true) {
                    (tries, gap) = (0, RETRY);
                    break;
                }
                if tries >= RETRIES && crate::ending() {
                    workers().remove(&data);
                    return hand_off(&data);
                }
                std::thread::sleep(RETRY);
            }
        }
    }));
}

const SETTLE_GAP: Duration = Duration::from_secs(60);

/// What a process that ends leaves goes to the daemon, if one runs, which keeps trying.
fn hand_off(data: &Path) {
    let sock = data.join("daemon.sock");
    if let Ok(mut conn) = brigadier_frames::wire::connect_daemon(&sock, Duration::from_secs(2)) {
        let _ =
            conn.call(&serde_json::json!({"id": 1, "op": "run", "args": ["projects", "settle"]}));
    }
}

/// Entries of projects removed while their file was busy: each goes back now if its file is
/// free or its lock stale, else stays recorded for the next sync. One whose folder was added
/// again belongs to that project from then on, so its remove puts it back.
pub(super) fn settle(data: &Path, list: &[Project], records: &mut Records) {
    let gone: Vec<String> = (records.keys())
        .filter(|id| !list.iter().any(|p| &p.id == *id))
        .cloned()
        .collect();
    for id in gone {
        for e in records.remove(&id).unwrap_or_default() {
            if let Some(p) = list.iter().find(|p| e.key.get(1) == Some(&p.folder)) {
                let theirs = records.entry(p.id.clone()).or_default();
                if !theirs.iter().any(|t| t.file == e.file && t.key == e.key) {
                    theirs.push(e);
                }
            } else if put_back(data, &e, Duration::ZERO).is_err() {
                records.entry(id.clone()).or_default().push(e);
            }
        }
    }
}
