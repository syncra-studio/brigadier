//! A worktree starts from a build of its project, not from nothing: made or restored, it takes the
//! build output of the checkout on its base (a worker's lead), then of the repository's own.

use super::{cow, exact, foreign, found_missing, git};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

// shortcut: a fixed list of common build output (proposed); widen it when a tool's output is named as lost.
pub(super) const BUILT: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".react-router",
    ".vite",
    ".output",
    ".astro",
    ".tanstack",
    ".nitro",
    ".wrangler",
    ".turbo",
    ".parcel-cache",
    ".cache",
    ".eslintcache",
    ".tsbuildinfo",
    "coverage",
    "tmp",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".venv",
    "venv",
    ".gradle",
    ".DS_Store",
    "__MACOSX",
];

/// Those a build or an install makes again by itself, which a finished worker's worktree or a
/// lossless archive can free (`made_by_tool` requires a build manifest beside generic names like
/// `dist`, `build`, `out`, and `coverage`).
pub(super) const REBUILT: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    "coverage",
    ".cache",
    ".vite",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".react-router",
    ".output",
    ".astro",
    ".tanstack",
    ".nitro",
    ".turbo",
    ".parcel-cache",
    ".eslintcache",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".gradle",
    ".expo",
    ".wrangler",
    "Pods",
];

/// Their tools check each file against its sources, so any commit's do: cargo builds the project's
/// own crates again, as their sources are newer, and takes the rest as built.
const CHECKED: &[&str] = &[
    "target",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".turbo",
    ".parcel-cache",
    ".gradle",
];
/// What a `node_modules` was installed by; nothing checks it as code runs.
const LOCKS: &[&str] = &[
    "pnpm-lock.yaml",
    "package-lock.json",
    "npm-shrinkwrap.json",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
];

/// Build manifests that identify a sibling `dist`/`build`/`out`/`coverage` dir as build output.
const BUILD_MANIFESTS: &[&str] = &[
    "package.json",
    "tsconfig.json",
    "vite.config.ts",
    "vite.config.mts",
    "vite.config.js",
    "vite.config.mjs",
    "next.config.js",
    "next.config.mjs",
    "next.config.ts",
    "Cargo.toml",
    "pyproject.toml",
    "setup.py",
    "Makefile",
    "CMakeLists.txt",
    "build.gradle",
    "build.gradle.kts",
    "pom.xml",
    "go.mod",
    "composer.json",
    "Gemfile",
    "mix.exs",
    "pubspec.yaml",
];

/// A `target`, `node_modules`, `Pods`, `dist`, `build`, `out`, or `coverage` folder is the tool's
/// only beside its manifest, else maybe anyone's folder.
pub(super) fn made_by_tool(dir: &Path) -> bool {
    let Some(up) = dir.parent() else {
        return false;
    };
    match dir.file_name().and_then(|n| n.to_str()) {
        Some("target") => up.join("Cargo.toml").is_file(),
        Some("node_modules") => up.join("package.json").is_file(),
        Some("Pods") => up.join("Podfile").is_file(),
        Some("dist" | "build" | "out" | "coverage") => {
            BUILD_MANIFESTS.iter().any(|m| up.join(m).is_file())
        }
        _ => true,
    }
}

/// Clones each rebuildable build folder `to` lacks, from the checkout on `base`, then from `repo`'s:
/// those of `CHECKED` from any commit; a `node_modules` where the lockfiles beside it and at the top
/// are the same; the rest (`.next`…) only where both are one snapshot (`exact`). Only as a clone the
/// disk shares (APFS, a reflink), never a copy that takes the space again. One that fails is built.
/// Each is cloned in `stage` and moved into place whole, so a build never reads half of one [D56];
/// `beside`, for a copy beside its agent, runs that move and splits big folders. `first` runs
/// once, right before its first clone. How many folders it shared.
pub fn seed(
    repo: &Path,
    base: &str,
    to: &Path,
    picks: &[String],
    stage: &Path,
    beside: Option<&Place<'_>>,
    first: &mut dyn FnMut(),
) -> usize {
    let mut from: Vec<PathBuf> = on(repo, base).into_iter().collect();
    from.extend(Some(repo.to_path_buf()).filter(|r| !from.contains(r)));
    // Their builds all running: a clean sibling's no build holds, the latest built [D56].
    let warm = |s: &PathBuf| s.join("target").is_dir() && !building(&s.join("target"));
    if !from.iter().any(warm) && from.iter().any(|s| building(&s.join("target"))) {
        from.extend(sibling(repo, warm));
    }
    let mut first = Some(first);
    let mut once = || {
        if let Some(f) = first.take() {
            f()
        }
    };
    let mut selected_cache = None;
    (from.iter().filter(|s| !crate::os::same_path(s, to)))
        .map(|src| {
            clone_built(
                repo,
                src,
                to,
                picks,
                stage,
                beside,
                &mut once,
                &mut selected_cache,
            )
            .unwrap_or_else(|e| {
                eprintln!("seed: {} not shared: {e}", src.display());
                0
            })
        })
        .sum()
}

/// The checkout with `base` checked out, but the repository's own.
fn on(repo: &Path, base: &str) -> Option<PathBuf> {
    let list = git(repo, &["worktree", "list", "--porcelain"]).ok()?;
    let want = format!("branch refs/heads/{base}");
    (list.split("\n\n"))
        .filter(|w| w.lines().any(|l| l == want))
        .find_map(|w| {
            w.lines()
                .next()?
                .strip_prefix("worktree ")
                .map(PathBuf::from)
        })
        .filter(|p| p.is_dir())
}

/// A clean worktree of `repo` that's `warm` (none of `seed`'s are), the latest built.
fn sibling(repo: &Path, warm: impl Fn(&PathBuf) -> bool) -> Option<PathBuf> {
    let list = git(repo, &["worktree", "list", "--porcelain"]).ok()?;
    let all = (list.lines().filter_map(|l| l.strip_prefix("worktree "))).map(PathBuf::from);
    let clean =
        |p: &PathBuf| git(p, &["status", "--porcelain", "-uno"]).is_ok_and(|s| s.is_empty());
    let built = |p: &PathBuf| p.join("target").metadata().and_then(|m| m.modified()).ok();
    all.filter(warm).filter(clean).max_by_key(built)
}

#[allow(clippy::too_many_arguments)]
fn clone_built(
    repo: &Path,
    src: &Path,
    to: &Path,
    picks: &[String],
    stage: &Path,
    beside: Option<&Place<'_>>,
    first: &mut dyn FnMut(),
    selected_cache: &mut Option<Vec<String>>,
) -> io::Result<usize> {
    // Bail in <0.2 ms on ext4, standard NTFS, HFS+, or cross-volume before any git/fs walk!
    if !cow::supports_cow(src, to) {
        return Ok(0);
    }
    let started = std::time::SystemTime::now();
    let (top, inside) = (
        brigadier_frames::canonical(src)?,
        brigadier_frames::canonical(to)?,
    );
    let session_dir = stage.parent();
    let mut exact_cache: Option<bool> = None;
    let mut cloned = 0;
    let mut cloned_target = false;
    for dir in found_missing(src, repo, picks, REBUILT, Some(to), selected_cache)? {
        if session_dir.is_some_and(|d| {
            !d.join("session.json").exists()
                || crate::session::retired(d).is_some()
                || d.join(super::super::copy::COPY_CANCEL).exists()
        }) {
            break;
        }
        let Ok(rel) = dir.strip_prefix(src) else {
            continue;
        };
        let name = rel.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let fits = match name {
            "target" => !building(&dir),
            "node_modules" => same_locks(src, to, rel.parent().unwrap_or(Path::new(""))),
            _ if CHECKED.contains(&name) => true,
            _ => match exact_cache {
                Some(v) => v,
                None => {
                    let v = exact(src, to)?;
                    exact_cache = Some(v);
                    v
                }
            },
        };
        let at = to.join(rel);
        if !fits || at.symlink_metadata().is_ok() || foreign(&dir, &[&top, src]) {
            continue;
        }
        // A link on the way (a tracked `pkg` linking out) would take the clone outside the session.
        let up = at.parent().unwrap_or(to);
        let existing = up.ancestors().find(|p| p.symlink_metadata().is_ok());
        let canon = brigadier_frames::canonical(existing.unwrap_or(to));
        if !canon.is_ok_and(|c| crate::os::path_starts_with(&c, &inside)) {
            eprintln!(
                "seed: {} not cloned: a link takes it outside the worktree",
                rel.display()
            );
            continue;
        }
        first();
        // Never made again in a session folder a delete took meanwhile.
        if let Err(e) = fs::create_dir(stage)
            && e.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(e);
        }
        let tmp = stage.join(cloned.to_string());
        let done = match name {
            "target" => clone_target(&dir, &tmp, 0),
            _ => cow::clone_tree(&dir, &tmp, beside.is_some()),
        };
        // One the agent made itself meanwhile stays its own, a `target` a build ran or runs in
        // too; but one with no profile in it (`cargo metadata`'s) gives way to the warm one.
        let into = &mut || {
            fs::create_dir_all(at.parent().unwrap_or(to))?;
            if name == "target" && at.is_dir() && profiles(&at).is_empty() {
                crate::os::trash::rename_with_retry(&at, &stage.join(format!("{cloned}.old")))?;
            }
            crate::os::trash::rename_with_retry(&tmp, &at)
        };
        let moved = done.and_then(|()| match beside {
            Some(place) => place(into),
            None => into(),
        });
        match moved {
            Ok(()) => {
                cloned += 1;
                if name == "target" {
                    cloned_target = true;
                }
            }
            // A part clone would pass for a whole one.
            Err(_) => crate::os::remove_tree(&tmp).or_else(|e| match e.kind() {
                io::ErrorKind::NotFound => Ok(()),
                _ => Err(e),
            })?,
        }
    }
    if cloned_target {
        let _ = cow::sync_built(src, to, beside.map(|_| started));
    }
    Ok(cloned)
}

/// `target` for a host dev build. No `incremental` caches, rebuilt anyway as the project's own
/// crates are, and most of its files; no `release`, `tmp`, app bundle or other machine's target.
pub(super) fn clone_target(from: &Path, to: &Path, depth: u8) -> io::Result<()> {
    fs::create_dir(to)?;
    let profile = |d: &Path| d.join("incremental").is_dir();
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let (name, dir) = (entry.file_name(), entry.file_type()?.is_dir());
        let name = name.to_string_lossy();
        let top =
            depth == 0 && (name == "tmp" || name.ends_with(".app") || dir && other_host(&name));
        if top || name == "incremental" || name == "release" {
            continue;
        }
        let (src, dst) = (entry.path(), to.join(entry.file_name()));
        // Only the top's children are looked into, never a `deps` of thousands.
        let holds = dir
            && (profile(&src)
                || (depth == 0 && fs::read_dir(&src)?.flatten().any(|e| profile(&e.path()))));
        match holds {
            true => clone_target(&src, &dst, depth + 1)?,
            false if dir && depth > 0 => clone_unlinked(&src, &dst)?,
            false => cow::clone_tree(&src, &dst, false)?,
        }
    }
    Ok(())
}

/// A cross target's dir, named by its triple (`x86_64-pc-windows-msvc`), for another machine.
fn other_host(name: &str) -> bool {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        os => os,
    };
    name.matches('-').count() >= 2
        && !(name.starts_with(std::env::consts::ARCH) && name.contains(os))
}

/// A profile's dir (`deps`, `.fingerprint`, `build`, ...) in one atomic clone, but where it holds
/// loose `.o`: those are skipped. macOS debug builds leave them, never read by cargo, their
/// binaries' debug info pointing at the source's own. A `deps` of 315k took 8.7 s whole, 2.5 s
/// without; each clone also deletes far faster.
fn clone_unlinked(from: &Path, to: &Path) -> io::Result<()> {
    let (mut objects, mut kept) = (false, vec![]);
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        match entry.file_name().as_encoded_bytes().ends_with(b".o") {
            true => objects = true,
            false => kept.push(entry),
        }
    }
    if !objects {
        return cow::clone_tree(from, to, false);
    }
    fs::create_dir(to)?;
    for entry in kept {
        cow::clone_tree(&entry.path(), &to.join(entry.file_name()), false)?;
    }
    Ok(())
}

/// One move of a whole clone into the worktree, for a copy beside its agent: under its lock, while
/// it's still there [D56].
pub type Place<'a> = dyn Fn(&mut dyn FnMut() -> io::Result<()>) -> io::Result<()> + 'a;

/// A profile's locks, by cargo's version: one, then a build's and an artifacts' (1.9x).
const CARGO_LOCKS: [&str; 3] = [".cargo-lock", ".cargo-build-lock", ".cargo-artifact-lock"];

/// A profile's dirs in `target`, a cross target's profile's too.
pub(super) fn profiles(target: &Path) -> Vec<PathBuf> {
    let dirs = |d: &Path| -> Vec<PathBuf> {
        let all = fs::read_dir(d).into_iter().flatten().flatten();
        // Only real ones: a linked dir may be another checkout's.
        let real = all.filter(|e| e.file_type().is_ok_and(|t| t.is_dir()));
        real.map(|e| e.path()).collect()
    };
    (dirs(target).into_iter())
        .flat_map(|p| dirs(&p).into_iter().chain([p]).collect::<Vec<_>>())
        .collect()
}

/// Whether a cargo build holds a profile's lock in `target`: a clone then may take half its writes.
fn building(target: &Path) -> bool {
    let locks = profiles(target)
        .into_iter()
        .flat_map(|d| CARGO_LOCKS.map(|l| d.join(l)));
    locks
        .filter_map(|l| fs::File::open(l).ok())
        .any(|f| matches!(f.try_lock_shared(), Err(fs::TryLockError::WouldBlock)))
}

/// Whether the lockfiles in `rel` and at the top are the same in both, one of them there at least.
fn same_locks(src: &Path, to: &Path, rel: &Path) -> bool {
    let mut any = false;
    for dir in [rel, Path::new("")] {
        for lock in LOCKS {
            match (
                fs::read(src.join(dir).join(lock)),
                fs::read(to.join(dir).join(lock)),
            ) {
                (Ok(a), Ok(b)) if a == b => any = true,
                (Err(_), Err(_)) => {}
                _ => return false,
            }
        }
    }
    any
}

/// What of a finished worktree's build output `seed` wouldn't give a checkout of `to` there: a
/// `node_modules` whose lockfiles change or that has none, the rest but `CHECKED` built from another
/// tree, and any linking into `from`, which moves [D15]. The rest, by path. None while a cargo
/// build holds a `target`.
pub(in crate::worktrees) fn kept(
    from: &Path,
    repo: &Path,
    picks: &[String],
    to: &str,
) -> io::Result<Option<Vec<PathBuf>>> {
    let tree = |c: &str| git(from, &["rev-parse", &format!("{c}^{{tree}}")]);
    let exact = tree("HEAD")? == tree(to)?;
    let top = brigadier_frames::canonical(from)?;
    let mut kept = vec![];
    let mut selected_cache = None;
    for dir in found_missing(from, repo, picks, REBUILT, None, &mut selected_cache)? {
        let Ok(rel) = dir.strip_prefix(from) else {
            continue;
        };
        let name = rel.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let fits = match name {
            "target" if building(&dir) => return Ok(None),
            "node_modules" => locks_stay(from, to, rel.parent().unwrap_or(Path::new(""))),
            _ => exact || name == "target" || CHECKED.contains(&name),
        };
        if fits && !foreign(&dir, &[&top, from]) {
            kept.push(rel.to_path_buf());
        }
    }
    Ok(Some(kept))
}

/// Whether a lockfile is in `rel` or at the top, and none of them differs between HEAD and `to`.
fn locks_stay(from: &Path, to: &str, rel: &Path) -> bool {
    let all: Vec<String> = [rel, Path::new("")]
        .iter()
        .flat_map(|d| LOCKS.iter().map(|l| d.join(l).display().to_string()))
        .collect();
    let mut args = vec!["diff", "--quiet", "HEAD", to, "--"];
    args.extend(all.iter().map(String::as_str));
    all.iter().any(|l| from.join(l).is_file()) && git(from, &args).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("brigadier-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_target_is_cargos_only_beside_a_manifest() {
        let repo = fresh("manifest");
        assert!(!made_by_tool(&repo.join("target")));
        assert!(!made_by_tool(&repo.join("node_modules")));
        assert!(made_by_tool(&repo.join(".next")));
        fs::write(repo.join("Cargo.toml"), "").unwrap();
        fs::write(repo.join("package.json"), "{}").unwrap();
        assert!(made_by_tool(&repo.join("target")) && made_by_tool(&repo.join("node_modules")));
        fs::remove_dir_all(&repo).unwrap();
    }
}
