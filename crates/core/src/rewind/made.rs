//! The files a turn made that aren't code, from the folder at its two edges: what its reply starts
//! with, a chip each, and a line for a folder of many [f5].

use super::shared::{Lives, sharer};
use super::snap::{CHUNK, Record, Shot, Store, split};
use super::{read_active, repos};
use crate::Spec;
use crate::fold::Fold;
use crate::message::sent;
use crate::worktrees::inner;
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const PICTURES: [&str; 9] = [
    "png", "jpg", "jpeg", "gif", "webp", "avif", "heic", "tiff", "bmp",
];
/// What a person opens, not what a project is written in.
const FILES: [&str; 41] = [
    "pdf", "doc", "docx", "odt", "rtf", "pages", "epub", "md", "xls", "xlsx", "ods", "csv", "tsv",
    "numbers", "ppt", "pptx", "odp", "zip", "tar", "gz", "tgz", "7z", "rar", "dmg", "pkg", "apk",
    "ipa", "exe", "msi", "mp4", "mov", "webm", "mkv", "avi", "mp3", "wav", "m4a", "aac", "flac",
    "ogg", "psd",
];
/// One folder's pictures, or its other files, past these are a line, not chips (proposed).
const FEW_PICTURES: usize = 3;
const FEW_FILES: usize = 6;
const CHIPS: usize = 12;
const LINES: usize = 3;
/// How far back a pass looks for a turn whose files were never noted: one a queued message followed
/// at once is noted when that message's own turn ends.
const BACK: usize = 8;

fn ends_in(path: &Path, all: &[&str]) -> bool {
    let ext = path.extension().and_then(|e| e.to_str());
    ext.is_some_and(|e| all.contains(&e.to_ascii_lowercase().as_str()))
}

/// A file to show: not code, and in no hidden folder, where tools keep their own.
fn shows(path: &str) -> bool {
    let at = Path::new(path);
    (ends_in(at, &PICTURES) || ends_in(at, &FILES)) && !hidden(path)
}

fn hidden(path: &str) -> bool {
    path.split('/').any(|p| p.starts_with('.'))
}

impl Store {
    /// A file to show here: plain text too in a chat's own folder, where it's no project's config.
    fn offers(&self, path: &str) -> bool {
        shows(path) || self.lists && ends_in(Path::new(path), &["txt"]) && !hidden(path)
    }

    /// The files to show in a folder with no git, past what tools install and repositories in it.
    pub(super) fn listing(&self) -> Shot {
        let (at, mut out) = (Some(now_ms()), BTreeMap::new());
        let mut dirs = vec![self.cwd().to_path_buf()];
        while let Some(dir) = dirs.pop() {
            for e in fs::read_dir(&dir).into_iter().flatten().flatten() {
                let (path, name) = (e.path(), e.file_name());
                let Ok(m) = e.metadata() else {
                    continue;
                };
                if m.is_dir() {
                    let hidden = name.to_string_lossy().starts_with('.');
                    if !hidden && !inner::is_non_repo_dir(&name) && !path.join(".git").exists() {
                        dirs.push(path);
                    }
                } else if m.is_file()
                    && let Some(rel) = path.strip_prefix(self.cwd()).ok().and_then(Path::to_str)
                    && self.offers(&rel.replace('\\', "/"))
                {
                    out.insert(rel.replace('\\', "/"), crate::os::stamp(&m));
                }
            }
        }
        Shot {
            out,
            at,
            ..Shot::default()
        }
    }

    /// Whether it's only a copy of a file the user sent.
    fn attached(&self, path: &str) -> bool {
        let file = self.cwd().join(path);
        let size = |p: &Path| fs::metadata(p).map(|m| m.len()).ok();
        let sent = fs::read_dir(sent(&self.dir))
            .into_iter()
            .flatten()
            .flatten();
        (sent
            .flat_map(|e| fs::read_dir(e.path()))
            .flatten()
            .flatten())
        .map(|e| e.path())
        .filter(|theirs| size(theirs) == size(&file))
        .any(|theirs| matches!((fs::read(theirs), fs::read(&file)), (Ok(a), Ok(b)) if a == b))
    }

    /// The files to show that are new at `end`, not one moved there.
    fn new_files(&self, before: &Shot, end: &Shot) -> io::Result<BTreeSet<String>> {
        // Those too big for the tree, or all of a listing.
        let big: Vec<&str> = (end.out.iter())
            .filter(|(p, _)| self.offers(p) && !before.out.contains_key(*p))
            .filter(|(_, stamp)| !stamp.is_empty())
            .filter(|(_, stamp)| !before.out.values().any(|old| old == *stamp))
            .map(|(p, _)| p.as_str())
            .collect();
        if self.lists {
            let own = big.iter().filter(|p| !self.attached(p));
            return Ok(own.map(|p| p.to_string()).collect());
        }
        let args = ["diff-tree", "-r", "-z", "-M", "--diff-filter=A"];
        let args = [&args[..], &["--name-only", &before.tree, &end.tree]].concat();
        let mut new: BTreeSet<String> = split(self.read(&args)?)?.into_iter().collect();
        new.retain(|p| shows(p) && !before.out.contains_key(p));
        // One that only grew past the size was in the tree before.
        for some in big.chunks(CHUNK) {
            let args = ["ls-tree", "-z", "--name-only", &before.tree, "--"];
            let had = split(self.read(&[&args[..], some].concat())?)?;
            new.extend(
                some.iter()
                    .map(|p| p.to_string())
                    .filter(|p| !had.contains(p)),
            );
        }
        if !new.is_empty() {
            let came = self.came(before, end).unwrap_or_default();
            new.retain(|p| !came.contains(p));
        }
        Ok(new)
    }

    /// The files a pull or another branch brought: in commits from before the turn.
    fn came(&self, before: &Shot, end: &Shot) -> Option<BTreeSet<String>> {
        let (from, to) = (before.head.as_ref()?, end.head.as_ref()?);
        if from == to {
            return None;
        }
        let names = ["-z", "--name-only", "--diff-filter=A", "--relative"];
        let mut came: BTreeSet<String> = split(
            self.source(&[&["diff"][..], &names, &[from, to]].concat())
                .ok()?,
        )
        .ok()?
        .into_iter()
        .collect();
        let (since, range) = (
            format!("--since=@{} +0000", before.at? / 1000),
            format!("{from}..{to}"),
        );
        let log = [&["log", "--format=", &since][..], &names, &[&range]].concat();
        for own in split(self.source(&log).ok()?).ok()? {
            came.remove(&own);
        }
        Some(came)
    }
}

/// Of `new`, those the turn's own log names: another session worked in the folder meanwhile.
fn named(spec: &Spec, cid: &str, new: &mut BTreeSet<String>) {
    let (mut on, mut own) = (false, BTreeSet::new());
    let _ = read_active(&spec.dir, |item| {
        on = on || (item["kind"] == "input" && item["cid"] == cid);
        if on {
            let text = item.to_string();
            let name = |p: &str| p.rsplit('/').next().unwrap_or(p).to_string();
            own.extend(new.iter().filter(|p| text.contains(&name(p))).cloned());
        }
    });
    *new = own;
}

/// `(its root, the file, its size)`.
type Made = (PathBuf, PathBuf, u64);

/// `files` as one line: the folder that holds them all, how many, and what they are.
fn line(files: &[Made]) -> Value {
    let mut dir = files[0].1.parent().unwrap_or(&files[0].1);
    while let Some(up) = dir
        .parent()
        .filter(|_| !files.iter().all(|f| f.1.starts_with(dir)))
    {
        dir = up;
    }
    let shot = |(root, path, _): &Made| {
        let path = path.strip_prefix(root).unwrap_or(path);
        let path = path.to_string_lossy().to_lowercase();
        path.contains("screenshot") || path.contains("screen shot")
    };
    let kind = match files.iter().all(|f| ends_in(&f.1, &PICTURES)) {
        true if files.iter().all(shot) => "screenshots",
        true => "pictures",
        false => "files",
    };
    json!({"path": dir, "root": files[0].0, "n": files.len(), "kind": kind})
}

fn note(cid: &str, files: Vec<Made>) -> Value {
    let mut folders: BTreeMap<(PathBuf, bool), Vec<Made>> = BTreeMap::new();
    for file in files {
        let picture = ends_in(&file.1, &PICTURES);
        let dir = file.1.parent().unwrap_or(&file.0).to_path_buf();
        folders.entry((dir, picture)).or_default().push(file);
    }
    let (mut chips, mut many) = (vec![], vec![]);
    for ((_, picture), files) in folders {
        match files.len() > if picture { FEW_PICTURES } else { FEW_FILES } {
            true => many.push(files),
            false => chips.extend(files),
        }
    }
    chips.sort_by(|a, b| a.1.cmp(&b.1));
    if chips.len() > CHIPS {
        many.push(chips.split_off(CHIPS));
    }
    if many.len() > LINES {
        many = vec![many.concat()];
    }
    let chip = |(root, path, bytes): &Made| json!({"path": path, "root": root, "bytes": bytes});
    json!({"event": "made", "turn": cid, "files": chips.iter().map(chip).collect::<Vec<_>>(),
        "folders": many.iter().map(|f| line(f)).collect::<Vec<_>>()})
}

/// Notes each ended turn's files through `log`, once: a note that fails goes with the next pass.
pub fn made(data: &Path, spec: &Spec, f: &Fold, live: Lives, log: &dyn Fn(Value) -> bool) {
    let stores: Vec<(Store, Spec)> = (Store::of(spec).into_iter().chain(Store::scratch(spec)))
        .map(|s| (s, spec.clone()))
        .chain(repos::copies(spec))
        .collect();
    for turn in f.boundaries.iter().rev().take(BACK) {
        let (mut files, mut read): (Vec<Made>, Vec<(&Store, Record)>) = (vec![], vec![]);
        for (store, me) in &stores {
            let Some(record) = store.load(&turn.cid).filter(|r| !r.made) else {
                continue;
            };
            let Some(end) = &record.end else {
                continue;
            };
            let mut new = store.new_files(&record.before, end).unwrap_or_default();
            if !new.is_empty()
                && sharer(data, me, store, std::slice::from_ref(turn), live).is_some()
            {
                named(spec, &turn.cid, &mut new);
            }
            let root = store.cwd();
            files.extend(new.iter().filter_map(|p| {
                let meta = fs::metadata(root.join(p)).ok().filter(|m| m.is_file())?;
                Some((root.to_path_buf(), root.join(p), meta.len()))
            }));
            read.push((store, record));
        }
        if files.is_empty() || log(note(&turn.cid, files)) {
            for (store, mut record) in read {
                record.made = true;
                let _ = store.save(&turn.cid, &record);
            }
        }
    }
}
