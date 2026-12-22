//! Snapshotting and restoring a served direction's changed files in its designer's own worktree.
//! Never reads or writes in the user's repository or the lead's worktree, and never restores while
//! the designer is drawing.

use brigadier_core::board::{Board, Frame};
use brigadier_core::{self as core};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime};

const MANIFEST: &str = ".worktree.json";
const MAX_FILE_BYTES: u64 = 25 * 1024 * 1024;

#[derive(Serialize, Deserialize, Default)]
struct Manifest {
    #[serde(default)]
    deleted: Vec<String>,
}

pub(super) struct DesignerTree {
    pub wdir: PathBuf,
    pub wt: PathBuf,
    pub base_commit: String,
    pub busy: bool,
}

pub(super) enum TreeErr {
    NoDesigner,
    Gone,
}

/// Validates that `frame_id`'s designer owns a private worktree strictly inside `sessions/<wid>/`,
/// disjoint from both `owner`'s folder and the user's repository.
pub(super) fn designer_tree(
    data: &Path,
    owner: &str,
    b: &Board,
    frame_id: &str,
) -> Result<DesignerTree, TreeErr> {
    let wid = b
        .on(frame_id, "designer")
        .map(|a| a.id.as_str())
        .filter(|&id| !id.is_empty() && id != owner)
        .ok_or(TreeErr::NoDesigner)?;
    if !crate::workers::link(data, wid).is_some_and(|l| l.parent == owner) {
        return Err(TreeErr::NoDesigner);
    }
    let wdir = core::session_dir(data, wid);
    if !core::worktrees::present(&wdir) {
        return Err(TreeErr::Gone);
    }
    let wt_raw = core::worktrees::folder(&wdir).ok_or(TreeErr::Gone)?;
    let lands = core::worktrees::lands(&wdir)
        .ok()
        .flatten()
        .filter(|l| !l.base_commit.is_empty())
        .ok_or(TreeErr::Gone)?;
    if !wt_raw.is_dir() {
        return Err(TreeErr::Gone);
    }
    let wt = brigadier_frames::canonical(&wt_raw).map_err(|_| TreeErr::Gone)?;
    let wdir_canon = brigadier_frames::canonical(&wdir).unwrap_or_else(|_| wdir.clone());
    let owner_dir = core::session_dir(data, owner);
    let owner_canon = brigadier_frames::canonical(&owner_dir).unwrap_or(owner_dir);
    let repo_canon =
        brigadier_frames::canonical(&lands.repo).unwrap_or_else(|_| lands.repo.clone());
    if !core::os::path_starts_with(&wt, &wdir_canon)
        || core::os::path_starts_with(&wt, &owner_canon)
        || wt == repo_canon
        || core::os::path_starts_with(&repo_canon, &wt)
    {
        return Err(TreeErr::NoDesigner);
    }
    let busy = b
        .agents
        .iter()
        .any(|a| a.frame == frame_id && a.role == "designer" && a.state == "working");
    Ok(DesignerTree {
        wdir,
        wt,
        base_commit: lands.base_commit,
        busy,
    })
}

pub(super) fn worktree_available(data: &Path, owner: &str, b: &Board, frame_id: &str) -> bool {
    designer_tree(data, owner, b, frame_id).is_ok()
}

/// Enriches outgoing `Board` JSON with `worktreeGone: true` on served frames with 2+ versions whose
/// designer's worktree is gone, without altering `Frame` on disk or shared struct fields.
pub(super) fn enrich_board(data: &Path, b: &Board) -> Value {
    let mut val = json!(b);
    mark_feature(data, b, &mut val);
    if let Some(more) = val["more"].as_array_mut() {
        for (feat, fval) in b.more.iter().zip(more.iter_mut()) {
            mark_feature(data, feat, fval);
        }
    }
    val
}

fn mark_feature(data: &Path, feat: &Board, fval: &mut Value) {
    let Some(frames) = fval["frames"].as_array_mut() else {
        return;
    };
    for (f, fv) in feat.frames.iter().zip(frames.iter_mut()) {
        if f.kind == "direction"
            && f.path.is_none()
            && f.versions >= 2
            && !worktree_available(data, &feat.session, feat, &f.id)
        {
            fv["worktreeGone"] = json!(true);
        }
    }
}

/// Per-frame mask of `worktreeGone` across all features, so `Watch` pushes when a worktree goes.
pub(super) fn gone_mask(data: &Path, b: &Board) -> Vec<(String, bool)> {
    (b.all().flat_map(|feat| {
        feat.frames
            .iter()
            .filter(|f| f.kind == "direction" && f.path.is_none() && f.versions >= 2)
            .map(move |f| {
                (
                    f.id.clone(),
                    !worktree_available(data, &feat.session, feat, &f.id),
                )
            })
    }))
    .collect()
}

fn safe_rel(rel: &str) -> bool {
    let mut comps = Path::new(rel).components();
    let Some(first) = comps.next() else {
        return false;
    };
    if first == Component::Normal(".git".as_ref()) {
        return false;
    }
    matches!(first, Component::Normal(_)) && comps.all(|c| matches!(c, Component::Normal(_)))
}

fn no_symlink_between(root: &Path, target: &Path) -> bool {
    let Ok(rel) = target.strip_prefix(root) else {
        return false;
    };
    let mut cur = root.to_path_buf();
    for c in rel.components() {
        cur.push(c);
        if let Ok(meta) = fs::symlink_metadata(&cur)
            && meta.file_type().is_symlink()
        {
            return false;
        }
    }
    true
}

fn git_raw(wt: &Path, args: &[&str]) -> io::Result<Vec<u8>> {
    let mut cmd = brigadier_frames::spawn::git();
    for key in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_COMMON_DIR",
        "GIT_INDEX_FILE",
        "GIT_PREFIX",
    ] {
        cmd.env_remove(key);
    }
    cmd.env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.fsmonitor=false",
        ])
        .arg("-C")
        .arg(wt)
        .args(args);
    let out = cmd.output()?;
    if !out.status.success() {
        let why = String::from_utf8_lossy(&out.stderr);
        return Err(io::Error::other(format!(
            "git {}: {}",
            args.join(" "),
            why.trim()
        )));
    }
    Ok(out.stdout)
}

struct TreeDiff {
    /// Files modified or added relative to `base_commit`, plus untracked and `mockup-fixtures/`.
    present: BTreeSet<String>,
    /// Tracked files that existed in `base_commit` and are deleted now.
    deleted_base: BTreeSet<String>,
    /// Tracked files modified/deleted/type-changed that existed in `base_commit`.
    in_base: BTreeSet<String>,
}

fn diff_tree(tree: &DesignerTree) -> io::Result<TreeDiff> {
    let mut out = TreeDiff {
        present: BTreeSet::new(),
        deleted_base: BTreeSet::new(),
        in_base: BTreeSet::new(),
    };
    let diff = git_raw(
        &tree.wt,
        &[
            "diff",
            "--no-renames",
            "--name-status",
            "-z",
            &tree.base_commit,
        ],
    )?;
    let mut parts = diff
        .split(|&b| b == 0)
        .filter(|s| !s.is_empty())
        .map(|s| String::from_utf8_lossy(s).into_owned());
    while let (Some(status), Some(path)) = (parts.next(), parts.next()) {
        let rel = path.replace('\\', "/");
        if !safe_rel(&rel) {
            continue;
        }
        let code = status.chars().next().unwrap_or('M');
        if code != 'A' {
            out.in_base.insert(rel.clone());
        }
        if code == 'D' {
            out.deleted_base.insert(rel);
        } else {
            out.present.insert(rel);
        }
    }
    let others = git_raw(
        &tree.wt,
        &["ls-files", "--others", "--exclude-standard", "-z"],
    )?;
    for raw in others.split(|&b| b == 0).filter(|s| !s.is_empty()) {
        let rel = String::from_utf8_lossy(raw).replace('\\', "/");
        if safe_rel(&rel) {
            out.present.insert(rel);
        }
    }
    let mut roots = vec![tree.wt.join(super::setup::FOLDER)];
    if let Some(app) = super::setup::app(&tree.wdir, &tree.wt) {
        let af = app.root.join(super::setup::FOLDER);
        if !roots.contains(&af) {
            roots.push(af);
        }
    }
    for root in roots {
        collect_rel(&tree.wt, &root, &mut out.present);
    }
    Ok(out)
}

fn collect_rel(base: &Path, dir: &Path, into: &mut BTreeSet<String>) {
    let Ok(meta) = fs::symlink_metadata(dir) else {
        return;
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return;
    }
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = entry.path();
        let Ok(m) = fs::symlink_metadata(&p) else {
            continue;
        };
        if m.file_type().is_symlink() {
            continue;
        }
        if m.is_dir() {
            collect_rel(base, &p, into);
        } else if m.is_file()
            && let Ok(rel) = p.strip_prefix(base)
        {
            let rel = rel.to_string_lossy().replace('\\', "/");
            if safe_rel(&rel) {
                into.insert(rel);
            }
        }
    }
}

/// Snapshots `tree`'s changed/untracked/deleted files against `base_commit` into version dir `to`.
pub(super) fn snapshot(tree: &DesignerTree, to: &Path) -> io::Result<()> {
    let _lock = core::worktrees::lock(&tree.wdir)?;
    let diff = diff_tree(tree)?;
    let files_dir = to.join("files");
    fs::create_dir_all(&files_dir)?;
    for rel in &diff.present {
        let src = tree.wt.join(rel);
        let Ok(meta) = fs::symlink_metadata(&src) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > MAX_FILE_BYTES {
            continue;
        }
        let Ok(canon) = brigadier_frames::canonical(&src) else {
            continue;
        };
        if !core::os::path_starts_with(&canon, &tree.wt) {
            continue;
        }
        let dst = files_dir.join(rel);
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(&src, &dst)?;
    }
    let manifest = Manifest {
        deleted: diff.deleted_base.into_iter().collect(),
    };
    core::write_atomic(&to.join(MANIFEST), &serde_json::to_vec(&manifest)?)
}

pub(super) fn is_tree_snapshot(from: &Path) -> bool {
    from.join(MANIFEST).is_file()
}

/// Restores `from` into `tree.wt`, reverting later edits, untracked additions and deletions.
pub(super) fn restore(tree: &DesignerTree, from: &Path) -> Result<(), String> {
    if tree.busy {
        return Err("Wait for this drawing to finish before switching versions.".into());
    }
    let raw = fs::read(from.join(MANIFEST))
        .map_err(|e| format!("Could not read saved version manifest: {e}"))?;
    let manifest: Manifest =
        serde_json::from_slice(&raw).map_err(|e| format!("Bad saved version manifest: {e}"))?;
    let deleted: BTreeSet<String> = manifest
        .deleted
        .into_iter()
        .filter(|p| safe_rel(p))
        .collect();
    let files_dir = from.join("files");
    let mut saved = BTreeSet::new();
    collect_rel(&files_dir, &files_dir, &mut saved);

    let _lock = core::worktrees::lock(&tree.wdir).map_err(|e| e.to_string())?;
    let current = diff_tree(tree).map_err(|e| format!("Could not inspect worktree: {e}"))?;

    // One too big to be saved with a version stays as it is: it could never come back.
    let too_big =
        |rel: &str| fs::symlink_metadata(tree.wt.join(rel)).is_ok_and(|m| m.len() > MAX_FILE_BYTES);
    saved.retain(|rel| !too_big(rel));

    let mut checkout_base = Vec::new();
    let mut remove = BTreeSet::new();
    for rel in &current.in_base {
        if !saved.contains(rel) && !deleted.contains(rel) && !too_big(rel) {
            checkout_base.push(rel.clone());
        }
    }
    for rel in &current.present {
        if !current.in_base.contains(rel) && !saved.contains(rel) {
            remove.insert(rel.clone());
        }
    }
    for rel in &deleted {
        remove.insert(rel.clone());
    }

    for chunk in checkout_base.chunks(64) {
        let mut args = vec!["checkout", tree.base_commit.as_str(), "--"];
        args.extend(chunk.iter().map(String::as_str));
        git_raw(&tree.wt, &args).map_err(|e| format!("Could not restore base files: {e}"))?;
    }
    for rel in &remove {
        let dst = tree.wt.join(rel);
        if !too_big(rel) && no_symlink_between(&tree.wt, &dst) && dst.is_file() {
            let _ = fs::remove_file(&dst);
            prune_empty_parents(&tree.wt, &dst);
        }
    }
    for rel in &saved {
        let src = files_dir.join(rel);
        let dst = tree.wt.join(rel);
        if !no_symlink_between(&tree.wt, &dst) {
            return Err("Refused to write through a symbolic link in worktree.".into());
        }
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Could not create folder in worktree: {e}"))?;
        }
        let was = fs::metadata(&dst).and_then(|m| m.modified()).ok();
        fs::copy(&src, &dst).map_err(|e| format!("Could not write {rel}: {e}"))?;
        // A copy can keep the saved file's older date, and a plain server then answers "not
        // modified": each restored file is newer than the one it replaces, to the second.
        let now = SystemTime::now();
        let date = was.map_or(now, |was| now.max(was + Duration::from_secs(1)));
        if let Ok(file) = fs::File::options().write(true).open(&dst) {
            let _ = file.set_modified(date);
        }
    }
    Ok(())
}

fn prune_empty_parents(root: &Path, file: &Path) {
    let mut cur = file.parent();
    while let Some(dir) = cur {
        if dir == root || fs::remove_dir(dir).is_err() {
            break;
        }
        cur = dir.parent();
    }
}

/// Source description for `build::order`: names saved version files on disk when `f.path` is None.
pub(super) fn build_source(version_dir: &Path, f: &Frame) -> Option<String> {
    let files_dir = version_dir.join("files");
    if !files_dir.is_dir() {
        return None;
    }
    let mut saved = BTreeSet::new();
    collect_rel(&files_dir, &files_dir, &mut saved);
    match saved.len() {
        0 => None,
        1 => {
            let only = files_dir.join(saved.iter().next()?);
            Some(format!("{} (saved file: {})", f.url, only.display()))
        }
        _ => Some(format!(
            "{} (saved files in {})",
            f.url,
            files_dir.display()
        )),
    }
}
