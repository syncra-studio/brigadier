//! A test copy of Brigadier a preview runs: its socket path, where its window opens, its own
//! keychain, and its daemon, which it starts detached.

use super::{GRACE, read, stop};
use brigadier_core as core;
use brigadier_frames::{lock_held, procs, take_lock, wire};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};
use std::{fs, io};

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

/// Deletes a stopped one's data and then its record, and says what stayed. Data that couldn't go
/// keeps its record, so its task's end tries again: an agent's shell may not write to a repository.
pub(super) fn dropped(dir: &Path, data: &Path, record: &Path) -> String {
    match core::session::drop_copy(dir, data) {
        Ok(kept) => {
            let _ = fs::remove_file(record);
            match kept.is_empty() {
                true => String::new(),
                false => format!(
                    " Its data is deleted; these branches hold work that never landed, so they stay: {}.",
                    kept.join(", ")
                ),
            }
        }
        Err(e) => format!(" Its data stays at {}: {e}", data.display()),
    }
}

/// Cleans up a preview that ended as it started: drops its data folder only when this start made
/// it (`fresh`), leaving preexisting data (such as a failed `--restart`) untouched.
pub(super) fn failed_start(dir: &Path, data: &Path, record: &Path, fresh: bool) -> String {
    end_daemon(data);
    if fresh {
        return dropped(dir, data, record);
    }
    let _ = fs::remove_file(record);
    String::new()
}

/// Ends the session's previews as its task ends, each one not being started or stopped now, and
/// deletes their data; with `closed`, only the daemon of those whose app is gone, their record
/// and data kept for a restart.
pub(crate) fn end_all(dir: &Path, closed: bool) {
    let at = core::background::tmp(dir).join("previews");
    if closed {
        for path in fs::read_dir(&at).into_iter().flatten().flatten() {
            let path = path.path();
            if path.extension().is_some_and(|x| x == "json")
                && let Ok(Some(_held)) = take_lock(&path.with_extension("lock"))
                && let Some(p) = read(&path)
                && procs::same(p.pid, p.start_us).is_none()
                && super::group(&p).is_empty()
            {
                end_daemon(&p.log.with_extension("data"));
            }
        }
        return;
    }
    super::share::release_stale(dir);
    let records = (fs::read_dir(&at).into_iter().flatten().flatten())
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"));
    let all: BTreeSet<PathBuf> = (records.chain(core::session::copies(dir)))
        .map(|p| p.with_extension("json"))
        .collect();
    for path in all {
        let Ok(Some(_held)) = take_lock(&path.with_extension("lock")) else {
            continue;
        };
        if let Some(name) = path.file_stem().and_then(|s| s.to_str()) {
            super::share::clear_turn(&at, name);
        }
        if let Some(p) = read(&path)
            && let Err(e) = stop(&p)
        {
            eprintln!("brigadierd: a preview of {}: {e}", dir.display());
            continue;
        }
        let note = dropped(dir, &path.with_extension("data"), &path);
        if !note.is_empty() {
            eprintln!("brigadierd: a preview of {}:{note}", dir.display());
        }
        // Data that stays waits for the archive, not for each look at a finished worker.
        let _ = fs::remove_file(&path);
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
