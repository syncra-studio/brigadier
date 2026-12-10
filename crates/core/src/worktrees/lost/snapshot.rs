//! One checkout's snapshot, for `exact` and `brigadier check` [D45].

use super::{configs, git, hidden};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::Path;
use std::{fs, io};

/// Largest single ignored/linked file hashed into a snapshot fingerprint (64 MiB). Larger files
/// return `None` so multi-GB build/data artifacts never OOM RAM.
const MAX_HASH_BYTES: u64 = 64 * 1024 * 1024;
const CHUNK_BYTES: usize = 64 * 1024;

/// Equal for two checkouts only when they hold one snapshot: its commit and every ignored file but
/// build output (config such as `.env`), by path and bytes or link, what each tracked link out of it
/// reaches, and which submodules are checked out. None while it has an edit git sees or is told to
/// skip, or an untracked file: no snapshot names that.
pub fn fingerprint(path: &Path) -> io::Result<Option<String>> {
    let edits = git(path, &["status", "--porcelain", "--untracked-files=all"])?;
    if !edits.is_empty() || !hidden(path)?.is_empty() {
        return Ok(None);
    }
    let mut hash = Sha256::new();
    hash.update(git(path, &["rev-parse", "HEAD"])?);
    for rel in configs(path)? {
        // One it can't read names no snapshot, as `same` holds it unequal.
        if hash_held(&path.join(&rel), &rel, &mut hash).is_none() {
            return Ok(None);
        }
    }
    // A tracked link that leaves the checkout (`settings.json -> ../settings.json`) reaches another
    // file from each worktree: what it reaches is part of the snapshot too.
    let top = fs::canonicalize(path)?;
    for entry in git(path, &["ls-files", "-s", "-z"])?.split('\0') {
        let Some((mode, rel)) = entry
            .split_once('\t')
            .map(|(meta, rel)| (meta.split(' ').next().unwrap_or_default(), rel))
        else {
            continue;
        };
        let at = path.join(rel);
        // A submodule left empty reads clean, as one checked out at its commit does: which it is counts.
        if mode == "160000" {
            hash.update(format!("\0{rel}\0sub{}\0", at.join(".git").exists()));
            continue;
        }
        if mode != "120000" {
            continue;
        }
        if fs::canonicalize(&at).is_ok_and(|to| to.starts_with(&top)) {
            continue;
        }
        if hash_held(&at, rel, &mut hash).is_none() {
            return Ok(None);
        }
    }
    Ok(Some(
        hash.finalize().iter().map(|b| format!("{b:02x}")).collect(),
    ))
}

/// Streams a file into `hash` in 64 KiB chunks, failing if its size changes or exceeds `MAX_HASH_BYTES`.
fn stream_file(path: &Path, expected_len: u64, hash: &mut Sha256) -> Option<()> {
    if expected_len > MAX_HASH_BYTES {
        return None;
    }
    let mut file = fs::File::open(path).ok()?;
    let mut buf = [0u8; CHUNK_BYTES];
    let mut total = 0u64;
    loop {
        let n = file.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        total = total.checked_add(n as u64)?;
        if total > expected_len {
            return None;
        }
        hash.update(&buf[..n]);
    }
    (total == expected_len).then_some(())
}

/// Streams a link's target or a regular file's bytes into `hash` without loading it into RAM.
fn hash_held(at: &Path, rel: &str, hash: &mut Sha256) -> Option<()> {
    let meta = fs::symlink_metadata(at).ok()?;
    match meta.is_symlink() {
        // Its text and what it reaches: one `../config.env` reaches another file from each worktree.
        true => {
            let link = fs::read_link(at)
                .ok()?
                .into_os_string()
                .into_encoded_bytes();
            match fs::canonicalize(at) {
                Ok(to) if fs::metadata(&to).is_ok_and(|m| m.is_file()) => {
                    let target_len = fs::metadata(&to).ok()?.len();
                    if target_len > MAX_HASH_BYTES {
                        return None;
                    }
                    let total = (link.len() as u64)
                        .checked_add(1)?
                        .checked_add(target_len)?;
                    hash.update(format!("\0{rel}\0link{total}\0"));
                    hash.update(&link);
                    hash.update([0u8]);
                    stream_file(&to, target_len, hash)
                }
                Ok(to) => {
                    let tail = to.into_os_string().into_encoded_bytes();
                    let total = link.len() + 1 + tail.len();
                    hash.update(format!("\0{rel}\0link{total}\0"));
                    hash.update(&link);
                    hash.update([0u8]);
                    hash.update(&tail);
                    Some(())
                }
                Err(_) => {
                    let total = link.len() + 1;
                    hash.update(format!("\0{rel}\0link{total}\0"));
                    hash.update(&link);
                    hash.update([0u8]);
                    Some(())
                }
            }
        }
        // Never a pipe's read, which waits.
        false if meta.is_file() => {
            let len = meta.len();
            if len > MAX_HASH_BYTES {
                return None;
            }
            hash.update(format!("\0{rel}\0file{len}\0"));
            stream_file(at, len, hash)
        }
        false => None,
    }
}

/// Whether `rel` is the same in both folders: a link to the same place, or a file with the same bytes.
pub(super) fn same(a: &Path, b: &Path, rel: &str) -> bool {
    let (a, b) = (a.join(rel), b.join(rel));
    match (fs::symlink_metadata(&a), fs::symlink_metadata(&b)) {
        (Ok(x), Ok(y)) if x.is_symlink() && y.is_symlink() => fs::read_link(&a)
            .ok()
            .is_some_and(|l| fs::read_link(&b).ok() == Some(l)),
        (Ok(x), Ok(y)) if x.is_file() && y.is_file() && x.len() == y.len() => same_files(&a, &b),
        _ => false,
    }
}

/// Streams two same-length files in 64 KiB chunks so multi-GB ignored files never load into RAM.
fn same_files(a: &Path, b: &Path) -> bool {
    let (Ok(mut fa), Ok(mut fb)) = (fs::File::open(a), fs::File::open(b)) else {
        return false;
    };
    let (mut ba, mut bb) = ([0u8; CHUNK_BYTES], [0u8; CHUNK_BYTES]);
    loop {
        let Ok(na) = fa.read(&mut ba) else {
            return false;
        };
        if na == 0 {
            return matches!(fb.read(&mut bb[..1]), Ok(0));
        }
        if fb.read_exact(&mut bb[..na]).is_err() || ba[..na] != bb[..na] {
            return false;
        }
    }
}
