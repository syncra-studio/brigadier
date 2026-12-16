//! agy's own notices inside its reply text, after Orca's `antigravity-executor-error.ts` and
//! `antigravity-quota-notice.ts`: a provider failure it still ends the turn on with `end_turn`, and
//! its retry of an empty model reply. Only whole standalone chunks count, never the model's prose.

use std::time::{SystemTime, UNIX_EPOCH};

const MAX: usize = 16_384;
const WARN: &str = "\u{26a0} ";
const STATUSES: &[&str] = &[
    "CANCELLED",
    "UNKNOWN",
    "INVALID_ARGUMENT",
    "DEADLINE_EXCEEDED",
    "NOT_FOUND",
    "ALREADY_EXISTS",
    "PERMISSION_DENIED",
    "RESOURCE_EXHAUSTED",
    "FAILED_PRECONDITION",
    "ABORTED",
    "OUT_OF_RANGE",
    "UNIMPLEMENTED",
    "INTERNAL",
    "UNAVAILABLE",
    "DATA_LOSS",
    "UNAUTHENTICATED",
];
/// Words agy says when this conversation can't go on: only a new one does.
const LOST: &[&str] = &[
    "Session not found",
    "Failed to rebuild agent",
    "plan model not specified",
    "unknown model key MODEL_PLACEHOLDER_",
    "Corrupted thought signature",
    // More images or video than one request may carry: every later request resends them.
    "inline media budget",
];

pub(super) enum Notice {
    Retry,
    Failure(String),
}

/// A reply chunk that is wholly one of agy's notices.
pub(super) fn read(chunk: &str) -> Option<Notice> {
    if chunk.len() > MAX || blank_line(chunk) {
        return None;
    }
    let line = chunk.trim();
    if line == "\u{26a0} Model produced invalid output." {
        return Some(Notice::Retry);
    }
    failure(line).then(|| Notice::Failure(line.into()))
}

fn blank_line(text: &str) -> bool {
    text.trim().split('\n').any(|l| l.trim().is_empty())
}

fn failure(line: &str) -> bool {
    if line.starts_with("API key not valid. Please pass a valid API key.")
        || line.starts_with("Agent execution error: failed to create Gemini client: ")
        || line.starts_with("Agent connection was lost and could not be re-established: ")
    {
        return true;
    }
    let Some(body) = line.strip_prefix(WARN) else {
        return false;
    };
    if verification(body) || lost(body) {
        return true;
    }
    let single = !body.contains('\n');
    single
        && ([
            "agent executor error:",
            "failed to construct executor",
            "request failed (code ",
            "request failed with status ",
            "request failed with empty body",
            "Individual quota reached",
            "You have exhausted your quota",
            "You have exhausted your capacity",
            "There was a network issue connecting to the server",
        ]
        .iter()
        .any(|lead| body.starts_with(lead))
            || STATUSES
                .iter()
                .any(|s| body.starts_with(&format!("{s} (code "))))
}

fn verification(text: &str) -> bool {
    text.contains("PERMISSION_DENIED") && text.contains("VALIDATION_REQUIRED")
}

/// agy's words for a conversation it dropped or can't rebuild.
pub(super) fn lost(text: &str) -> bool {
    LOST.iter().any(|w| text.contains(w))
}

pub(super) fn quota(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("individual quota reached")
        || lower.contains("exhausted your quota")
        || lower.contains("exhausted your capacity")
        || lower.contains("resource_exhausted")
}

/// A failed turn's end from a notice: its plain words, and how Brigadier reads it (`limited` with
/// when it resets, `unresumable`, or empty for the shared classifier).
pub(super) fn ending(notice: &str) -> serde_json::Value {
    let detail = words(notice);
    let mut end = serde_json::json!({"ok": false, "error": detail});
    if lost(notice) {
        end["kind"] = "unresumable".into();
    } else if quota(notice) {
        end["kind"] = "limited".into();
        end["resets"] = resets_at(notice).into();
    }
    end
}

/// Google's own sentence first where agy wraps it, else the notice without its warning sign.
fn words(notice: &str) -> String {
    if notice.contains("unknown model key MODEL_PLACEHOLDER_") {
        return "Antigravity lost its model configuration and reset this chat. Send your message again to continue.".into();
    }
    if verification(notice) {
        return "Google needs you to verify this account. Sign in to Antigravity again.".into();
    }
    if notice.contains("inline media budget") {
        let limit = notice
            .rsplit("exceeds limit ")
            .next()
            .and_then(|n| n.trim().parse::<u64>().ok());
        let mb = limit.map_or(String::new(), |b| format!(" ({} MB)", b >> 20));
        return format!(
            "This conversation holds more images or video than Antigravity can send in one request{mb}, so it can't go on."
        );
    }
    let bare = notice.strip_prefix(WARN).unwrap_or(notice).trim();
    let Some((_, rest)) = bare.split_once(", Message: ") else {
        return bare.into();
    };
    let message = rest.split(", Status: ").next().unwrap_or(rest).trim();
    match message.is_empty() {
        true => bare.into(),
        false if notice.contains("reason:API_KEY_") => {
            format!("Google rejected the API key: {message}")
        }
        false => format!("Google returned an error: {message}"),
    }
}

/// When a quota resets, as epoch ms: the wait its notice names ("Resets in 2h30m0s") from now.
pub(super) fn resets_at(text: &str) -> Option<u64> {
    let wait = reset_wait(text)?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis() as u64;
    Some(now + wait)
}

fn reset_wait(text: &str) -> Option<u64> {
    let lower = text.to_ascii_lowercase();
    let lead = [
        "resets in ",
        "reset in ",
        "resets after ",
        "reset after ",
        "retry in ",
    ]
    .iter()
    .filter_map(|l| lower.find(l).map(|at| at + l.len()))
    .min()?;
    let mut rest = lower[lead..].trim_start();
    let (mut total, mut parts) = (0f64, 0);
    while parts < 6 {
        let num_end = rest
            .find(|c: char| !(c.is_ascii_digit() || c == '.'))
            .unwrap_or(rest.len());
        let Ok(n) = rest[..num_end].parse::<f64>() else {
            break;
        };
        let after = rest[num_end..].trim_start();
        let unit_end = after
            .find(|c: char| !c.is_ascii_alphabetic())
            .unwrap_or(after.len());
        let ms = match &after[..unit_end] {
            "ms" | "millisecond" | "milliseconds" => 1.0,
            "d" | "day" | "days" => 86_400_000.0,
            "h" | "hr" | "hrs" | "hour" | "hours" => 3_600_000.0,
            "m" | "min" | "mins" | "minute" | "minutes" => 60_000.0,
            "s" | "sec" | "secs" | "second" | "seconds" => 1_000.0,
            _ => break,
        };
        total += n * ms;
        parts += 1;
        rest = after[unit_end..].trim_start_matches([',', ' ']);
        rest = rest.strip_prefix("and ").unwrap_or(rest);
    }
    (parts > 0 && total > 0.0).then_some(total as u64)
}
