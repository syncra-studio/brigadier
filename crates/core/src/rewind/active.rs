//! Reading a log with what rewinds dropped left out [D384]: the thread, search and hand-offs read
//! this; adapters' cleanup reads everything [D35].

use brigadier_frames::log::{self, Reader};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io;
use std::path::Path;

/// Which of a log's items still stand: a rewind drops everything from its message to its note,
/// but what ran stays known, for sweeping and delete [D35].
#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Active {
    cuts: Vec<(String, u64)>,
    until: u64,
    /// The inputs a rewind dropped: a note written later for a turn they began goes with it.
    #[serde(default)]
    dropped: Vec<String>,
    /// The frames each rewind dropped, from its message to its note: a note written later, made
    /// after one of them (`archive::place`), goes too, whatever began its turn.
    #[serde(default)]
    spans: Vec<(u64, u64)>,
    /// The mockup workers whose start a rewind dropped: what they note later goes too.
    #[serde(default)]
    unstarted: Vec<String>,
    last: u64,
    /// Where the scan stopped in the log, and that frame's sequence number.
    scanned: (u64, u64),
}

impl Active {
    pub fn scan(dir: &Path) -> io::Result<Active> {
        let mut active = Active::default();
        active.more(dir)?;
        Ok(active)
    }

    /// Reads the rewinds logged since the last scan; true when there was one.
    pub fn more(&mut self, dir: &Path) -> io::Result<bool> {
        let path = dir.join("log");
        let Ok(meta) = std::fs::metadata(&path) else {
            return Ok(false);
        };
        if self.scanned.0 > 0 && meta.len() == self.scanned.0 {
            return Ok(false);
        }
        let mut reader = Reader::open(&path, self.scanned.0, self.scanned.1)?;
        let mut found = false;
        while let Some(frame) = reader.next_with(|k| k == log::NOTE)? {
            let v: Value = serde_json::from_slice(&frame.data).unwrap_or(Value::Null);
            if let (Some("rewound"), Some(to)) = (v["event"].as_str(), v["to"].as_str()) {
                self.cuts.push((to.into(), frame.seq));
                self.last = frame.seq;
                found = true;
            }
        }
        self.scanned = (reader.pos, reader.seq);
        Ok(found)
    }

    pub fn keep(&mut self, seq: u64, item: &Value) -> bool {
        let kind = item["kind"].as_str().unwrap_or("");
        if kind == "input" {
            let found = self
                .cuts
                .iter()
                .filter(|(to, at)| item["cid"] == to.as_str() && *at > seq);
            let to = found.map(|(_, at)| *at).max();
            self.spans.extend(to.map(|to| (seq, to)));
            self.until = to.unwrap_or(0).max(self.until);
            if let Some(cid) = item["cid"].as_str().filter(|_| seq <= self.until) {
                self.dropped.push(cid.into());
            }
        }
        let history = matches!(
            item["event"].as_str(),
            Some("overnight" | "kept" | "summary" | "mockup" | "hold" | "left" | "worker" | "a2ui")
        );
        // One noted after the rewind, as a night's deferred decision is, still names its turn, or
        // stands where it was made: after a dropped message, before its rewind [§8].
        let turn = item["turn"].as_str();
        let made = crate::archive::place(item, &seq.to_string()).1;
        let gone = turn.is_some_and(|t| self.dropped.iter().any(|d| d == t))
            || self.spans.iter().any(|(a, b)| (*a..*b).contains(&made));
        if history && gone {
            if item["event"] == "mockup" && item["phase"] == "started" {
                self.unstarted.extend(item["id"].as_str().map(String::from));
            }
            return false;
        }
        // Its End, as the rewind ends it, and anything its worker says after [mockup-rebuild D107].
        let unstarted = |w: &Value| self.unstarted.iter().any(|u| w == u.as_str());
        let ids = item["ids"].as_array().filter(|ids| !ids.is_empty());
        if history && (unstarted(&item["id"]) || ids.is_some_and(|ids| ids.iter().all(unstarted))) {
            return false;
        }
        // Work history and questions go with the rewound span, including between-turn mockup
        // notes without a turn id. Process and configuration notes still stand [D87, D105].
        seq > self.until
            || !history
                && matches!(
                    kind,
                    "spawned" | "exited" | "stopped" | "note" | "resume_id"
                )
    }

    /// Whether this item is a rewind newer than the scan: what was read before it is stale.
    pub fn newer(&self, seq: u64, item: &Value) -> bool {
        item["kind"] == "note" && item["event"] == "rewound" && seq > self.last
    }
}

/// Every item still standing, in order.
pub fn read_active(dir: &Path, mut each: impl FnMut(&Value)) -> io::Result<()> {
    let mut active = Active::scan(dir)?;
    let mut norm = crate::norm::Norm::default();
    let mut reader = Reader::open(&dir.join("log"), 0, 0)?;
    let mut items = vec![];
    while let Some(frame) = reader.frame()? {
        norm.push(&frame, &mut items);
        for item in items.drain(..) {
            if active.keep(frame.seq, &item) {
                each(&item);
            }
        }
    }
    Ok(())
}
