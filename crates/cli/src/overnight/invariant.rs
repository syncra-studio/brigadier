//! "The one thing that must not break" live invariant check (`brigadier overnight invariant`).
//! Runs both a broken-case negative probe (must exit non-zero, proving it isn't a rubber-stamp)
//! and the live positive check (must exit zero), while verifying zero test-file litter in the repo.

use super::tree;
use crate::workers;
use brigadier_core::overnight::{Invariant, change};
use brigadier_core::{self as core, agent::SESSION};
use brigadier_frames::log;
use std::io::{self, Read};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const TIMEOUT: Duration = Duration::from_secs(60);
const TAIL_BYTES: usize = 1200;

fn no(why: &str) -> io::Error {
    io::Error::other(why)
}

fn run_shell(cwd: &str, session_dir: &Path, command: &str) -> io::Result<(i32, String)> {
    let (shell, flag) = if cfg!(windows) {
        ("cmd", "/C")
    } else {
        ("/bin/sh", "-c")
    };
    let mut child = Command::new(shell)
        .args([flag, command])
        .current_dir(cwd)
        .env(SESSION, session_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;

    let mut out = child.stdout.take();
    let mut err = child.stderr.take();
    let t_out = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut r) = out {
            let _ = r.read_to_end(&mut buf);
        }
        buf
    });
    let t_err = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut r) = err {
            let _ = r.read_to_end(&mut buf);
        }
        buf
    });

    let start = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait()? {
            break s;
        }
        if start.elapsed() >= TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            return Err(no("Invariant check command timed out after 60 s."));
        }
        std::thread::sleep(Duration::from_millis(50));
    };

    let mut combined = t_out.join().unwrap_or_default();
    let stderr = t_err.join().unwrap_or_default();
    if !stderr.is_empty() {
        if !combined.is_empty() && !combined.ends_with(b"\n") {
            combined.push(b'\n');
        }
        combined.extend_from_slice(&stderr);
    }
    let text = String::from_utf8_lossy(&combined).trim().to_string();
    let tail = if text.len() > TAIL_BYTES {
        text[text.len() - TAIL_BYTES..].to_string()
    } else {
        text
    };
    Ok((status.code().unwrap_or(-1), tail))
}

fn git_status(cwd: &str) -> String {
    workers::git(cwd, &["status", "--porcelain", "--untracked-files=all"]).unwrap_or_default()
}

/// Runs the negative (broken-case) probe and positive live check, checks repo cleanliness,
/// and stamps the verified outcome into `overnight.json`.
pub(crate) fn run(
    data: &Path,
    me: &str,
    dir: &Path,
    statement: String,
    check_cmd: String,
    broken_cmd: String,
) -> io::Result<String> {
    let spec = core::load(data, me)?;
    let cwd = &spec.cwd;
    let status_before = git_status(cwd);
    let started = Instant::now();

    let (neg_exit, neg_tail) = run_shell(cwd, dir, &broken_cmd)?;
    let (pos_exit, pos_tail) = run_shell(cwd, dir, &check_cmd)?;

    let status_after = git_status(cwd);
    let repo_clean = status_before == status_after;
    let duration_ms = started.elapsed().as_millis() as u64;
    let wm = tree::watermark(cwd);
    let now = log::now_ms();

    let caught_broken = neg_exit != 0;
    let live_ok = pos_exit == 0;
    let passed = caught_broken && live_ok && repo_clean;

    let inv = Invariant {
        statement: statement.clone(),
        command: Some(check_cmd),
        broken_command: Some(broken_cmd),
        passed,
        positive_exit: Some(pos_exit),
        negative_exit: Some(neg_exit),
        positive_tail: pos_tail.clone(),
        negative_tail: neg_tail.clone(),
        repo_clean,
        at: now,
        duration_ms,
        head: wm.head.clone(),
        tree_hash: wm.tree_hash.clone(),
    };

    change(dir, |o| {
        if !o.night() {
            return Err(no("The night hasn't started: the user starts it."));
        }
        o.invariant = Some(inv);
        Ok(())
    })?;

    if !repo_clean {
        return Err(no(
            "Invariant check left new or modified files in the repository. Keep temporary probes in $BRIGADIER_SESSION/scratch or inline commands, clean up the repo, and re-run.",
        ));
    }
    if !caught_broken {
        return Err(no(&format!(
            "Broken-case probe exited 0 (must exit non-zero to prove the check catches failures, not a rubber-stamp). Output: {}",
            neg_tail.lines().next().unwrap_or("(empty)")
        )));
    }
    if !live_ok {
        return Err(no(&format!(
            "Live invariant check failed with exit {pos_exit}. Output: {}",
            pos_tail.lines().next().unwrap_or("(empty)")
        )));
    }
    let head = wm.head.as_deref().map(tree::short).unwrap_or("none");
    Ok(format!(
        "Must-not-break check verified ({duration_ms} ms, HEAD {head}): \"{statement}\" — broken case caught (exit {neg_exit}), live check passed (exit 0), repo clean."
    ))
}
