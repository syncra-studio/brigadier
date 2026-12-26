//! Names on a disk that takes two letter cases for one [D26]: a capture keeps each as the disk
//! spells it, so a rename that changes only its case goes back like any other.

use super::snap::{CHUNK, Store, done, split};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::Path;

pub(super) type SourceProbe = [io::Result<Vec<u8>>; 4];
pub(super) type Finalized = (Vec<String>, Vec<u8>, Option<Vec<String>>);

impl Store {
    /// Which file is at `path`, whatever its name's spelling.
    pub(super) fn file(&self, path: &str) -> Option<(u64, u64)> {
        crate::os::file_id(&self.cwd().join(path))
    }

    /// Whether the disk takes two letter cases for one, cached per Store to avoid repeated `read_dir`.
    pub(super) fn folds(&self) -> bool {
        *self.folds_cache.get_or_init(|| {
            let names: BTreeSet<String> =
                (fs::read_dir(self.cwd()).into_iter().flatten().flatten())
                    .filter_map(|e| e.file_name().into_string().ok())
                    .collect();
            let flip = |c: char| match c.is_ascii_lowercase() {
                true => c.to_ascii_uppercase(),
                false => c.to_ascii_lowercase(),
            };
            let other = (names.iter())
                .find_map(|n| Some(n.chars().map(flip).collect::<String>()).filter(|o| o != n));
            let Some(other) = other else {
                let there = self.file("");
                return there.is_some()
                    && there == self.file(&self.cwd().to_string_lossy().to_uppercase());
            };
            !names.contains(&other) && self.file(&other).is_some()
        })
    }

    /// `path` as the disk spells it, only its letter case ever apart; None where nothing is there.
    pub(super) fn spelled(&self, path: &str) -> Option<String> {
        let (mut at, mut out) = (self.cwd().to_path_buf(), vec![]);
        for part in path.split('/') {
            let there = crate::os::file_id(&at.join(part))?;
            let (mut name, lower) = (part.to_string(), part.to_lowercase());
            for e in fs::read_dir(&at).into_iter().flatten().flatten() {
                let entry = e.file_name().to_string_lossy().into_owned();
                if entry == part {
                    name = entry;
                    break;
                }
                if entry.to_lowercase() == lower && crate::os::file_id(&e.path()) == Some(there) {
                    name = entry;
                }
            }
            at.push(&name);
            out.push(name);
        }
        Some(out.join("/"))
    }

    /// Gives the index the disk's spelling where git kept another letter case; returns true when it modified the index.
    pub(super) fn respell_with(
        &self,
        index: &Path,
        entries: &[String],
        mut new: Vec<String>,
    ) -> io::Result<bool> {
        if !self.folds() {
            return Ok(false);
        }
        let exact = ["-c", "core.ignorecase=false"];
        let kept: Vec<&str> = entries
            .iter()
            .filter_map(|e| e.split_once('\t').map(|(_, p)| p))
            .collect();
        // Git folds only ASCII letters, so it may have one file under two names: the disk's goes back in.
        let ascii = kept.iter().all(|p| p.is_ascii());
        let mut named = BTreeMap::new();
        for &path in kept.iter().filter(|_| !ascii) {
            let names: &mut Vec<&str> = named.entry(self.file(path)).or_default();
            names.push(path);
        }
        let one = |(at, names): &(Option<_>, Vec<&str>)| {
            at.is_some() && names.len() > 1 && !names.iter().all(|p| p.is_ascii())
        };
        let twice: Vec<String> = (named.into_iter().filter(one))
            .flat_map(|n| n.1)
            .map(String::from)
            .collect();
        let twice_refs: Vec<&String> = twice.iter().collect();
        if !twice_refs.is_empty() {
            self.each(index, &["update-index", "--force-remove"], &twice_refs)?;
            let list = ["ls-files", "-o", "--exclude-standard", "-z"];
            new = split(self.run(index, &[&exact[..], &list].concat())?)?;
            for chunk in twice_refs.chunks(CHUNK) {
                let mut disk = self.store(
                    index,
                    &[&exact[..], &["ls-files", "-o", "-z", "--"]].concat(),
                );
                disk.args(chunk);
                new.extend(split(done(disk, "ls-files")?)?);
            }
        }
        if new.is_empty() {
            return Ok(!twice.is_empty());
        }
        let kept: BTreeMap<String, String> = kept
            .iter()
            .map(|p| (p.to_lowercase(), (*p).to_string()))
            .collect();
        let own: BTreeSet<&String> = twice_refs.iter().copied().collect();
        let (old, new_paths): (Vec<&String>, Vec<&String>) = (new.iter())
            .filter_map(|p| {
                let old = own
                    .get(p)
                    .copied()
                    .or_else(|| kept.get(&p.to_lowercase()))?;
                Some((old, p))
            })
            .filter(|(old, p)| self.file(old).is_some() && self.file(old) == self.file(p))
            .unzip();
        if old.is_empty() && new_paths.is_empty() {
            return Ok(!twice.is_empty());
        }
        self.each(index, &["update-index", "--force-remove"], &old)?;
        self.each(index, &[&exact[..], &["add", "-f"]].concat(), &new_paths)?;
        Ok(true)
    }

    /// Runs the independent read-only project queries in parallel for `capture`, resolving
    /// `info/exclude` and `HEAD` directly from `.git` when possible and optionally probing the
    /// store index for a clean-tree fast path in the same wave.
    pub(super) fn probe_source(
        &self,
        fast_index: Option<&Path>,
    ) -> (SourceProbe, Option<io::Result<Vec<u8>>>) {
        let dirs = crate::worktrees::branch::git_dirs(self.cwd());
        let direct_exclude = dirs
            .as_ref()
            .map(|(_, common)| common.join("info/exclude").to_string_lossy().into_owned());
        let direct_head = dirs
            .as_ref()
            .and_then(|_| crate::worktrees::branch::head_commit(self.cwd()));
        std::thread::scope(|s| {
            let h1 = s.spawn(|| self.source(&["ls-files", "-o", "--exclude-standard", "-z"]));
            let h2 = s.spawn(|| match direct_exclude {
                Some(path) => Ok(path.into_bytes()),
                None => self.source(&["rev-parse", "--git-path", "info/exclude"]),
            });
            let h3 = s.spawn(|| self.source(&["ls-files", "-c", "-i", "--exclude-standard", "-z"]));
            let h4 = s.spawn(|| match direct_head {
                Some(oid) => Ok(oid.into_bytes()),
                None => self.source(&["rev-parse", "-q", "--verify", "HEAD"]),
            });
            let h5 = fast_index.map(|idx| {
                s.spawn(move || {
                    let args: &[&str] = if cfg!(windows) {
                        &[
                            "-c",
                            "core.ignorecase=false",
                            "ls-files",
                            "-m",
                            "-d",
                            "-o",
                            "--exclude-standard",
                            "-z",
                        ]
                    } else {
                        &[
                            "-c",
                            "core.ignorecase=false",
                            "ls-files",
                            "-m",
                            "-d",
                            "-o",
                            "--directory",
                            "--exclude-standard",
                            "-z",
                        ]
                    };
                    self.run(idx, args)
                })
            });
            (
                [
                    h1.join().unwrap(),
                    h2.join().unwrap(),
                    h3.join().unwrap(),
                    h4.join().unwrap(),
                ],
                h5.map(|h| h.join().unwrap()),
            )
        })
    }

    /// Reads index entries, case-rename candidates, empty dirs, and tree hash in parallel,
    /// falling back to a refresh only when a case-only rename updated the index.
    pub(super) fn finalize_capture(
        &self,
        index: &Path,
        check_respell: bool,
    ) -> io::Result<Finalized> {
        let folds = check_respell && self.folds();
        let (entries, exact_new, empty_dirs, tree) = std::thread::scope(|s| {
            let h1 = s.spawn(|| self.run(index, &["ls-files", "-s", "-z"]));
            let h2 = s.spawn(|| {
                if folds {
                    self.run(
                        index,
                        &[
                            "-c",
                            "core.ignorecase=false",
                            "ls-files",
                            "-o",
                            "--exclude-standard",
                            "-z",
                        ],
                    )
                } else {
                    Ok(vec![])
                }
            });
            let h3 = s.spawn(|| {
                if cfg!(windows) {
                    Ok(vec![])
                } else {
                    self.run(
                        index,
                        &["ls-files", "-z", "-o", "--directory", "--exclude-standard"],
                    )
                }
            });
            let h4 = s.spawn(|| self.run(index, &["write-tree"]));
            (
                h1.join().unwrap(),
                h2.join().unwrap(),
                h3.join().unwrap(),
                h4.join().unwrap(),
            )
        });
        let (mut entries, exact_new, empty_dirs, mut tree_bytes) = (
            split(entries?)?,
            split(exact_new?)?,
            split(empty_dirs?)?,
            tree?,
        );
        if check_respell && self.respell_with(index, &entries, exact_new)? {
            entries = split(self.run(index, &["ls-files", "-s", "-z"])?)?;
            tree_bytes = self.run(index, &["write-tree"])?;
            return Ok((entries, tree_bytes, None));
        }
        Ok((entries, tree_bytes, Some(empty_dirs)))
    }

    /// Whether writing `path` would go through a link, or take something `changed` doesn't name.
    pub fn blocked(&self, path: &str, changed: &BTreeSet<String>) -> bool {
        // What's there under another letter case is some other path's.
        let named = |path: &str| self.spelled(path).unwrap_or(path.into());
        let parts: Vec<&str> = path.split('/').collect();
        let mut at = self.cwd().to_path_buf();
        for (i, part) in parts[..parts.len() - 1].iter().enumerate() {
            at.push(part);
            let Ok(m) = fs::symlink_metadata(&at) else {
                return false;
            };
            // One that's named is gone by the time `path` is written.
            if !m.is_dir() {
                return !changed.contains(&named(&parts[..=i].join("/")));
            }
        }
        at.push(parts[parts.len() - 1]);
        let there = named(path);
        match fs::symlink_metadata(&at) {
            Ok(m) if m.is_dir() => self.foreign(&at, &there, changed),
            _ => there != path && !changed.contains(&there),
        }
    }

    /// Whether a folder holds anything `changed` doesn't name.
    fn foreign(&self, dir: &Path, rel: &str, changed: &BTreeSet<String>) -> bool {
        fs::read_dir(dir).into_iter().flatten().flatten().any(|e| {
            let rel = format!("{rel}/{}", e.file_name().to_string_lossy());
            match e.file_type() {
                Ok(t) if t.is_dir() => self.foreign(&e.path(), &rel, changed),
                _ => !changed.contains(&rel),
            }
        })
    }

    /// Spells `path`, just written, as it's named, where the disk still has the letter case that one
    /// of `paths` had: a folder that holds more than them keeps it.
    pub(super) fn spell(&self, path: &str, paths: &BTreeSet<String>) -> io::Result<()> {
        let Some(there) = (self.spelled(path)).filter(|t| t != path && paths.contains(t)) else {
            return Ok(());
        };
        let mut at = self.cwd().to_path_buf();
        for (is, named) in there.split('/').zip(path.split('/')) {
            if is != named {
                crate::os::trash::rename_with_retry(&at.join(is), &at.join(named))?;
            }
            at.push(named);
        }
        Ok(())
    }

    /// What of `wanted` can be written, and what stays: what's blocked, and what would take files
    /// `wanted` doesn't name along as its folder gets its own letter case back.
    pub(super) fn open(&self, wanted: &BTreeSet<String>) -> (BTreeSet<String>, BTreeSet<String>) {
        let (mut paths, mut held) = (wanted.clone(), BTreeMap::new());
        loop {
            let mut stay: BTreeSet<String> = (paths.iter())
                .filter(|p| self.blocked(p, &paths) || self.moves(p, &paths, &mut held))
                .cloned()
                .collect();
            if stay.is_empty() {
                return (paths.clone(), wanted.difference(&paths).cloned().collect());
            }
            // What's there under another letter case is its file, which stays too.
            let cased: Vec<String> = stay.iter().filter_map(|p| self.spelled(p)).collect();
            stay.extend(cased);
            paths.retain(|p| !stay.contains(p));
        }
    }

    /// Whether `spell` would rename a folder that holds a file `paths` doesn't name; one the project
    /// ignores goes with its folder. `held`: what each such folder holds.
    fn moves(
        &self,
        path: &str,
        paths: &BTreeSet<String>,
        held: &mut BTreeMap<String, Option<Vec<String>>>,
    ) -> bool {
        let Some((dir, name)) = path.rsplit_once('/') else {
            return false;
        };
        let Some(home) = self.spelled(dir).filter(|home| home != dir) else {
            return false;
        };
        let there = self.spelled(path).unwrap_or(format!("{home}/{name}"));
        if !paths.contains(&there) {
            return false;
        }
        let same = (home.split('/').zip(dir.split('/'))).take_while(|(is, named)| is == named);
        let top: Vec<&str> = home.split('/').take(same.count() + 1).collect();
        let top = top.join("/");
        let all = held
            .entry(top)
            .or_insert_with_key(|top| self.holding(top).ok());
        let Some(all) = all else {
            return true;
        };
        all.iter().any(|p| !paths.contains(p))
    }

    /// The files in `dir` that the project doesn't ignore, as the disk spells them.
    fn holding(&self, dir: &str) -> io::Result<Vec<String>> {
        let list = ["ls-files", "-c", "-o", "--exclude-standard", "-z", "--"];
        let dir = format!(":(literal){dir}");
        let args = [&["-c", "core.ignorecase=false"], &list[..], &[&dir]].concat();
        let mut all = split(self.source(&args)?)?;
        all.retain(|p| self.spelled(p).as_ref() == Some(p));
        Ok(all)
    }
}

/// A path as an anchored ignore rule that matches only it.
pub(super) fn rule(path: &str) -> String {
    let mut out = String::from("/");
    for c in path.chars() {
        if matches!(c, '\\' | '*' | '?' | '[' | ']' | ' ' | '!' | '#') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}
