//! Starting git safely across platforms: windowless everywhere, and on macOS never executing
//! Apple's `/usr/bin/git` stub when no Command Line Tools or Xcode are installed (which would
//! open Apple's blocking install popup).

use std::ffi::OsStr;
use std::path::Path;
use std::process::Command;

/// Plain message shown by git-only features when git cannot be started.
pub const NO_GIT: &str = "Git isn't installed.";

#[cfg(target_os = "macos")]
const MISSING: &str = "";

/// `windowless("git")`, failing with `NotFound` instead of opening Apple's popup on macOS when
/// only Apple's stub is there and no Command Line Tools are installed.
pub fn git() -> Command {
    git_in(std::env::var_os("PATH").as_deref())
}

/// Like `git()`, checking the `PATH` the caller will pass to the command.
pub fn git_in(path: Option<&OsStr>) -> Command {
    #[cfg(target_os = "macos")]
    return mac::git(
        path,
        Path::new("/usr/bin/git"),
        Path::new("/usr/bin/xcode-select"),
        &mac::CLT,
    );
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        super::windowless("git")
    }
}

/// Whether `command` was built to run git (including the macOS missing-git sentinel).
pub fn is_git(command: &Command) -> bool {
    let program = command.get_program();
    if program.is_empty() {
        return true;
    }
    Path::new(program)
        .file_name()
        .and_then(OsStr::to_str)
        .is_some_and(|n| n.eq_ignore_ascii_case("git") || n.eq_ignore_ascii_case("git.exe"))
}

/// Formats a spawn failure: plain `NO_GIT` when git wasn't found, else the OS error.
pub fn spawn_error(command: &Command, err: std::io::Error) -> String {
    match err.kind() == std::io::ErrorKind::NotFound && is_git(command) {
        true => NO_GIT.into(),
        false => err.to_string(),
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::OsStr;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};

    const DEFAULT_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";
    // An app opened from the Dock has a PATH without these.
    const HOMEBREW: [&str; 2] = ["/opt/homebrew/bin", "/usr/local/bin"];
    // Short cooldown avoids spawning `xcode-select -p` repeatedly on hot paths while never
    // permanently caching a negative result if the user installs Command Line Tools meanwhile.
    const RECHECK: Duration = Duration::from_secs(2);

    pub(super) struct Clt {
        ready: AtomicBool,
        miss: Mutex<Option<Instant>>,
        recheck: Duration,
    }

    impl Clt {
        pub(super) const fn new(recheck: Duration) -> Self {
            Self {
                ready: AtomicBool::new(false),
                miss: Mutex::new(None),
                recheck,
            }
        }
    }

    pub(super) static CLT: Clt = Clt::new(RECHECK);

    fn executable(path: &Path) -> bool {
        path.metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }

    /// Each git on `path`, then Homebrew's.
    fn gits(path: Option<&OsStr>) -> impl Iterator<Item = PathBuf> {
        let dirs = path.unwrap_or_else(|| OsStr::new(DEFAULT_PATH));
        let all = std::env::split_paths(dirs).chain(HOMEBREW.map(PathBuf::from));
        all.filter_map(|dir| {
            let dir = if dir.as_os_str().is_empty() {
                Path::new(".")
            } else {
                dir.as_path()
            };
            let candidate = dir.join("git");
            executable(&candidate).then_some(candidate)
        })
    }

    fn same_file(a: &Path, b: &Path) -> bool {
        a == b
            || matches!(
                (std::fs::canonicalize(a), std::fs::canonicalize(b)),
                (Ok(ca), Ok(cb)) if ca == cb
            )
    }

    fn tools_installed(xcode_select: &Path, state: &Clt) -> bool {
        if state.ready.load(Ordering::Acquire) {
            return true;
        }
        let mut miss = state.miss.lock().unwrap_or_else(|e| e.into_inner());
        if state.ready.load(Ordering::Relaxed) {
            return true;
        }
        if miss.is_some_and(|at| at.elapsed() < state.recheck) {
            return false;
        }
        let ok = Command::new(xcode_select)
            .arg("-p")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output()
            .is_ok_and(|o| {
                o.status.success()
                    && std::str::from_utf8(&o.stdout)
                        .ok()
                        .map(str::trim)
                        .is_some_and(|dir| executable(&Path::new(dir).join("usr/bin/git")))
            });
        if ok {
            state.ready.store(true, Ordering::Release);
            *miss = None;
            true
        } else {
            *miss = Some(Instant::now());
            false
        }
    }

    pub(super) fn git(
        path: Option<&OsStr>,
        stub: &Path,
        xcode_select: &Path,
        state: &Clt,
    ) -> Command {
        if state.ready.load(Ordering::Acquire) {
            return Command::new("git");
        }
        let found =
            gits(path).find(|g| !same_file(g, stub) || tools_installed(xcode_select, state));
        Command::new(found.unwrap_or_else(|| super::MISSING.into()))
    }
}
