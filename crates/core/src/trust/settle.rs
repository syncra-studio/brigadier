//! Trust entries a removed project left recorded while their file was busy, put back later.

use super::{RETRIES, RETRY, Records, load, put_back, save};
use crate::projects::Project;
use std::io;
use std::path::Path;
use std::time::Duration;

/// Puts back what projects removed while their file was busy left recorded, till none is left:
/// `RETRIES` tries `RETRY` apart, then each gap twice the last, up to `SETTLE_GAP`. A process that
/// ends stops after the first tries, leaving the rest to the daemon's next sync or start.
pub fn settle_later(data: &Path) {
    let data = data.to_path_buf();
    crate::wait_at_exit(std::thread::spawn(move || {
        let (mut tries, mut gap) = (0, RETRY);
        loop {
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
            // A record still left is tried again, as is a failed try (a lock waited out).
            if matches!(left, Ok(Ok(false))) {
                return;
            }
            tries += 1;
            if tries > RETRIES {
                gap = (gap * 2).min(SETTLE_GAP);
            }
            let start = std::time::Instant::now();
            while start.elapsed() < gap {
                if tries >= RETRIES && crate::ending() {
                    return;
                }
                std::thread::sleep(RETRY);
            }
        }
    }));
}

const SETTLE_GAP: Duration = Duration::from_secs(60);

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
