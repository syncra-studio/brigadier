//! Model name normalization, organization matching, and family extraction for mapping live
//! adapter catalogs onto public benchmark leaderboards.

use super::super::*;
use super::{SourceBoard, SourceModel};

/// Non-identity tokens stripped when matching live catalog models to benchmark rows.
const LABELS: &[&str] = &[
    "preview",
    "exp",
    "experimental",
    "instruct",
    "chat",
    "latest",
    "free",
];
const MODES: &[&str] = &["thinking", "auto", "fast", "it"];
const FORMATS: &[&str] = &[
    "fp8", "fp16", "bf16", "int4", "int8", "nvfp4", "gguf", "mlx",
];

pub(super) fn norm_org(org: &str) -> String {
    org.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

pub(super) fn same_org(board_org: &str, maker: &str) -> bool {
    let m = norm_org(maker);
    if board_org.is_empty() || m.is_empty() {
        return false;
    }
    board_org == m
        || (m.len() >= 3 && board_org.starts_with(&m))
        || (board_org.len() >= 3 && m.starts_with(board_org))
}

/// Extracts a canonical effort label from parenthetical tags (e.g. `(Max)` -> `"max"`,
/// `(High, 32K, 20251101)` -> `"high"`, `(Instant)` / `(Non-Thinking)` -> `"none"`,
/// `(Thinking)` -> `"high"`); returns `""` when unlabelled.
pub(super) fn extract_effort(raw: &str) -> &'static str {
    let (mut fallback, mut rest) = ("", raw);
    while let Some(open) = rest.find(['(', '[']) {
        let after = &rest[open + 1..];
        let Some(close) = after.find([')', ']']) else {
            break;
        };
        for tok in after[..close].split(|c: char| c == ',' || c == '/' || c.is_whitespace()) {
            match tok.to_ascii_lowercase().as_str() {
                "none" => return "none",
                "minimal" => return "minimal",
                "low" => return "low",
                "medium" => return "medium",
                "high" => return "high",
                "xhigh" => return "xhigh",
                "max" => return "max",
                "non-thinking" | "non-reasoning" | "instant" => fallback = "none",
                "thinking" | "reasoning" if fallback.is_empty() => fallback = "high",
                _ => {}
            }
        }
        rest = &after[close + 1..];
    }
    fallback
}

pub(super) fn strip_parens(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut depth = 0usize;
    for ch in raw.chars() {
        match ch {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(ch),
            _ => {}
        }
    }
    out
}

fn is_quant(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 3
        && b[0] == b'q'
        && (b'2'..=b'8').contains(&b[1])
        && (b[2] == b'_'
            || b[2..]
                .iter()
                .all(|c| matches!(c, b'k' | b'm' | b's' | b'l' | b'0'..=b'9')))
}

fn is_date(s: &str) -> bool {
    s.len() == 8
        && s.bytes().all(|b| b.is_ascii_digit())
        && (s.starts_with("202") || s.starts_with("203"))
}

fn push_alnum_parts(seg: &str, out: &mut Vec<String>) {
    for raw in seg.split(|c: char| !c.is_ascii_alphanumeric()) {
        if raw.is_empty()
            || LABELS.contains(&raw)
            || MODES.contains(&raw)
            || FORMATS.contains(&raw)
            || is_date(raw)
            || is_quant(raw)
        {
            continue;
        }
        let split_at = raw.find(|c: char| c.is_ascii_digit());
        if let Some(i) = split_at
            && i >= 2
            && raw[..i].bytes().all(|b| b.is_ascii_alphabetic())
            && raw[i..].bytes().all(|b| b.is_ascii_digit())
        {
            out.push(raw[..i].to_string());
            out.push(raw[i..].to_string());
        } else {
            out.push(raw.to_string());
        }
    }
}

/// Normalizes a model ID or display name into space-separated identity tokens, stripping provider
/// paths, parenthetical effort/date notes, and local quantization tags while preserving version
/// and parameter-size identity.
pub(super) fn canonical_key(raw: &str) -> String {
    let mut s = raw.trim();
    if let Some((_, tail)) = s.rsplit_once('/') {
        s = tail;
    }
    if let Some((prefix, rest)) = s.split_once('.')
        && !prefix.is_empty()
        && prefix.bytes().all(|b| b.is_ascii_alphabetic())
        && rest.contains('-')
    {
        s = rest;
    }
    let clean = strip_parens(s).to_ascii_lowercase();
    let mut tokens = Vec::new();
    for segment in clean.split(':') {
        for piece in segment.split('-') {
            if !is_quant(piece) {
                push_alnum_parts(piece, &mut tokens);
            }
        }
    }
    tokens.join(" ")
}

pub(super) fn match_model<'a>(
    src: &'a SourceBoard,
    id: &str,
    name: &str,
    maker: Option<&str>,
) -> Option<&'a SourceModel> {
    let keys = [canonical_key(name), canonical_key(id)];
    for k in &keys {
        if !k.is_empty()
            && let Some(m) = src.models.get(k)
        {
            return Some(m);
        }
    }
    // Match vendor-omitted vs vendor-prefixed names in either direction when the maker matches.
    let mk = maker?;
    keys.iter().filter(|k| k.contains(' ')).find_map(|k| {
        let k_tail = k.split_once(' ').map(|(_, t)| t);
        src.models.iter().find_map(|(bk, m)| {
            if !same_org(&m.org, mk) {
                return None;
            }
            let b_tail = bk.split_once(' ').map(|(_, t)| t);
            (b_tail == Some(k.as_str()) || k_tail == Some(bk.as_str())).then_some(m)
        })
    })
}

pub(super) fn model_families(name: &str, id: &str) -> Vec<(String, Vec<u32>)> {
    let mut out = Vec::new();
    for raw in [strip_parens(name), strip_parens(id)] {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(fv) = adapters::family(trimmed)
            && !fv.0.is_empty()
        {
            out.push(fv);
        }
        // Also strip a leading vendor word (e.g. "Vendor Model 5.5" -> "Model 5.5").
        if let Some((head, rest)) = trimmed.split_once([' ', '-'])
            && head.bytes().all(|b| b.is_ascii_alphabetic())
            && let Some(fv) = adapters::family(rest.trim())
            && fv.0.len() >= 2
        {
            out.push(fv);
        }
    }
    out
}
