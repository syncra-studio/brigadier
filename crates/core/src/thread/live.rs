//! What the CLI sends while it works, drawn as it comes: its thinking, and a running command's
//! output [D6; options.md decision 1a].
use super::Thread;
use serde_json::json;

/// The most of a running command's output each send carries (proposed): a long log stays cheap to send.
const LIVE_OUTPUT: usize = 4_000;
/// Cap on a plain-prose heading sent to the UI; CSS/RN still ellipsises to the column width.
const MAX_HEADING: usize = 160;

impl Thread {
    /// A whole thought: a step of its run, as a work log, one of the group's lines [D752]. One
    /// written as it came gets its whole text in its own row, same id.
    pub(super) fn thought_done(&mut self, text: String) {
        match self.thinking.take().filter(|&at| at < self.items.len()) {
            Some(at) => self.thought(at, text, false),
            None => drop(self.step(json!({
                "kind": "reasoning",
                "heading": heading(&text, true),
                "text": text,
                "streaming": false
            }))),
        }
    }

    /// A piece of the thought being written: its row grows.
    pub(super) fn thought_delta(&mut self, piece: &str) {
        // A piece with no words (Claude's thinking with its text left out) opens no thought: its whole one never comes,
        // so the row would say Thinking till the turn's end, under a question too [D170].
        if piece.is_empty() {
            return;
        }
        let at = match self.thinking.filter(|&at| at < self.items.len()) {
            Some(at) => at,
            None => self
                .step(json!({"kind": "reasoning", "heading": null, "text": "", "streaming": true})),
        };
        self.thinking = Some(at);
        if let Some(serde_json::Value::String(text)) = self.items[at].get_mut("text") {
            text.push_str(piece);
        } else {
            self.items[at]["text"] = piece.into();
        }
        let next = self.items[at]["text"]
            .as_str()
            .and_then(|t| heading(t, false));
        self.items[at]["heading"] = next.into();
        self.items[at]["streaming"] = true.into();
        self.changed_items.insert(at);
    }

    fn thought(&mut self, at: usize, text: String, streaming: bool) {
        self.items[at]["heading"] = heading(&text, !streaming).into();
        self.items[at]["text"] = text.into();
        self.items[at]["streaming"] = streaming.into();
        self.changed_items.insert(at);
    }

    /// A running command's output as its CLI sends it: the tail of it, till its end gives it all.
    pub(super) fn output_delta(&mut self, turn: &str, id: &str, piece: &str) {
        let Some(at) = self
            .row_of(turn, id)
            .filter(|&at| self.items[at]["progress"] == "running")
        else {
            return;
        };
        if let Some(serde_json::Value::String(out)) = self.items[at].get_mut("output") {
            out.push_str(piece);
            if out.len() > LIVE_OUTPUT {
                let cut = out.len() - LIVE_OUTPUT;
                let cut = (cut..=out.len())
                    .find(|&i| out.is_char_boundary(i))
                    .unwrap_or(0);
                out.drain(..cut);
            }
        } else {
            let cut = piece.len().saturating_sub(LIVE_OUTPUT);
            let cut = (cut..=piece.len())
                .find(|&i| piece.is_char_boundary(i))
                .unwrap_or(0);
            self.items[at]["output"] = piece[cut..].into();
        }
        self.changed_items.insert(at);
    }
}

/// The newest standalone bold heading (`**Reading the fold**`), else the newest plain-prose
/// paragraph's first sentence so models without bold headings still show what they are doing.
/// While `complete` is false (streaming), a plain-prose paragraph is only used once a sentence
/// or line ends, keeping the live shimmer steady instead of flickering per token.
pub(super) fn heading(text: &str, complete: bool) -> Option<String> {
    let lines: Vec<&str> = text.split('\n').collect();
    let mut prose = Vec::with_capacity(lines.len());
    let mut in_fence = false;
    for (idx, raw) in lines.iter().enumerate() {
        let trimmed = raw.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if !in_fence {
            prose.push((idx, trimmed));
        }
    }
    if let Some(bold) = prose
        .iter()
        .rev()
        .map(|&(_, l)| l)
        .find(|l| {
            l.len() > 4
                && l.starts_with("**")
                && l.ends_with("**")
                && !l[2..l.len() - 2].contains("**")
        })
        .map(|l| l[2..l.len() - 2].trim().to_string())
        .filter(|s| !s.is_empty())
    {
        return Some(bold);
    }
    let mut fallback = None;
    for &(idx, trimmed) in prose.iter().rev() {
        if trimmed.is_empty()
            || trimmed
                .chars()
                .all(|c| matches!(c, '-' | '*' | '_' | '=' | '`'))
        {
            continue;
        }
        let line_complete = complete || idx + 1 < lines.len();
        if let Some(s) = first_sentence(trimmed, line_complete) {
            if s.chars().count() >= 8 || s.chars().any(is_cjk) {
                return Some(cap_heading(&s, MAX_HEADING));
            }
            if fallback.is_none() {
                fallback = Some(s);
            }
        }
    }
    fallback.map(|s| cap_heading(&s, MAX_HEADING))
}

fn is_cjk(c: char) -> bool {
    matches!(
        c as u32,
        0x3040..=0x30FF | 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xAC00..=0xD7AF
    )
}

fn first_sentence(para: &str, complete: bool) -> Option<String> {
    let mut iter = para.char_indices().peekable();
    let mut prev = None;
    while let Some((i, ch)) = iter.next() {
        let cjk_end = matches!(ch, '。' | '！' | '？');
        if cjk_end || matches!(ch, '.' | '!' | '?') {
            let next = iter.peek().map(|&(_, c)| c);
            let boundary = if cjk_end {
                true
            } else {
                match next {
                    Some(c) => c.is_whitespace(),
                    None => complete,
                }
            };
            if boundary && !(ch == '.' && (prev == Some('.') || ends_with_abbrev(&para[..i]))) {
                let end = if ch == '.' || ch == '。' {
                    i
                } else {
                    i + ch.len_utf8()
                };
                let cand = clean_heading(&para[..end]);
                if (cand.chars().count() >= 8 || (cjk_end && cand.chars().count() >= 2))
                    && cand.chars().any(char::is_alphanumeric)
                {
                    return Some(cand);
                }
            }
        }
        prev = Some(ch);
    }
    if complete {
        let cand = clean_heading(para.trim_end_matches(['.', '。']));
        if cand.chars().any(char::is_alphanumeric) {
            return Some(cand);
        }
    }
    None
}

fn ends_with_abbrev(before: &str) -> bool {
    let lower = before.to_ascii_lowercase();
    ["e.g", "i.e", "etc", "vs", "cf"].iter().any(|abbr| {
        lower
            .strip_suffix(abbr)
            .is_some_and(|rest| rest.chars().last().is_none_or(|c| !c.is_alphanumeric()))
    })
}

fn clean_heading(raw: &str) -> String {
    let mut s = raw.trim();
    loop {
        let next = s.trim_start_matches(['#', '>']).trim_start();
        let next = next
            .strip_prefix("- ")
            .or_else(|| next.strip_prefix("* "))
            .or_else(|| next.strip_prefix("+ "))
            .unwrap_or(next);
        let digits = next.bytes().take_while(|b| b.is_ascii_digit()).count();
        let next = if digits > 0
            && (next[digits..].starts_with(". ") || next[digits..].starts_with(") "))
        {
            next[digits + 2..].trim_start()
        } else {
            next
        };
        if next.len() == s.len() {
            break;
        }
        s = next;
    }
    let mut out = String::with_capacity(s.len());
    let mut space = false;
    for ch in s.chars() {
        if matches!(ch, '*' | '`') {
            continue;
        }
        if ch.is_whitespace() {
            space = !out.is_empty();
        } else {
            if space {
                out.push(' ');
                space = false;
            }
            out.push(ch);
        }
    }
    out
}

fn cap_heading(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let end = s.char_indices().nth(max).map_or(s.len(), |(i, _)| i);
    let prefix = &s[..end];
    let cut = prefix
        .rfind(' ')
        .filter(|&i| prefix[..i].chars().count() >= 40)
        .map_or(prefix, |i| &prefix[..i]);
    format!("{}…", cut.trim_end_matches([' ', ',', ';', ':']))
}
