//! What the agent is told of its user's terminals [D316, D317, D320]: each `!` command that ended,
//! as the user's own message (its line, how it ended, its newest output); with its next input or
//! its own `wait`, never waking it, each that still runs. Never the whole stream:
//! `brigadier terminal read` has the rest.

use super::agent::text_of;
use brigadier_core as core;
use serde_json::Value;
use std::fs;
use std::path::Path;

/// A report's newest output: lines, then bytes.
const LINES: usize = 40;
const BYTES: usize = 2 << 10;
/// A command's line as told, in characters.
const COMMAND: usize = 300;
/// The most running commands told at a time, the newest.
const MOST: usize = 5;

/// A command that ended, as its user's message to the agent: `note` is its end's.
pub fn report(data: &Path, cmd: &str, line: &str, note: &Value) -> String {
    let ms = || took(note["ms"].as_u64().unwrap_or(0));
    let how = match note["progress"].as_str() {
        Some("done") => format!("It exited {} after {}", note["exitCode"], ms()),
        Some("cancelled") => format!("It was stopped after {}", ms()),
        _ => format!(
            "It failed: {}",
            note["error"].as_str().unwrap_or("it didn't run to an end")
        ),
    };
    let text = text_of(data, cmd);
    let lines: Vec<&str> = text.lines().collect();
    let newest = lines[lines.len().saturating_sub(LINES)..].join("\n");
    let cut = newest.ceil_char_boundary(newest.len().saturating_sub(BYTES));
    let shown = &newest[cut..];
    let out = match (text.trim().is_empty(), shown.len() < text.trim_end().len()) {
        (true, _) => ", with no output.".to_string(),
        (_, false) => format!(", with this output:\n```\n{shown}\n```"),
        _ => format!(
            ", with {} of output, the newest:\n```\n{shown}\n```\nAll of it: `brigadier terminal read {cmd}`",
            count(lines.len(), "line")
        ),
    };
    let line: String = line.chars().take(COMMAND).collect();
    format!("I ran `{line}` in the session's folder with `!`. {how}{out}")
}

/// The words for those of `cmds` (oldest first) that still run.
pub fn running(data: &Path, sid: &str, cmds: &[String]) -> String {
    let mark = |cmd: &str| core::session_dir(data, sid).join("commands").join(cmd);
    let mut out = String::new();
    for cmd in cmds.iter().skip(cmds.len().saturating_sub(MOST)) {
        let Some(line) = (fs::read_to_string(mark(cmd)).ok())
            .and_then(|m| m.strip_prefix('!').map(String::from))
        else {
            continue;
        };
        let line: String = line.chars().take(COMMAND).collect();
        out += &format!("\n- `{line}`; its output so far: `brigadier terminal read {cmd}`");
    }
    match out.is_empty() {
        true => out,
        false => format!(
            "\n\nThe user runs these in the session's folder with `!`; you'll hear when each ends:{out}"
        ),
    }
}

/// `n` and its noun, plural when it isn't 1.
fn count(n: usize, noun: &str) -> String {
    format!("{n} {noun}{}", if n == 1 { "" } else { "s" })
}

fn took(ms: u64) -> String {
    match ms / 1000 {
        _ if ms < 1000 => format!("{ms} ms"),
        s if s < 60 => format!("{:.1}s", ms as f64 / 1000.0),
        s if s < 3600 => format!("{}m {}s", s / 60, s % 60),
        s => format!("{}h {}m", s / 3600, s / 60 % 60),
    }
}
