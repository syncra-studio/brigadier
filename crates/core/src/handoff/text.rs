//! The hand-off's text helpers: a section's start, end and lines within its most, and git's word.

use std::path::Path;
use std::process::Command;

/// Scripts written without inter-word spaces (CJK, Kana, Hangul, Thai, Lao, Khmer, Myanmar).
fn is_space_free(c: char) -> bool {
    matches!(
        c as u32,
        0x0E00..=0x0EFF // Thai & Lao
            | 0x1000..=0x109F // Myanmar
            | 0x1780..=0x17FF // Khmer
            | 0x3040..=0x30FF // Hiragana & Katakana
            | 0x3400..=0x4DBF // CJK Ext A
            | 0x4E00..=0x9FFF // CJK Unified Ideographs
            | 0xAC00..=0xD7AF // Hangul
            | 0xF900..=0xFAFF // CJK Compatibility
    )
}

/// Characters belonging to an unbroken word/identifier/number run when cutting space-free text.
fn is_run_char(c: char) -> bool {
    c.is_ascii_alphanumeric()
        || matches!(c, '_' | '-')
        || c.is_numeric()
        || (c.is_alphabetic() && !is_space_free(c))
}

/// Snaps a head cut at char boundary `at < s.len()` back to whitespace (within the last third of
/// the piece) or before a split alphanumeric run so a cut never leaves a half word or half value
/// and never collapses a space-free CJK/Thai message back to a distant early space.
pub(super) fn snap_head_at(s: &str, at: usize) -> &str {
    if at >= s.len() {
        return s;
    }
    if at == 0 {
        return "";
    }
    let prefix = &s[..at];
    let left = prefix.chars().next_back();
    let right = s[at..].chars().next();
    if left.is_some_and(char::is_whitespace) || right.is_some_and(char::is_whitespace) {
        return prefix.trim_end();
    }
    if left.is_some_and(is_space_free) && right.is_some_and(is_space_free) {
        return prefix;
    }
    if let Some(sp) = prefix.rfind(char::is_whitespace)
        && sp >= prefix.len() * 2 / 3
    {
        return prefix[..sp].trim_end();
    }
    if left.is_some_and(is_run_char) && right.is_some_and(is_run_char) {
        return prefix.trim_end_matches(is_run_char);
    }
    prefix
}

/// Snaps a tail cut at char boundary `0 < at < s.len()` forward to whitespace (within the first
/// third of the piece) or past a split alphanumeric run so a cut never begins with a half value
/// and never discards most of a space-free CJK/Thai message.
pub(super) fn snap_tail_at(s: &str, at: usize) -> &str {
    if at == 0 {
        return s;
    }
    if at >= s.len() {
        return "";
    }
    let suffix = &s[at..];
    let left = s[..at].chars().next_back();
    let right = suffix.chars().next();
    if left.is_some_and(char::is_whitespace) || right.is_some_and(char::is_whitespace) {
        return suffix.trim_start();
    }
    if left.is_some_and(is_space_free) && right.is_some_and(is_space_free) {
        return suffix;
    }
    if let Some(sp) = suffix.find(char::is_whitespace)
        && sp <= suffix.len() / 3
    {
        return suffix[sp..].trim_start();
    }
    if left.is_some_and(is_run_char) && right.is_some_and(is_run_char) {
        return suffix.trim_start_matches(is_run_char);
    }
    suffix
}

/// Prefix of at most `max_chars` characters snapped back to a clean word/run boundary.
pub(super) fn snap_head(s: &str, max_chars: usize) -> &str {
    match s.char_indices().nth(max_chars) {
        Some((at, _)) => snap_head_at(s, at),
        None => s,
    }
}

/// Suffix of at most `max_chars` characters snapped forward to a clean word/run boundary.
pub(super) fn snap_tail(s: &str, max_chars: usize) -> &str {
    let n = s.chars().count();
    if n <= max_chars {
        return s;
    }
    match s.char_indices().nth(n - max_chars) {
        Some((at, _)) => snap_tail_at(s, at),
        None => "",
    }
}

/// Prefix of at most `max_bytes` bytes snapped back to a clean word/run boundary.
pub(super) fn snap_head_bytes(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    snap_head_at(s, s.floor_char_boundary(max_bytes))
}

/// Suffix of at most `max_bytes` bytes snapped forward to a clean word/run boundary.
pub(super) fn snap_tail_bytes(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    snap_tail_at(s, s.ceil_char_boundary(s.len() - max_bytes))
}

/// The first `max` characters, snapped back to a clean word/run boundary, marked where cut.
pub(super) fn head(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", snap_head_at(s, at)),
        None => s.to_string(),
    }
}

/// The last `max` bytes, snapped forward to a clean word/run boundary.
pub(super) fn tail(s: &str, max: usize) -> &str {
    snap_tail_bytes(s, max)
}

/// The first `max` bytes snapped back to a whole line (or word/run boundary if one line exceeds `max`).
pub(super) fn head_lines(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let at = s.floor_char_boundary(max);
    let slice = &s[..at];
    if let Some(nl) = slice.rfind('\n') {
        return &s[..nl + 1];
    }
    snap_head_at(s, at)
}

/// The last `max` bytes snapped forward to a whole line (or word/run boundary if no newline fits).
pub(super) fn tail_lines(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let at = s.ceil_char_boundary(s.len().saturating_sub(max));
    if at == 0 || s.as_bytes()[at - 1] == b'\n' {
        return &s[at..];
    }
    let slice = &s[at..];
    if let Some(nl) = slice.find('\n')
        && nl + 1 < slice.len()
    {
        return &slice[nl + 1..];
    }
    snap_tail_at(s, at)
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
const GIT_SECS: u64 = 5;

/// Git in the session's folder as the hand-off asks it: no network (a partial clone's missing
/// object isn't fetched), no prompt, no hook, no file monitor, no signature check, no lock taken.
fn git_in(cwd: &str) -> Command {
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

/// A git command's output in the session's folder, surfacing launch/timeout/exit failures.
pub(super) fn git_result(cwd: &str, args: &[&str]) -> Result<String, String> {
    let out = brigadier_frames::system::run(git_in(cwd).args(args), GIT_SECS)
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim_end().to_string())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() {
            format!("git exited with {}", out.status)
        } else {
            err
        })
    }
}

/// A git command's output in the session's folder; empty outside a repository or past its time.
pub(super) fn git(cwd: &str, args: &[&str]) -> String {
    git_result(cwd, args).unwrap_or_default()
}
