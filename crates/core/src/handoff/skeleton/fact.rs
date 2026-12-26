//! Depth-1 archived fact extraction and rendering for Section 2 of skeleton hand-off packets.

use super::super::text::head;
use super::blocks::{clean, names};
use crate::archive::Entry;

/// An archived turn's final reply, earlier reasoning, worker report head, and long-message clip
/// ceiling, in characters.
pub(super) const REPLY: usize = 2_000;
const REASONING: usize = 800;
const REPORT: usize = 400;
pub(super) const LONG_FACT: usize = 5_000;

/// One or more worker reports delivered together: strips routine telemetry and footer boilerplate
/// from each report while preserving every worker's status, checks, merge line and own words.
pub(super) fn report(e: &Entry) -> FactOpen {
    let text = e.text.split(crate::fold::WAKE).next().unwrap_or(&e.text);
    let mut items: Vec<(Vec<&str>, Vec<&str>)> = vec![];
    let (mut in_words, mut prev_blank) = (false, true);
    for l in text.lines() {
        let t = l.trim();
        let footer = (t.starts_with("`brigadier read ") && t.ends_with(" for more."))
            || t.starts_with("Tick off on your to-do list");
        if footer {
            in_words = false;
            prev_blank = false;
            continue;
        }
        let header = l.starts_with("Worker ") || l.starts_with("The user messaged your worker ");
        if header && (!in_words || (prev_blank && l.contains(" ("))) {
            if items
                .last()
                .is_some_and(|(h, w)| !h.is_empty() || !w.is_empty())
            {
                items.push((vec![], vec![]));
            }
            in_words = false;
        }
        if items.is_empty() {
            items.push((vec![], vec![]));
        }
        let cur = items.last_mut().unwrap();
        if !in_words {
            if let Some(rest) = l.strip_prefix("Its words:") {
                in_words = true;
                let rest = rest.trim();
                if !rest.is_empty() {
                    cur.1.push(rest);
                }
            } else if !t.is_empty()
                && !l.starts_with(' ')
                && !t.starts_with("Checks: NONE")
                && !t.starts_with("Ran on ")
                && !t.starts_with("Measured by Brigadier:")
            {
                cur.0.push(t);
            }
        } else if !t.is_empty() {
            cur.1.push(t);
        }
        prev_blank = t.is_empty();
    }
    let items = items
        .into_iter()
        .map(|(h, w)| {
            (
                head(&h.join(" | "), REPORT),
                head(&clean(&w.join(" ")), REPLY),
            )
        })
        .filter(|(h, w)| !h.is_empty() || !w.is_empty())
        .collect();
    FactOpen::Worker {
        items,
        who: e.who.clone(),
        at: e.at.clone(),
    }
}

pub(super) enum FactOpen {
    Prompt(String),
    Worker {
        items: Vec<(String, String)>,
        who: String,
        at: String,
    },
}

/// One archived turn's structured fields so `fact_bank` can drop extras and shorten lines before
/// dropping any turn.
pub(super) struct Fact {
    turn: usize,
    open: Option<FactOpen>,
    reasoning: Option<String>,
    reply: Option<(String, String)>,
    files: String,
}

impl Fact {
    /// Renders this turn's fact line within `(q_max, a_max)` body caps; `usize::MAX` keeps stored
    /// text whole.
    pub(super) fn render(
        &self,
        id: &str,
        q_max: usize,
        a_max: usize,
        with_reasoning: bool,
        with_files: bool,
    ) -> String {
        let opened = self.open.as_ref().map(|o| match o {
            FactOpen::Prompt(q) => format!("Q: {}", head(q, q_max)),
            FactOpen::Worker { items, who, at } => {
                // Divide `q_max` across batched worker results so no worker pushes another out.
                let share = match items.len() {
                    0 | 1 => q_max,
                    n => (q_max / n).max(60),
                };
                let h_max = share.min(REPORT);
                let body = items
                    .iter()
                    .map(|(h, w)| match (h.is_empty(), w.is_empty()) {
                        (true, false) => format!("Its words: {}", head(w, share)),
                        (false, true) => head(h, h_max),
                        (false, false) => {
                            format!("{} | Its words: {}", head(h, h_max), head(w, share))
                        }
                        (true, true) => String::new(),
                    })
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(" || ");
                format!("Worker report: {body} [ref: {id}#{at}; `brigadier read {who}`]")
            }
        });
        let r = with_reasoning
            .then_some(self.reasoning.as_deref())
            .flatten()
            .map(|r| format!("Reasoning: {r}"));
        let a = self
            .reply
            .as_ref()
            .map(|(text, at)| format!("A: {} [ref: {id}#{at}]", head(text, a_max)));
        let files = (with_files && !self.files.is_empty()).then(|| self.files.clone());
        let parts: Vec<String> = [opened, r, a, files].into_iter().flatten().collect();
        format!("- [T{}] {}\n", self.turn, parts.join(" | "))
    }
}

/// One turn's facts as they come: what opened it, and the assistant's lines with how many of them
/// came before its last step.
#[derive(Default)]
pub(super) struct Facts<'a> {
    pub(super) opened: Option<FactOpen>,
    said: Vec<(String, String)>,
    cut: usize,
    steps: Vec<&'a Entry>,
}

impl<'a> Facts<'a> {
    pub(super) fn said(&mut self, e: &Entry) {
        let line = clean(&e.text);
        if !line.is_empty() && !self.said.iter().any(|(l, _)| *l == line) {
            self.said.push((line, e.at.clone()));
        }
    }

    pub(super) fn step(&mut self, e: &'a Entry) {
        self.cut = self.said.len();
        self.steps.push(e);
    }

    /// The turn's archived fact: what opened it, its pre-step reasoning, its final reply (falling
    /// back to the last line before a step when nothing came after), and touched files not named.
    pub(super) fn finish(self, cwd: &str, turn: usize) -> Option<Fact> {
        let (before, after) = self.said.split_at(self.cut.min(self.said.len()));
        let before: Vec<&(String, String)> = before
            .iter()
            .filter(|(l, _)| !crate::fold::no_words(l))
            .collect();
        let after: Vec<&(String, String)> = after
            .iter()
            .filter(|(l, _)| !crate::fold::no_words(l))
            .collect();
        let (thought, chosen) = match (after.is_empty(), before.split_last()) {
            (true, Some((last, rest))) => (rest, std::slice::from_ref(last)),
            _ => (&before[..], &after[..]),
        };
        let reply = chosen.last().map(|(_, at)| {
            let text: Vec<&str> = chosen.iter().map(|(l, _)| l.as_str()).collect();
            (head(&text.join(" | "), REPLY), at.clone())
        });
        let reasoning = (!thought.is_empty()).then(|| {
            let shown: Vec<String> = (thought.iter().rev().take(4).rev())
                .map(|(l, _)| head(l, 200))
                .collect();
            head(&shown.join(" / "), REASONING)
        });
        let mut seen = String::new();
        if let Some(open) = &self.opened {
            match open {
                FactOpen::Prompt(q) => seen += q,
                FactOpen::Worker { items, .. } => {
                    for (h, w) in items {
                        seen.push(' ');
                        seen += h;
                        seen.push(' ');
                        seen += w;
                    }
                }
            }
        }
        if let Some(r) = &reasoning {
            seen.push(' ');
            seen += r;
        }
        if let Some((a, _)) = &reply {
            seen.push(' ');
            seen += a;
        }
        let files = names(cwd, &self.steps, &seen);
        let any =
            self.opened.is_some() || reasoning.is_some() || reply.is_some() || !files.is_empty();
        any.then_some(Fact {
            turn,
            open: self.opened,
            reasoning,
            reply,
            files,
        })
    }
}
