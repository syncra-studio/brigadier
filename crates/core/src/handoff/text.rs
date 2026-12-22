//! The hand-off's text helpers: a section's start, end and lines within its most, and git's word.

use std::path::Path;
use std::process::Command;

/// The first `max` characters, on a character boundary, marked where cut.
pub(super) fn head(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", &s[..at]),
        None => s.to_string(),
    }
}

/// `s` cut to `max` bytes on a character boundary, marked where cut.
pub(super) fn upto(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.into();
    }
    let mut at = max.saturating_sub('…'.len_utf8());
    while !s.is_char_boundary(at) {
        at -= 1;
    }
    format!("{}…", &s[..at])
}

/// The last `max` bytes, on a character boundary.
pub(super) fn tail(s: &str, max: usize) -> &str {
    let mut at = s.len().saturating_sub(max);
    while !s.is_char_boundary(at) {
        at += 1;
    }
    &s[at..]
}

/// The first `max` bytes snapped back to a whole line (or word boundary if one line exceeds `max`).
pub(super) fn head_lines(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut at = max;
    while !s.is_char_boundary(at) {
        at -= 1;
    }
    let slice = &s[..at];
    if let Some(nl) = slice.rfind('\n') {
        return &s[..nl + 1];
    }
    if let Some(sp) = slice.rfind(char::is_whitespace) {
        return &s[..sp];
    }
    slice
}

/// The last `max` bytes snapped forward to a whole line (or word boundary if no newline fits).
pub(super) fn tail_lines(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut at = s.len().saturating_sub(max);
    while !s.is_char_boundary(at) {
        at += 1;
    }
    if at == 0 || s.as_bytes()[at - 1] == b'\n' {
        return &s[at..];
    }
    let slice = &s[at..];
    if let Some(nl) = slice.find('\n')
        && nl + 1 < slice.len()
    {
        return &slice[nl + 1..];
    }
    if let Some(sp) = slice.find(char::is_whitespace) {
        return slice[sp..].trim_start();
    }
    slice
}

/// `ms` as the local clock, "21:13", with its weekday when that's another day than `end`'s.
pub(super) fn clock(ms: u64, end: u64) -> String {
    let (tm, then) = (
        crate::os::local_time((ms / 1000) as i64),
        crate::os::local_time((end / 1000) as i64),
    );
    let day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][tm.tm_wday as usize % 7];
    let other = (tm.tm_year, tm.tm_yday) != (then.tm_year, then.tm_yday);
    let day = if other {
        format!("{day} ")
    } else {
        String::new()
    };
    format!("{day}{:02}:{:02}", tm.tm_hour, tm.tm_min)
}

/// A span of `ms` in words: "2 h 24 min", "14 min", "under a minute".
pub(super) fn span(ms: u64) -> String {
    match ms / 60_000 {
        0 => "under a minute".into(),
        m if m < 60 => format!("{m} min"),
        m => format!("{} h {} min", m / 60, m % 60),
    }
}

/// Lines added while they fit `max`; a last line says how many didn't.
pub(super) fn fill(lines: impl IntoIterator<Item = String>, max: usize, more: &str) -> String {
    let (mut out, mut left) = (String::new(), 0);
    for line in lines {
        if left > 0 || out.len() + line.len() > max {
            left += 1;
        } else {
            out += &line;
        }
    }
    if left > 0 {
        out += &format!("({left} more: {more})\n");
    }
    out
}

/// The most one git call of the hand-off or its check may take: a renewal never waits on it.
pub(super) const GIT_SECS: u64 = 5;

/// Git in the session's folder as the hand-off asks it: no network (a partial clone's missing
/// object isn't fetched), no prompt, no hook, no file monitor, no signature check, no lock taken.
pub(super) fn git_in(cwd: &str) -> Command {
    let mut command = crate::worktrees::command(Path::new(cwd));
    command
        .args([
            "-c",
            "core.fsmonitor=false",
            "-c",
            "log.showSignature=false",
        ])
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_OPTIONAL_LOCKS", "0");
    command
}

/// A git command's output in the session's folder; empty outside a repository or past its time.
pub(super) fn git(cwd: &str, args: &[&str]) -> String {
    let out = crate::adapters::setup::run(git_in(cwd).args(args), GIT_SECS);
    out.ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim_end().to_string())
        .unwrap_or_default()
}
