//! The file facts core reads that each system gives its own way: a file's identity, positional
//! reads and writes, a write stamp, and on Windows a directory junction and the registry's environment.

pub mod trash;
pub use trash::{is_daemon_mode, purge_trash, set_daemon_mode, trash_aside, trash_dir};

use std::fs::{File, Metadata};
use std::io;
use std::path::Path;

/// Normalizes a path string for cross-platform identity checks (strips Windows `\\?\`,
/// unifies separators, and folds ASCII case on case-insensitive macOS/Windows).
fn norm_key(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    let mut s = if cfg!(windows) {
        stripped.replace('/', "\\")
    } else {
        stripped.to_string()
    };
    while s.len() > 1 && (s.ends_with('/') || (cfg!(windows) && s.ends_with('\\'))) {
        // Keep Windows drive root `C:\`.
        if cfg!(windows) && s.len() == 3 && s.as_bytes()[1] == b':' {
            break;
        }
        s.pop();
    }
    if cfg!(any(target_os = "macos", windows)) {
        s.to_ascii_lowercase()
    } else {
        s
    }
}

/// Copies a folder's files and folders, its links left out.
pub fn copy_dir(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let to = dst.join(entry.file_name());
        if kind.is_dir() {
            copy_dir(&entry.path(), &to)?;
        } else if kind.is_file() {
            std::fs::copy(entry.path(), to)?;
        }
    }
    Ok(())
}

/// Whether `a` and `b` denote the same path (case-insensitive on macOS/Windows, strips `\\?\`).
pub fn same_path(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    norm_key(a) == norm_key(b)
}

/// Whether `path` sits at or under `prefix`, respecting macOS/Windows case-insensitivity and `\\?\`.
pub fn path_starts_with(path: &Path, prefix: &Path) -> bool {
    if path.starts_with(prefix) {
        return true;
    }
    let (p, pre) = (norm_key(path), norm_key(prefix));
    if p == pre {
        return true;
    }
    let sep = if cfg!(windows) { '\\' } else { '/' };
    if pre.ends_with(sep) {
        p.starts_with(&pre)
    } else {
        p.starts_with(&pre) && p.as_bytes().get(pre.len()) == Some(&(sep as u8))
    }
}

/// The file at `path` itself (a link, not what it points to), as its disk and the disk's number
/// for it: the same pair for one file under any name.
#[cfg(unix)]
pub fn file_id(path: &Path) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let m = std::fs::symlink_metadata(path).ok()?;
    Some((m.dev(), m.ino()))
}

#[cfg(windows)]
pub fn file_id(path: &Path) -> Option<(u64, u64)> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE,
        FILE_SHARE_READ, FILE_SHARE_WRITE,
    };
    let file = std::fs::OpenOptions::new()
        .access_mode(0)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .ok()?;
    open_id(&file)
}

/// `file_id` of a file already open.
#[cfg(unix)]
pub fn open_id(file: &File) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let m = file.metadata().ok()?;
    Some((m.dev(), m.ino()))
}

#[cfg(windows)]
pub fn open_id(file: &File) -> Option<(u64, u64)> {
    let i = info(file)?;
    let index = (u64::from(i.nFileIndexHigh) << 32) | u64::from(i.nFileIndexLow);
    Some((u64::from(i.dwVolumeSerialNumber), index))
}

/// Whether the file at `path` has more than one name (a hard link into an account home).
#[cfg(windows)]
pub fn linked(path: &Path) -> bool {
    File::open(path)
        .ok()
        .and_then(|f| info(&f))
        .is_some_and(|i| i.nNumberOfLinks > 1)
}

#[cfg(windows)]
fn info(
    file: &File,
) -> Option<windows_sys::Win32::Storage::FileSystem::BY_HANDLE_FILE_INFORMATION> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::GetFileInformationByHandle;
    let mut i = unsafe { std::mem::zeroed() };
    (unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut i) } != 0).then_some(i)
}

/// The space a file at `path` takes on disk: its blocks, or on Windows its length. On APFS a file's
/// own blocks, so a clone (a seeded build) counts what it alone holds, not what it shares.
pub fn disk_bytes(path: &Path, m: &Metadata) -> u64 {
    #[cfg(target_os = "macos")]
    if m.is_file()
        && let Some(own) = private_bytes(path)
    {
        return own;
    }
    let _ = path;
    #[cfg(unix)]
    return std::os::unix::fs::MetadataExt::blocks(m) * 512;
    #[cfg(windows)]
    return m.len();
}

/// The bytes deleting the file frees: none another clone shares. None off APFS.
/// shortcut: blocks only clones share (a worker's and its lead's) count in neither; sum extents if
/// the Storage total reads far too low.
#[cfg(target_os = "macos")]
fn private_bytes(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    #[repr(C, packed(4))]
    struct Reply {
        length: u32,
        private: libc::off_t,
    }
    let at = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut ask = libc::attrlist {
        bitmapcount: libc::ATTR_BIT_MAP_COUNT,
        reserved: 0,
        commonattr: 0,
        volattr: 0,
        dirattr: 0,
        fileattr: 0,
        forkattr: libc::ATTR_CMNEXT_PRIVATESIZE,
    };
    let mut reply = Reply {
        length: 0,
        private: 0,
    };
    let size = std::mem::size_of::<Reply>();
    let options = libc::FSOPT_ATTR_CMN_EXTENDED | libc::FSOPT_NOFOLLOW;
    // SAFETY: `at` is NUL-terminated; `ask` and `reply` live for the call, `reply` is `size` long.
    let done = unsafe {
        libc::getattrlist(
            at.as_ptr(),
            (&raw mut ask).cast(),
            (&raw mut reply).cast(),
            size,
            options,
        )
    };
    let (length, private) = (reply.length, reply.private);
    (done == 0 && length as usize == size).then_some(u64::try_from(private).ok()?)
}

/// How many names the file has, and who it is, so one with several is counted once. On Windows
/// a walk can't cheaply tell: one name each.
pub fn names(m: &Metadata) -> (u64, (u64, u64)) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        (m.nlink(), (m.dev(), m.ino()))
    }
    #[cfg(windows)]
    {
        let _ = m;
        (1, (0, 0))
    }
}

/// Bytes free to this user on the disk holding `path`.
#[cfg(unix)]
// f_bavail is 32 bits on macOS, 64 on Linux.
#[allow(clippy::unnecessary_cast)]
pub fn free_bytes(path: &Path) -> Option<u64> {
    let c = std::ffi::CString::new(path.as_os_str().as_encoded_bytes()).ok()?;
    let mut s = std::mem::MaybeUninit::<libc::statvfs>::zeroed();
    if unsafe { libc::statvfs(c.as_ptr(), s.as_mut_ptr()) } != 0 {
        return None;
    }
    let s = unsafe { s.assume_init() };
    Some(s.f_bavail as u64 * s.f_frsize as u64)
}

#[cfg(windows)]
pub fn free_bytes(path: &Path) -> Option<u64> {
    let mut free = 0;
    let path = brigadier_frames::win::wide(path);
    let ok = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(free)
}

/// `secs` since 1970 in local time.
pub fn local_time(secs: i64) -> libc::tm {
    let secs = secs as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    #[cfg(unix)]
    unsafe {
        libc::localtime_r(&secs, &mut tm)
    };
    #[cfg(windows)]
    unsafe {
        libc::localtime_s(&mut tm, &secs)
    };
    tm
}

/// When the file was last written, to the nanosecond, and its size: equal only while unchanged.
pub fn stamp(m: &Metadata) -> String {
    let at = (m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .unwrap_or_default();
    format!("{}.{:09}:{}", at.as_secs(), at.subsec_nanos(), m.len())
}

#[cfg(unix)]
pub fn read_exact_at(file: &File, buf: &mut [u8], at: u64) -> io::Result<()> {
    std::os::unix::fs::FileExt::read_exact_at(file, buf, at)
}

/// Windows' positional read also moves the file's cursor, which nothing here reads by.
#[cfg(windows)]
pub fn read_exact_at(file: &File, mut buf: &mut [u8], mut at: u64) -> io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !buf.is_empty() {
        match file.seek_read(buf, at) {
            Ok(0) => return Err(io::ErrorKind::UnexpectedEof.into()),
            Ok(n) => {
                buf = &mut buf[n..];
                at += n as u64;
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

#[cfg(unix)]
pub fn write_all_at(file: &File, buf: &[u8], at: u64) -> io::Result<()> {
    std::os::unix::fs::FileExt::write_all_at(file, buf, at)
}

#[cfg(windows)]
pub fn write_all_at(file: &File, mut buf: &[u8], mut at: u64) -> io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !buf.is_empty() {
        match file.seek_write(buf, at) {
            Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
            Ok(n) => {
                buf = &buf[n..];
                at += n as u64;
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

/// Removes the folder at `path` and all it holds reliably across macOS, Linux, and Windows:
/// parallelizes large trees, strips read-only bits, retries transient sharing/not-empty locks,
/// and resets restrictive Windows ACLs when needed.
pub fn remove_tree(path: &Path) -> io::Result<()> {
    trash::remove_tree_resilient(path)
}

/// Trades the two paths' places in one step: at no moment is either missing.
#[cfg(target_os = "macos")]
pub fn swap(a: &Path, b: &Path) -> io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    let c = |p: &Path| std::ffi::CString::new(p.as_os_str().as_bytes());
    let (a, b) = (c(a)?, c(b)?);
    match unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_SWAP) } {
        0 => Ok(()),
        _ => Err(io::Error::last_os_error()),
    }
}

/// Where `dir` keeps the folder `name`, whose files nobody searches for: on macOS `<name>.noindex`,
/// the only name Spotlight skips, or an older session's own `name` until `unindex` moves it.
pub fn unindexed(dir: &Path, name: &str) -> std::path::PathBuf {
    let old = dir.join(name);
    match cfg!(target_os = "macos") && (old.is_symlink() || !old.exists()) {
        true => dir.join(format!("{name}.noindex")),
        false => old,
    }
}

/// `unindexed`, an older session's folder moved there first, as its agent starts: in one step with
/// the link that takes its place, so what still runs in it, or names a file by its old path, finds it.
pub fn unindex(dir: &Path, name: &str) -> std::path::PathBuf {
    #[cfg(target_os = "macos")]
    {
        let (old, new) = (dir.join(name), dir.join(format!("{name}.noindex")));
        if old.is_dir() && !old.is_symlink() {
            let _ = std::os::unix::fs::symlink(format!("{name}.noindex"), &new);
            if new.is_symlink() && swap(&old, &new).is_err() {
                let _ = std::fs::remove_file(&new);
            }
        }
    }
    unindexed(dir, name)
}

/// Makes `link` a directory junction to `target`, which needs no privilege, as a symlink does
/// without Developer Mode. `target` is made absolute; `link` must not exist yet.
#[cfg(windows)]
pub fn junction(target: &Path, link: &Path) -> io::Result<()> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    };
    use windows_sys::Win32::System::IO::DeviceIoControl;
    const FSCTL_SET_REPARSE_POINT: u32 = 0x0009_00A4;
    const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;
    let target = std::path::absolute(target)?;
    let mut print: Vec<u16> = target.as_os_str().encode_wide().collect();
    // A canonical path's \\?\ goes: the kernel's name has its own prefix.
    if print.starts_with(&[92, 92, 63, 92]) {
        print.drain(..4);
    }
    let sub: Vec<u16> = OsStr::new(r"\??\")
        .encode_wide()
        .chain(print.iter().copied())
        .collect();
    // The mount point's names, each NUL-ended: the kernel's, then the one shown.
    let names: Vec<u16> = (sub.iter().chain([&0]).chain(&print).chain([&0]))
        .copied()
        .collect();
    let (sub_len, print_len) = (sub.len() * 2, print.len() * 2);
    let data_len = u16::try_from(8 + names.len() * 2).map_err(io::Error::other)?;
    let mut buf: Vec<u8> = vec![];
    buf.extend(IO_REPARSE_TAG_MOUNT_POINT.to_le_bytes());
    buf.extend(data_len.to_le_bytes());
    buf.extend([0, 0]);
    for n in [0, sub_len, sub_len + 2, print_len] {
        buf.extend((n as u16).to_le_bytes());
    }
    buf.extend(names.iter().flat_map(|c| c.to_le_bytes()));
    std::fs::create_dir(link)?;
    let set = std::fs::OpenOptions::new()
        .write(true)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(link)
        .and_then(|dir| {
            let mut got = 0;
            let ok = unsafe {
                DeviceIoControl(
                    dir.as_raw_handle(),
                    FSCTL_SET_REPARSE_POINT,
                    buf.as_ptr().cast(),
                    buf.len() as u32,
                    std::ptr::null_mut(),
                    0,
                    &mut got,
                    std::ptr::null_mut(),
                )
            };
            (ok != 0).then_some(()).ok_or_else(io::Error::last_os_error)
        });
    if set.is_err() {
        let _ = std::fs::remove_dir(link);
    }
    set
}

/// A variable as new processes get it: (the machine's, the user's), from the registry, expanded.
/// An install changes these, which a running process's own environment never sees.
#[cfg(windows)]
pub fn registry_env(name: &str) -> (Option<String>, Option<String>) {
    use brigadier_frames::win::wide;
    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
        RegGetValueW,
    };
    let get = |root: HKEY, key: &str| {
        let (key, value) = (wide(key), wide(name));
        let mut buf = vec![0u16; 512];
        // Twice at most: the first call names the size when the buffer is too small.
        for _ in 0..2 {
            let mut len = (buf.len() * 2) as u32;
            let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ;
            let ptr = buf.as_mut_ptr().cast();
            let null = std::ptr::null_mut();
            let got = unsafe {
                RegGetValueW(
                    root,
                    key.as_ptr(),
                    value.as_ptr(),
                    flags,
                    null,
                    ptr,
                    &mut len,
                )
            };
            if got == 0 {
                // Up to the first NUL: an expanded value's size is the raw one's, which can be longer.
                let text = buf[..len as usize / 2]
                    .split(|&c| c == 0)
                    .next()
                    .unwrap_or(&[]);
                return Some(String::from_utf16_lossy(text)).filter(|t| !t.is_empty());
            }
            buf.resize(len as usize / 2 + 1, 0);
        }
        None
    };
    (
        get(HKEY_LOCAL_MACHINE, MACHINE_ENV),
        get(HKEY_CURRENT_USER, "Environment"),
    )
}

#[cfg(windows)]
const MACHINE_ENV: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment";

/// The names of every variable `registry_env` reads, but PATH, whose two halves are joined.
#[cfg(windows)]
pub fn registry_names() -> Vec<String> {
    use brigadier_frames::win::wide;
    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, RegCloseKey, RegEnumValueW,
        RegOpenKeyExW,
    };
    let null = std::ptr::null_mut();
    let mut names = vec![];
    for (root, path) in [
        (HKEY_LOCAL_MACHINE, MACHINE_ENV),
        (HKEY_CURRENT_USER, "Environment"),
    ] {
        let mut key: HKEY = null;
        if unsafe { RegOpenKeyExW(root, wide(path).as_ptr(), 0, KEY_READ, &mut key) } != 0 {
            continue;
        }
        // A value's name is 16,383 characters at most.
        let mut buf = vec![0u16; 16_384];
        for i in 0.. {
            let mut len = buf.len() as u32;
            let (name, none) = (buf.as_mut_ptr(), std::ptr::null_mut());
            let got =
                unsafe { RegEnumValueW(key, i, name, &mut len, none, none, null.cast(), none) };
            if got != 0 {
                break;
            }
            names.push(String::from_utf16_lossy(&buf[..len as usize]));
        }
        unsafe { RegCloseKey(key) };
    }
    names.retain(|n| !n.is_empty() && !n.eq_ignore_ascii_case("PATH"));
    names
}
