//! A test copy of Brigadier a preview runs: its socket path, where its window opens, its own
//! keychain, and its daemon, which it starts detached.

use super::GRACE;
use brigadier_frames::{lock_held, procs, wire};
use std::io;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

/// Past sun_path's cap a test copy of Brigadier waits on its daemon forever: say so at once.
#[cfg(unix)]
pub(super) fn fits(data: &Path, name: &str) -> io::Result<()> {
    let sock = data.join("daemon.sock");
    let len = sock.as_os_str().len();
    if len <= 103 {
        return Ok(());
    }
    let roof = format!("/tmp/brigadier-{}", unsafe { libc::getuid() });
    let fix = if data.starts_with(&roof) {
        format!(
            "give it a name of at most {} characters",
            (name.len() + 103).saturating_sub(len)
        )
    } else {
        format!(
            "its short link in /tmp couldn't be made: make {roof} a folder of yours alone \
             (chmod 700), then start {name} again"
        )
    };
    Err(io::Error::other(format!(
        "{name}'s data folder is too long for a socket ({len} bytes, over 103): {}. To fix it, {fix}.",
        sock.display()
    )))
}

#[cfg(windows)]
pub(super) fn fits(_: &Path, _: &str) -> io::Result<()> {
    Ok(())
}

/// What its window and secrets use, set on its command.
pub(super) fn env(
    cmd: &mut Command,
    at: &Path,
    name: &str,
    front: bool,
    own_keychain: bool,
) -> io::Result<()> {
    // An agent's test copy of Brigadier never takes the front (app/main/main.ts), unless --front
    // or its shell's own BRIGADIER_BEHIND says otherwise.
    if front {
        cmd.env("BRIGADIER_BEHIND", "0");
    } else if std::env::var_os("BRIGADIER_BEHIND").is_none() {
        cmd.env("BRIGADIER_BEHIND", "1");
    }
    if own_keychain {
        let file = at.join(format!("{name}.keychain-db"));
        keychain(&file)?;
        cmd.env("BRIGADIER_KEYCHAIN", file);
    }
    Ok(())
}

/// A test copy's daemon on `data`: started detached, it outlives the app's group. TERM, then KILL
/// once the grace passes with its lock held, as `brigadier quit` stops one.
pub(super) fn end_daemon(data: &Path) {
    let Some(pid) = (wire::connect_socket(&data.join("daemon.sock")).ok())
        .filter(|s| wire::same_user(s).unwrap_or(false))
        .and_then(|s| wire::peer_pid(&s).ok())
        .filter(|&pid| pid > 0)
    else {
        return;
    };
    let (lock, start) = (
        data.join("daemon.lock"),
        procs::info(pid).map_or(0, |p| p.start_us),
    );
    let steps: &[bool] = if cfg!(windows) {
        &[true]
    } else {
        &[false, true]
    };
    for &kill in steps {
        match kill {
            true => procs::kill_checked(pid, start),
            false => procs::term_checked(pid, start),
        }
        let until = Instant::now() + GRACE;
        while lock_held(&lock) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(50));
        }
        if !lock_held(&lock) {
            break;
        }
    }
}

/// `--keychain`'s throwaway file. The Keychain opens only one made by `security`, and asks for the
/// password of a locked one: made once, unlocked at each start, never locking itself. Elsewhere
/// the first secret makes the file.
#[cfg(target_os = "macos")]
fn keychain(file: &Path) -> io::Result<()> {
    use std::process::Stdio;
    let security = |args: &[&str]| -> io::Result<()> {
        let out = (Command::new("/usr/bin/security").args(args).arg(file))
            .stdin(Stdio::null())
            .output()?;
        match out.status.success() {
            true => Ok(()),
            false => Err(io::Error::other(format!(
                "`security {}` for {}: {}",
                args[0],
                file.display(),
                String::from_utf8_lossy(&out.stderr).trim()
            ))),
        }
    };
    if !file.exists() {
        security(&["create-keychain", "-p", ""])?;
    }
    security(&["unlock-keychain", "-p", ""])?;
    security(&["set-keychain-settings"])
}

#[cfg(not(target_os = "macos"))]
fn keychain(_: &Path) -> io::Result<()> {
    Ok(())
}
