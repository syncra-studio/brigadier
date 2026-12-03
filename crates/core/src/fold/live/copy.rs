//! A Brigadier test copy among a session's processes: the data folder each one is on.

use super::brigadier;
use brigadier_frames::procs;
use std::path::{Path, PathBuf};

/// The data folder of a Brigadier daemon or host `shared` left in: a test copy's. A host's first
/// argument is its session's folder in it, a daemon's BRIGADIER_DATA names it. A watchdog, or a
/// daemon with neither, isn't folded: what it inherited doesn't tell whose it is.
pub(super) fn copy_of(p: &procs::Proc) -> Option<PathBuf> {
    if brigadier(p.pid)? != "brigadier-host" {
        return data_env(p.pid);
    }
    let argv = procs::args(p.pid)?.0;
    let session = real(p.pid, session_arg(&argv)?);
    Some(session.parent()?.parent()?.to_path_buf())
}

/// A host's session folder as its arguments name it; none for its watchdog, whose `--watchdog`
/// read from where it works would name a folder of its own and split its host's copy in two.
fn session_arg(argv: &[String]) -> Option<&Path> {
    argv.get(1).filter(|a| *a != "--watchdog").map(Path::new)
}

/// The data folder a process's BRIGADIER_DATA names.
pub(super) fn data_env(pid: i32) -> Option<PathBuf> {
    let env = procs::args(pid)?.1;
    let data = env.iter().find_map(|v| v.strip_prefix("BRIGADIER_DATA="))?;
    Some(real(pid, Path::new(data)))
}

/// A folder as a process names it, as the one it is: a relative one from where the process works,
/// a link followed, so every spelling of a copy's data folder is that copy.
fn real(pid: i32, named: &Path) -> PathBuf {
    let from = (!named.is_absolute()).then(|| procs::cwd(pid)).flatten();
    canon(&from.map_or_else(|| named.to_path_buf(), |cwd| cwd.join(named)))
}

/// A path with its links followed as far as it still exists: a copy's folder deleted under its
/// last processes keeps its one name.
fn canon(path: &Path) -> PathBuf {
    let (mut at, mut gone) = (path, vec![]);
    loop {
        if let Ok(real) = at.canonicalize() {
            return gone.iter().rev().fold(real, |real, name| real.join(name));
        }
        match (at.parent(), at.file_name()) {
            (Some(up), Some(name)) => (at, _) = (up, gone.push(name)),
            _ => return path.into(),
        }
    }
}

/// Whether a process is that test copy's: its daemon or host, or what carries its data folder.
pub fn in_copy(p: &procs::Proc, copy: &Path) -> bool {
    let copy = Some(canon(copy));
    copy_of(p) == copy || data_env(p.pid) == copy
}

#[cfg(all(test, unix))]
mod tests {
    #[test]
    fn a_watchdog_names_no_session_but_its_host_does() {
        let argv = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let host = argv(&["brigadier-host", "/d/sessions/b1"]);
        let dog = argv(&["brigadier-host", "--watchdog"]);
        assert_eq!(
            super::session_arg(&host),
            Some(std::path::Path::new("/d/sessions/b1"))
        );
        assert_eq!(
            super::session_arg(&argv(&["brigadier-host", "d/sessions/b1"])),
            Some(std::path::Path::new("d/sessions/b1"))
        );
        assert_eq!(super::session_arg(&dog), None);
        assert_eq!(super::session_arg(&argv(&["brigadier-host"])), None);
    }

    #[test]
    fn a_linked_and_a_deleted_folder_keep_one_name() {
        let dir = std::env::temp_dir().join(format!("live-canon-{}", std::process::id()));
        let real = dir.join("real");
        std::fs::create_dir_all(&real).unwrap();
        std::os::unix::fs::symlink(&real, dir.join("link")).unwrap();
        let whole = real.canonicalize().unwrap();
        assert_eq!(super::canon(&dir.join("link")), whole);
        assert_eq!(super::canon(&dir.join("link/gone/x")), whole.join("gone/x"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
