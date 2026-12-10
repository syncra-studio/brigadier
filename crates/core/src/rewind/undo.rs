//! Undo a restore, one deep [D384, D1196]: the restore's record is kept as it lands [D1213], and
//! the toast's Redo file changes puts back what it changed, only where each path is still exactly as
//! the restore left it [D1192].

use super::modes::{Modes, made, plain, same};
use super::repos::{Part, named};
use super::shared::{Lives, sharer};
use super::snap::{CHUNK, Shot, Store, split};
use super::{Op, checkout_locks, folded, refused};
use crate::{Spec, session, write_atomic};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::process::Stdio;

const FILE: &str = "restored.json";

/// The last restore: the folder just before it, where it put the paths, and which.
#[derive(Serialize, Deserialize)]
struct Restored {
    op: String,
    /// None for a folder chat's, whose own folder isn't a repo [D3105].
    pre: Option<Shot>,
    target: Option<String>,
    #[serde(default)]
    modes: Option<String>,
    paths: BTreeSet<String>,
    #[serde(default)]
    repos: Vec<Part>,
    /// The user's own files it brought back: Redo never removes them [D26].
    #[serde(default)]
    theirs: Vec<String>,
}

/// A rewind that landed: a restore's record replaces the last one, any other rewind removes it, so
/// Undo only ever reaches the latest; then its operation goes, never before [D1213].
pub(super) fn close(spec: &Spec, op: &Op) -> io::Result<()> {
    let path = spec.dir.join(FILE);
    let main = op.pre.is_some() && op.target.is_some() && !op.paths.is_empty();
    match main || !op.repos.is_empty() {
        true => {
            let mut r = Restored {
                op: op.op.clone(),
                pre: op.pre.clone(),
                target: op.target.clone(),
                modes: op.modes.clone(),
                paths: op.paths.clone(),
                repos: op.repos.clone(),
                theirs: op.hand.clone(),
            };
            let all = r.paths.iter().cloned().chain(named(&r.repos));
            let all: BTreeSet<String> = all.collect();
            // What's named as the user's is only written where it was gone.
            r.theirs.retain(|p| all.contains(p));
            r.paths.retain(|p| !r.theirs.contains(p));
            for part in &mut r.repos {
                let name = &part.name;
                (part.paths).retain(|p| !r.theirs.contains(&format!("{name}/{p}")));
            }
            write_atomic(&path, &serde_json::to_vec(&r)?)
        }
        _ => match fs::remove_file(&path) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        },
    }?;
    super::clear(spec)
}

/// Puts `paths` back as `pre` has them, each only where it's still exactly as `target` has it:
/// one changed since, unreadable, kept out of snapshots or that a write would go through stays,
/// and is returned [D1078, D1192]. `cut`: a rollback, whose write-back may not have finished.
pub(super) fn put_back(
    store: &Store,
    pre: &Shot,
    target: &Shot,
    paths: &BTreeSet<String>,
    cut: bool,
) -> io::Result<Vec<String>> {
    if paths.is_empty() {
        return Ok(vec![]);
    }
    let modes = store.modes(target)?;
    let made = match cut {
        true => Some(made(&store.git.join("index"))?),
        false => None,
    };
    let mut held = holds_many(store, &target.tree, modes.as_ref(), paths, made)?;
    // A rollback cut short too has put some back, all but their permissions.
    if made.is_some() {
        let rest: BTreeSet<String> = paths.difference(&held).cloned().collect();
        if !rest.is_empty() {
            let before = store.modes(pre)?;
            let with_cut = holds_many(store, &pre.tree, before.as_ref(), &rest, made)?;
            let exact = holds_many(store, &pre.tree, before.as_ref(), &with_cut, None)?;
            held.extend(with_cut.difference(&exact).cloned());
        }
    }
    let (back, _) = store.open(&held);
    store.write_back(pre, &back)?;
    Ok(paths.difference(&back).cloned().collect())
}

type DigestKey = (u64, [u8; 32]);

fn hash_bytes(bytes: &[u8]) -> DigestKey {
    let mut h = Sha256::new();
    h.update(bytes);
    (bytes.len() as u64, h.finalize().into())
}

fn hash_file(path: &Path, buf: &mut [u8]) -> io::Result<DigestKey> {
    let mut file = fs::File::open(path)?;
    let mut h = Sha256::new();
    let mut total = 0u64;
    loop {
        let n = file.read(buf)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        h.update(&buf[..n]);
    }
    Ok((total, h.finalize().into()))
}

/// Batched check of which `paths` on disk still match `tree` (type, mode, and bytes) using
/// chunked `git ls-tree -z` + streaming SHA-256 over a single `git cat-file --batch` so large
/// restored trees never buffer 2x file bytes in RAM.
fn holds_many(
    store: &Store,
    tree: &str,
    modes: Option<&Modes>,
    paths: &BTreeSet<String>,
    cut: Option<u32>,
) -> io::Result<BTreeSet<String>> {
    if paths.is_empty() {
        return Ok(BTreeSet::new());
    }
    let _shared = store.lock_shared()?;
    let index = store.git.join("index");
    let mut entries: HashMap<String, (String, String, String)> = HashMap::new();
    let list: Vec<&str> = paths.iter().map(String::as_str).collect();
    for chunk in list.chunks(CHUNK) {
        // `-r -t` emits both nested blobs and tree entries even when `chunk` names both `b` and `b/c.txt`.
        let mut args = vec!["ls-tree", "-r", "-t", "-z", tree, "--"];
        args.extend_from_slice(chunk);
        let raw = store.read_unlocked(&args)?;
        for line in split(raw)? {
            if let Some((meta, path)) = line.split_once('\t') {
                let mut parts = meta.split(' ');
                if let (Some(mode), Some(kind), Some(oid)) =
                    (parts.next(), parts.next(), parts.next())
                {
                    entries.insert(path.into(), (mode.into(), kind.into(), oid.into()));
                }
            }
        }
    }
    let gone = |e: io::Error| {
        matches!(
            e.kind(),
            io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
        )
    };
    let mut ok = BTreeSet::new();
    let mut check_blobs: Vec<(String, String, DigestKey)> = vec![];
    let mut buf = vec![0u8; 64 * 1024];
    for path in paths {
        // Under another letter case it's some other path's file.
        let disk = match store.spelled(path).is_some_and(|there| there != *path) {
            true => Err(io::ErrorKind::NotFound.into()),
            false => fs::symlink_metadata(store.cwd().join(path)),
        };
        let Some((mode, kind, oid)) = entries.get(path) else {
            if disk.is_err_and(gone) {
                ok.insert(path.clone());
            }
            continue;
        };
        if kind == "tree" {
            if disk.map_or_else(gone, |m| m.is_dir()) {
                ok.insert(path.clone());
            }
            continue;
        }
        let Ok(disk) = disk else {
            continue;
        };
        if kind != "blob" {
            continue;
        }
        let digest = match mode.as_str() {
            "120000" if disk.is_symlink() => fs::read_link(store.cwd().join(path))
                .map(|l| hash_bytes(&l.into_os_string().into_encoded_bytes())),
            // Git on Windows with no symlinks checks a link out as a file of its text.
            "120000" if cfg!(windows) && disk.is_file() => {
                hash_file(&store.cwd().join(path), &mut buf)
            }
            "100644" | "100755" if disk.is_file() => {
                #[cfg(unix)]
                let now = disk.mode() & 0o777;
                #[cfg(windows)]
                let now = plain(mode).unwrap_or(0o644);
                if !plain(mode).is_some_and(|p| same(modes, path, p, now, cut)) {
                    continue;
                }
                hash_file(&store.cwd().join(path), &mut buf)
            }
            _ => continue,
        };
        if let Ok(digest) = digest {
            check_blobs.push((path.clone(), oid.clone(), digest));
        }
    }
    if check_blobs.is_empty() {
        return Ok(ok);
    }
    let unique: BTreeSet<&str> = check_blobs.iter().map(|(_, oid, _)| oid.as_str()).collect();
    let blobs = read_blob_hashes(store, &index, &unique, &mut buf)?;
    for (path, oid, digest) in check_blobs {
        if blobs.get(&oid).is_some_and(|stored| *stored == digest) {
            ok.insert(path);
        }
    }
    Ok(ok)
}

/// Streams all requested `oids` from `store` in a single `git cat-file --batch` invocation,
/// hashing each blob in 64 KiB chunks into `(len, sha256)` without holding blob bytes in RAM.
fn read_blob_hashes(
    store: &Store,
    index: &Path,
    oids: &BTreeSet<&str>,
    buf: &mut [u8],
) -> io::Result<HashMap<String, DigestKey>> {
    let mut out = HashMap::new();
    let mut cmd = store.store(index, &["cat-file", "--batch"]);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn()?;
    let req: String = oids.iter().map(|oid| format!("{oid}\n")).collect();
    let stdin = child.stdin.take();
    let writer = std::thread::spawn(move || {
        if let Some(mut s) = stdin {
            let _ = s.write_all(req.as_bytes());
        }
    });
    if let Some(stdout) = child.stdout.take() {
        let mut reader = BufReader::new(stdout);
        let mut header = String::new();
        for oid in oids {
            header.clear();
            if reader.read_line(&mut header)? == 0 {
                break;
            }
            let parts: Vec<&str> = header.trim_end().split(' ').collect();
            if parts.len() == 3
                && let Ok(size) = parts[2].parse::<u64>()
            {
                let mut h = Sha256::new();
                let mut left = size;
                while left > 0 {
                    let take = left.min(buf.len() as u64) as usize;
                    reader.read_exact(&mut buf[..take])?;
                    h.update(&buf[..take]);
                    left -= take as u64;
                }
                let mut nl = [0u8; 1];
                let _ = reader.read_exact(&mut nl);
                if parts[1] == "blob" {
                    out.insert((*oid).to_string(), (size, h.finalize().into()));
                }
            }
        }
    }
    let _ = writer.join();
    let _ = child.wait();
    Ok(out)
}

/// Undoes the restore that rewind `op` made, under the fence a turn start takes and the exclusive
/// checkout lock [D1089]. Refused while this session's turn or background work runs, or another
/// session works in the folder.
pub fn undo_restore(data: &Path, spec: &Spec, op: &str, live: Lives) -> io::Result<Value> {
    let (fence, mut checkout) = session::fence(data, spec)?;
    let _fence = fence;
    // Exchanged, as `apply` does: the exclusive lock would wait on this process's shared one.
    checkout.take();
    let _exclusive = checkout_locks(data, spec, true)?;
    Ok(run(data, spec, op, live).unwrap_or_else(|e| e))
}

fn run(data: &Path, spec: &Spec, op: &str, live: Lives) -> Result<Value, Value> {
    let path = spec.dir.join(FILE);
    let gone = || {
        refused(
            "gone",
            "Only the last rewind's changes can be put back, once.",
        )
    };
    let r: Restored = (fs::read(&path).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .filter(|r: &Restored| r.op == op)
        .ok_or_else(gone)?;
    let f = folded(spec)?;
    if !f.turn.is_none() {
        return Err(refused("running", "Stop the turn or let it finish first."));
    }
    if live(spec, &f).jobs > 0 {
        return Err(refused(
            "jobs",
            "Background work from this session is still running. Stop it first.",
        ));
    }
    let store = Store::of(spec).filter(|_| r.target.is_some());
    if store.is_none() && r.target.is_some() {
        return Err(gone());
    }
    // With no turns of its own to weigh, only a sharer working now is named.
    let here =
        (store.as_ref()).and_then(|s| sharer(data, spec, s, &[], live).map(|(_, with)| with));
    if let Some(with) = here.or_else(|| super::repos::busy(data, spec, &r.repos, live)) {
        let name = (crate::load(data, &with).ok()).map_or("Another session".into(), |o| {
            crate::share::title(&o).to_string()
        });
        return Err(refused(
            "busy",
            format!("Files stay: {name} is working in this folder now."),
        ));
    }
    let mine = match (&store, &r.pre, &r.target) {
        (Some(store), Some(pre), Some(target)) => {
            put_back(store, pre, &Shot::at(target, &r.modes), &r.paths, false)
        }
        _ => Ok(vec![]),
    };
    let mut kept = (mine.and_then(|mut kept| {
        kept.extend(super::repos::put_back(spec, &r.repos, false)?);
        Ok(kept)
    }))
    .map_err(|e| refused("failed", e.to_string()))?;
    // One deep: gone once used. Left behind, a second Undo finds every path changed and keeps it.
    let _ = fs::remove_file(&path);
    let undone = r.paths.len() + named(&r.repos).len() - kept.len();
    kept.extend(r.theirs);
    Ok(json!({"ok": true, "undone": undone, "kept": kept}))
}
