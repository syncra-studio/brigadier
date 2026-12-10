//! A scope's files as `git diff` lists them, read into Review's list [D1035, D1036]: shared by
//! the git scopes and Last turn, which reads its two captures the same way.

use super::diff::LARGE_LINES;
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// `--name-status -z` and `--numstat -z` read together: each file with its status and counts.
pub(super) fn listed(names: &[u8], counts: &[u8], staged: bool) -> BTreeMap<String, Value> {
    let mut files: BTreeMap<String, Value> = BTreeMap::new();
    let names = String::from_utf8_lossy(names);
    let mut parts = names.split('\0').filter(|p| !p.is_empty());
    while let Some(code) = parts.next() {
        let (status, from) = match code.as_bytes()[0] {
            b'R' | b'C' => (
                if code.starts_with('R') {
                    "renamed"
                } else {
                    "copied"
                },
                parts.next(),
            ),
            b'A' => ("added", None),
            b'D' => ("deleted", None),
            b'T' => ("typeChanged", None),
            b'U' => ("conflicted", None),
            _ => ("modified", None),
        };
        let Some(path) = parts.next() else { break };
        files.insert(
            path.into(),
            json!({"path": path, "from": from, "status": status, "insertions": 0, "deletions": 0,
                   "binary": false, "staged": staged, "large": false}),
        );
    }
    // `--numstat -z`: "added\tremoved\tpath\0", or for a rename "added\tremoved\t\0old\0new\0".
    let counts = String::from_utf8_lossy(counts);
    let mut parts = counts.split('\0');
    while let Some(record) = parts.next() {
        let mut fields = record.splitn(3, '\t');
        let (Some(added), Some(removed), Some(path)) =
            (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        let path = match path {
            "" => {
                parts.next();
                parts.next().unwrap_or("")
            }
            path => path,
        };
        if let Some(file) = files.get_mut(path) {
            let lines = |n: &str| n.parse::<u64>().ok();
            file["binary"] = (added == "-").into();
            file["insertions"] = lines(added).unwrap_or(0).into();
            file["deletions"] = lines(removed).unwrap_or(0).into();
        }
    }
    files
}

/// The files as Review's list: each marked large past the threshold, with the totals.
pub(super) fn review_of(name: &str, mut files: BTreeMap<String, Value>) -> Value {
    let (mut insertions, mut deletions) = (0, 0);
    for file in files.values_mut() {
        let (i, d) = (
            file["insertions"].as_u64().unwrap_or(0),
            file["deletions"].as_u64().unwrap_or(0),
        );
        insertions += i;
        deletions += d;
        file["large"] = (file["large"] == true || i + d > LARGE_LINES).into();
    }
    json!({"scope": name, "base": null, "files": files.into_values().collect::<Vec<_>>(),
           "insertions": insertions, "deletions": deletions})
}

/// One hunk of a patch as git cut it: its `@@` line, where it sits on each side, and its lines.
#[derive(Clone, Debug)]
pub(super) struct Hunk {
    pub header: String,
    pub old: (u64, u64),
    pub new: (u64, u64),
    pub lines: Vec<String>,
}

impl Hunk {
    /// Lines `a..a+n` on one side, or for none the gap after line `a`, meet lines `b..b+m`.
    fn meets(a: (u64, u64), b: (u64, u64)) -> bool {
        let span = |(start, n): (u64, u64)| match n {
            0 => (start * 2 + 1, start * 2 + 1),
            n => (start * 2, (start + n - 1) * 2),
        };
        let ((a0, a1), (b0, b1)) = (span(a), span(b));
        a0 <= b1 + 1 && b0 <= a1 + 1
    }

    pub fn meets_new(&self, other: &Hunk) -> bool {
        Hunk::meets(self.new, other.new)
    }
}

/// A file's patch: the lines before its first hunk (which say what the file is) and its hunks.
#[derive(Clone, Debug, Default)]
pub(super) struct Patch {
    pub head: Vec<String>,
    pub hunks: Vec<Hunk>,
}

impl Patch {
    pub fn parse(bytes: &[u8]) -> Patch {
        let text = String::from_utf8_lossy(bytes);
        let mut patch = Patch::default();
        for line in text.split_inclusive('\n') {
            let line = line.strip_suffix('\n').unwrap_or(line);
            if let Some(rest) = line.strip_prefix("@@ -") {
                let range = |word: &str| -> (u64, u64) {
                    let mut it = word.splitn(2, ',');
                    let start = it.next().and_then(|n| n.parse().ok()).unwrap_or(0);
                    (start, it.next().and_then(|n| n.parse().ok()).unwrap_or(1))
                };
                let mut words = rest.split(' ');
                let old = range(words.next().unwrap_or(""));
                let new = range(words.next().unwrap_or("").trim_start_matches('+'));
                patch.hunks.push(Hunk {
                    header: line.into(),
                    old,
                    new,
                    lines: vec![],
                });
            } else if let Some(hunk) = patch.hunks.last_mut() {
                hunk.lines.push(line.into());
            } else {
                patch.head.push(line.into());
            }
        }
        patch
    }
}

/// A hunk as `ReviewHunk`: its counts; its first new line and the unchanged lines before its first
/// change, where its bar sits; and the lines it changes, on the new side unless it only deletes.
pub(super) fn shape(hunk: &Hunk, id: String, staged: bool) -> Value {
    let (mut old_at, mut new_at) = (hunk.old.0, hunk.new.0);
    let (mut added, mut removed, mut leading) = (vec![], vec![], None::<u64>);
    for line in &hunk.lines {
        match line.as_bytes().first() {
            Some(b'+') => {
                added.push(new_at);
                new_at += 1;
            }
            Some(b'-') => {
                removed.push(old_at);
                old_at += 1;
            }
            Some(b'\\') => continue,
            _ => {
                old_at += 1;
                new_at += 1;
                if added.is_empty() && removed.is_empty() {
                    *leading.get_or_insert(0) += 1;
                    continue;
                }
            }
        }
        leading.get_or_insert(0);
    }
    let (side, lines) = match added.is_empty() {
        false => ("additions", &added),
        true => ("deletions", &removed),
    };
    json!({"id": id, "header": hunk.header, "insertions": added.len(), "deletions": removed.len(),
           "staged": staged, "newStart": hunk.new.0.max(1), "leading": leading.unwrap_or(0), "side": side,
           "start": lines.first().copied().unwrap_or(hunk.new.0), "end": lines.last().copied().unwrap_or(hunk.new.0)})
}
