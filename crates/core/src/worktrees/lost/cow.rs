//! Cross-platform Copy-on-Write (CoW) cloning and instant capability probing:
//! - macOS APFS: `clonefile(2)` with directory-level splitting (no per-file syscall storms).
//! - Linux Btrfs/XFS/bcachefs: native `ioctl(FICLONE)` with timestamp & symlink preservation.
//! - Windows ReFS / Dev Drive: `DeviceIoControl(FSCTL_DUPLICATE_EXTENTS_TO_FILE)`.
//!
//! Fails fast (<0.2 ms) on non-CoW filesystems (ext4, standard NTFS, HFS+, cross-volume).

use std::fs;
use std::io;
use std::path::Path;

/// Probes whether CoW cloning works from `src_root` into `dst_root` in <0.2 ms without writing
/// into `src_root`. Returns `false` immediately on ext4, standard NTFS, HFS+, or cross-volume.
pub(super) fn supports_cow(src_root: &Path, dst_root: &Path) -> bool {
    let Some(sample) = find_sample_file(src_root) else {
        return false;
    };
    let probe = dst_root.join(format!(
        ".brigadier-cow-probe-{}",
        brigadier_frames::system::uuid()
    ));
    let ok = clone_file(&sample, &probe).is_ok();
    let _ = fs::remove_file(&probe);
    ok
}

fn find_sample_file(root: &Path) -> Option<std::path::PathBuf> {
    let mut subdirs = vec![];
    for entry in fs::read_dir(root).ok()?.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        let p = entry.path();
        if ft.is_file() && fs::metadata(&p).is_ok_and(|m| m.len() > 0) {
            return Some(p);
        }
        if ft.is_dir() && subdirs.len() < 16 {
            subdirs.push(p);
        }
    }
    // Never pick a 0-byte file (which skips FICLONE / FSCTL_DUPLICATE_EXTENTS_TO_FILE and causes
    // false positives on ext4/NTFS): look 1 level deep for any non-empty regular file.
    for dir in subdirs {
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            if entry.file_type().is_ok_and(|t| t.is_file()) {
                let p = entry.path();
                if fs::metadata(&p).is_ok_and(|m| m.len() > 0) {
                    return Some(p);
                }
            }
        }
    }
    None
}

/// Clones `from` to `to` using CoW only (never falls back to byte copy).
/// With `split == true` on macOS APFS, splits at most the top directory layer when it is small
/// and contains subdirectories, avoiding both long APFS rename-lock stalls and per-file storms
/// (e.g. a flat `deps/` directory with 200k files and a couple `.dSYM` folders).
pub(super) fn clone_tree(from: &Path, to: &Path, split: bool) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        clone_macos(from, to, split, 0)
    }
    #[cfg(target_os = "linux")]
    {
        let _ = split;
        clone_linux_tree(from, to)
    }
    #[cfg(windows)]
    {
        let _ = split;
        clone_windows_tree(from, to)
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    {
        let _ = (from, to, split);
        Err(io::ErrorKind::Unsupported.into())
    }
}

/// Clones a single file or directory atomically on macOS APFS.
#[cfg(target_os = "macos")]
pub(in crate::worktrees) fn clone_file(from: &Path, to: &Path) -> io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    const CLONE_NOFOLLOW: u32 = 0x0001;
    let from = CString::new(from.as_os_str().as_bytes()).map_err(io::Error::other)?;
    let to = CString::new(to.as_os_str().as_bytes()).map_err(io::Error::other)?;
    // SAFETY: both paths are NUL-terminated and live for the whole call.
    match unsafe { libc::clonefile(from.as_ptr(), to.as_ptr(), CLONE_NOFOLLOW) } {
        0 => Ok(()),
        _ => Err(io::Error::last_os_error()),
    }
}

#[cfg(target_os = "macos")]
fn clone_macos(from: &Path, to: &Path, split: bool, depth: u8) -> io::Result<()> {
    // Cap split depth at 1 and entry count at 256: a large leaf directory that happens to hold a
    // couple subdirectories (like `target/debug/deps` with `.dSYM` bundles, or `node_modules/.pnpm`)
    // must clone in ONE atomic `clonefile` syscall instead of hundreds of thousands of per-file
    // calls and FSEvents.
    const MAX_SPLIT_ENTRIES: usize = 256;
    if !split || depth >= 1 || !from.symlink_metadata()?.is_dir() {
        return clone_file(from, to);
    }
    let mut entries = vec![];
    let mut has_subdir = false;
    for entry in fs::read_dir(from)? {
        if entries.len() >= MAX_SPLIT_ENTRIES {
            return clone_file(from, to);
        }
        let entry = entry?;
        let is_dir = entry.file_type()?.is_dir();
        has_subdir |= is_dir;
        entries.push((entry.path(), entry.file_name(), is_dir));
    }
    if !has_subdir {
        return clone_file(from, to);
    }
    fs::create_dir(to)?;
    for (src, name, is_dir) in entries {
        let dst = to.join(name);
        if is_dir {
            clone_macos(&src, &dst, split, depth + 1)?;
        } else {
            clone_file(&src, &dst)?;
        }
    }
    // Preserve directory mtime after populating it.
    if let Ok(mtime) = fs::symlink_metadata(from).and_then(|m| m.modified())
        && let Ok(d) = fs::File::open(to)
    {
        let _ = d.set_modified(mtime);
    }
    Ok(())
}

/// Native Linux reflink (`FICLONE` ioctl) — zero `cp` subprocess overhead, instant fail on ext4.
#[cfg(target_os = "linux")]
pub(in crate::worktrees) fn clone_file(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::unix::io::AsRawFd;
    const FICLONE: libc::c_ulong = 0x4004_9409;
    let src = fs::File::open(from)?;
    let meta = src.metadata()?;
    let dst = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(to)?;
    if meta.len() > 0 {
        // SAFETY: valid open file descriptors; FICLONE takes src fd by value.
        let rc = unsafe { libc::ioctl(dst.as_raw_fd(), FICLONE as _, src.as_raw_fd()) };
        if rc != 0 {
            let err = io::Error::last_os_error();
            drop(dst);
            let _ = fs::remove_file(to);
            return Err(err);
        }
    }
    let _ = dst.set_permissions(meta.permissions());
    if let Ok(mtime) = meta.modified() {
        let _ = dst.set_modified(mtime);
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn clone_linux_tree(from: &Path, to: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(from)?;
    let ft = meta.file_type();
    if ft.is_symlink() {
        return std::os::unix::fs::symlink(fs::read_link(from)?, to);
    }
    if ft.is_file() {
        return clone_file(from, to);
    }
    if !ft.is_dir() {
        return Err(io::Error::other("unsupported file type for reflink"));
    }
    fs::create_dir(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        clone_linux_tree(&entry.path(), &to.join(entry.file_name()))?;
    }
    let _ = fs::set_permissions(to, meta.permissions());
    if let Ok(mtime) = meta.modified()
        && let Ok(d) = fs::File::open(to)
    {
        let _ = d.set_modified(mtime);
    }
    Ok(())
}

/// Native Windows ReFS / Dev Drive block cloning via `FSCTL_DUPLICATE_EXTENTS_TO_FILE`.
#[cfg(windows)]
pub(in crate::worktrees) fn clone_file(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::System::IO::DeviceIoControl;

    const FSCTL_DUPLICATE_EXTENTS_TO_FILE: u32 = 0x0009_8344;
    // 64 KiB is a multiple of both 4 KiB and 64 KiB ReFS cluster sizes.
    const CLUSTER_ALIGN: u64 = 64 * 1024;
    // ReFS limits a single duplicate-extents call to <4 GiB; chunk at 1 GiB.
    const CHUNK: u64 = 1024 * 1024 * 1024;

    #[repr(C)]
    struct DuplicateExtentsData {
        file_handle: HANDLE,
        source_file_offset: i64,
        target_file_offset: i64,
        byte_count: i64,
    }

    let src = fs::File::open(from)?;
    let meta = src.metadata()?;
    let len = meta.len();
    let dst = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(to)?;
    let cloned = (|| -> io::Result<()> {
        if len > 0 {
            dst.set_len(len)?;
            let aligned_total = len.div_ceil(CLUSTER_ALIGN) * CLUSTER_ALIGN;
            let mut offset = 0u64;
            while offset < aligned_total {
                let count = (aligned_total - offset).min(CHUNK);
                let data = DuplicateExtentsData {
                    file_handle: src.as_raw_handle(),
                    source_file_offset: offset as i64,
                    target_file_offset: offset as i64,
                    byte_count: count as i64,
                };
                let mut returned = 0u32;
                let ok = unsafe {
                    DeviceIoControl(
                        dst.as_raw_handle(),
                        FSCTL_DUPLICATE_EXTENTS_TO_FILE,
                        (&raw const data).cast(),
                        std::mem::size_of::<DuplicateExtentsData>() as u32,
                        std::ptr::null_mut(),
                        0,
                        &mut returned,
                        std::ptr::null_mut(),
                    )
                };
                if ok == 0 {
                    return Err(io::Error::last_os_error());
                }
                offset += count;
            }
        }
        if let Ok(mtime) = meta.modified() {
            let _ = dst.set_modified(mtime);
        }
        Ok(())
    })();
    if cloned.is_err() {
        drop(dst);
        let _ = fs::remove_file(to);
    }
    cloned
}

#[cfg(windows)]
fn clone_windows_tree(from: &Path, to: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(from)?;
    let ft = meta.file_type();
    if ft.is_symlink() {
        return fs::write(to, fs::read_link(from)?.as_os_str().as_encoded_bytes());
    }
    if ft.is_file() {
        return clone_file(from, to);
    }
    if !ft.is_dir() {
        return Err(io::Error::other("unsupported file type for block clone"));
    }
    fs::create_dir(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        clone_windows_tree(&entry.path(), &to.join(entry.file_name()))?;
    }
    Ok(())
}

/// After `target` is cloned from `src`, its source mtimes into `dst`, on any commit: all but the
/// files that differ and the folders holding them, which turn newer than any build in it, so Cargo
/// rebuilds just what differs. `max_dst_mtime` as `sync_source_mtimes` takes it.
pub(super) fn sync_built(
    src: &Path,
    dst: &Path,
    max_dst_mtime: Option<std::time::SystemTime>,
) -> io::Result<()> {
    let head = super::git(src, &["rev-parse", "HEAD"])?;
    let changed = |d: &Path, since: &str| {
        let diff = ["diff", "--name-only", "--no-renames", "-z", since, "--"];
        super::git(d, &diff)
    };
    let others = |d: &Path| super::git(d, &["ls-files", "-z", "--others", "--directory"]);
    let (a, b, c, d) = (
        changed(src, "HEAD")?,
        changed(dst, head.trim())?,
        others(src)?,
        others(dst)?,
    );
    let skip: Vec<&Path> = (a.split('\0').chain(b.split('\0')))
        .chain(c.split('\0').chain(d.split('\0')))
        .map(|p| p.trim_end_matches('/'))
        .filter(|p| !p.is_empty())
        .map(Path::new)
        .collect();
    sync_except(src, dst, max_dst_mtime, &skip)?;
    let differ: std::collections::BTreeSet<&Path> = (skip.iter().flat_map(|p| p.ancestors()))
        .filter(|p| !p.as_os_str().is_empty())
        .collect();
    let now = std::time::SystemTime::now();
    for rel in differ {
        if let Some(meta) = local_meta(dst, rel) {
            set_time(&dst.join(rel), &meta, now, max_dst_mtime);
        }
    }
    Ok(())
}

/// Copies tracked source file and parent directory mtimes from `src` to `dst` so Cargo/build
/// tools reuse CoW-cloned `target/` artifacts instead of recompiling workspace crates. When
/// `max_dst_mtime` is set (background seeding beside a live agent), skips any file whose size
/// changed or whose mtime is newer than `max_dst_mtime` so live edits are never clobbered.
pub(super) fn sync_source_mtimes(
    src: &Path,
    dst: &Path,
    max_dst_mtime: Option<std::time::SystemTime>,
) -> io::Result<()> {
    sync_except(src, dst, max_dst_mtime, &[])
}

/// `sync_source_mtimes` but for the paths in `skip` and the folders holding them.
fn sync_except(
    src: &Path,
    dst: &Path,
    max_dst_mtime: Option<std::time::SystemTime>,
    skip: &[&Path],
) -> io::Result<()> {
    use std::collections::BTreeSet;
    let files = super::git(src, &["ls-files", "-z"])?;
    let files: BTreeSet<&Path> = files.split('\0').map(Path::new).collect();
    let dirs: BTreeSet<&Path> = (files.iter()).flat_map(|f| f.ancestors().skip(1)).collect();
    for rel in files
        .iter()
        .chain(&dirs)
        .filter(|r| !r.as_os_str().is_empty() && !skip.iter().any(|s| s.starts_with(r)))
    {
        let (from, to) = (src.join(rel), dst.join(rel));
        let Ok(src_meta) = fs::symlink_metadata(&from) else {
            continue;
        };
        if src_meta.is_symlink() {
            continue;
        }
        let Some(dst_meta) = local_meta(dst, rel) else {
            continue;
        };
        if src_meta.is_file() && dst_meta.len() != src_meta.len() {
            continue;
        }
        let Ok(time) = src_meta.modified() else {
            continue;
        };
        set_time(&to, &dst_meta, time, max_dst_mtime);
    }
    Ok(())
}

/// Metadata for `rel` inside `root`, only when neither `rel` nor any parent inside `root` is a
/// symlink (so timestamp updates never follow links outside the worktree).
fn local_meta(root: &Path, rel: &Path) -> Option<fs::Metadata> {
    let mut cur = root.to_path_buf();
    let mut meta = None;
    for part in rel.components() {
        let std::path::Component::Normal(name) = part else {
            return None;
        };
        cur.push(name);
        let m = fs::symlink_metadata(&cur).ok()?;
        if m.is_symlink() {
            return None;
        }
        meta = Some(m);
    }
    meta
}

/// Gives `at`, whose metadata is `meta`, the mtime `time`, but where it's newer than `max`.
fn set_time(
    at: &Path,
    meta: &fs::Metadata,
    time: std::time::SystemTime,
    max: Option<std::time::SystemTime>,
) {
    let skip = |t| t == time || max.is_some_and(|cut| t > cut);
    if meta.modified().is_ok_and(skip) {
        return;
    }
    #[cfg(unix)]
    let file = fs::File::open(at);
    #[cfg(windows)]
    let file = match meta.is_dir() {
        true => fs::File::open(at),
        false => fs::File::options().write(true).open(at),
    };
    let _ = file.and_then(|f| f.set_modified(time));
}
