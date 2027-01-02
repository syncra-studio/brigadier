//! Factual step capture and rendering for `brigadier now`: records every tool call's command,
//! description, outcome, exit code, and trailing output lines with zero verdicts or shell parsing.

use super::super::text::{clock, head, snap_head, snap_tail};
use serde_json::{Value, json};
use std::collections::HashMap;

/// Maximum total steps shown on one `brigadier now` page before folding older ones into a range.
const MAX_STEPS: usize = 60;
/// Newest steps rendered with middle-cut commands and trailing output lines.
const FULL_STEPS: usize = 4;
/// Character cap for a full step's middle-cut command.
const FULL_CMD_CHARS: usize = 420;
/// Character cap for an earlier non-ok step's compact single-line summary.
const SHORT_CMD_CHARS: usize = 200;
/// Character cap for a packed older finished-ok step label (description or command start).
const PACK_LABEL_CHARS: usize = 75;
/// Target line length when packing consecutive earlier finished-ok steps several to one line.
const PACK_LINE_CHARS: usize = 240;
/// Trailing non-empty output lines kept per finished step.
const TAIL_LINES: usize = 4;
/// Character cap per output line so one minified blob cannot blow the page.
const OUT_LINE_CHARS: usize = 200;

#[derive(Clone)]
pub(in crate::handoff) enum StepState {
    Running,
    Backgrounded,
    Done {
        ok: bool,
        exit: Option<i64>,
        cut_by: String,
    },
}

#[derive(Clone)]
pub(in crate::handoff) struct Step {
    pub entry_idx: usize,
    pub at: String,
    pub done_at: Option<String>,
    pub ts: u64,
    pub tool: String,
    pub subagent: bool,
    pub description: String,
    pub command: String,
    pub state: StepState,
    pub output_lines: Vec<String>,
    pub total_output_lines: usize,
    pub output_truncated: bool,
}

impl Step {
    /// What a subagent was asked, on one short line.
    pub(in crate::handoff) fn task(&self) -> String {
        let said = match self.description.as_str() {
            "" => &self.command,
            said => said,
        };
        head(said.lines().next().unwrap_or(""), 80)
    }
}

fn clean_one_line(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Cuts `s` in its middle on clean word/run boundaries with a plain sign (no duplicate read
/// pointer, since the step's ref already stands at the start of the line).
fn middle_cut_plain(s: &str, max: usize) -> String {
    let s = s.trim();
    let n = s.chars().count();
    if n <= max {
        return s.to_string();
    }
    let a = (max * 3 / 5).max(32);
    let b = max.saturating_sub(a).max(24);
    let start = snap_head(s, a);
    let end = snap_tail(s, b);
    let cut = n.saturating_sub(start.chars().count() + end.chars().count());
    let cand = format!("{start} ...[+{cut}c]... {end}");
    if cand.len() + 8 >= s.len() {
        s.to_string()
    } else {
        cand
    }
}

/// Cuts `s` in its middle on clean word/run boundaries with an inline read pointer so both start
/// and end of long commands (such as a trailing `git push` or check) stay visible.
pub(super) fn middle_cut(s: &str, max: usize, id: &str, at: &str) -> String {
    let s = s.trim();
    let n = s.chars().count();
    if n <= max {
        return s.to_string();
    }
    let a = (max * 3 / 5).max(32);
    let b = max.saturating_sub(a).max(24);
    let start = snap_head(s, a);
    let end = snap_tail(s, b);
    let cut = n.saturating_sub(start.chars().count() + end.chars().count());
    let cand = format!("{start} ...[+{cut} chars; `brigadier read {id}#{at} --raw`]... {end}");
    if cand.len() + 16 >= s.len() {
        s.to_string()
    } else {
        cand
    }
}

/// Records a `tool` item factually without classifying or interpreting its command.
pub(in crate::handoff) fn record_step(
    steps: &mut Vec<Step>,
    by_id: &mut HashMap<String, usize>,
    entry_idx: usize,
    item: &Value,
    at: &str,
) {
    let s = |k: &str| item[k].as_str().unwrap_or("");
    let id = s("id");
    let tool = match s("name") {
        "" => s("step"),
        n => n,
    }
    .to_string();
    let description = clean_one_line(s("description"));
    let cmd = match s("command") {
        "" => s("input"),
        c => c,
    };
    let command = if !cmd.trim().is_empty() {
        cmd.trim().to_string()
    } else {
        let files: Vec<&str> = item["changes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|c| c["path"].as_str())
            .collect();
        files.join(", ")
    };
    if !id.is_empty()
        && let Some(&existing) = by_id.get(id)
    {
        let st = &mut steps[existing];
        if !tool.is_empty() {
            st.tool = tool;
        }
        if !description.is_empty() {
            st.description = description;
        }
        if !command.is_empty() {
            st.command = command;
        }
        return;
    }
    let idx = steps.len();
    steps.push(Step {
        entry_idx,
        at: at.to_string(),
        done_at: None,
        ts: item["ts"].as_u64().unwrap_or(0),
        tool,
        subagent: s("step") == "agent",
        description,
        command,
        state: StepState::Running,
        output_lines: Vec::new(),
        total_output_lines: 0,
        output_truncated: false,
    });
    if !id.is_empty() {
        by_id.insert(id.to_string(), idx);
    }
}

/// Records a `tool_done` item factually: backgrounded (`ok != false && cut == true`), or finished
/// with its recorded `ok`, `exit`, `cutting` actor, and trailing non-empty output lines.
pub(in crate::handoff) fn record_done(
    steps: &mut [Step],
    by_id: &HashMap<String, usize>,
    item: &Value,
    at: &str,
    cutting: &str,
) {
    let id = item["id"].as_str().unwrap_or("");
    let Some(&idx) = by_id.get(id) else {
        return;
    };
    let st = &mut steps[idx];
    st.done_at = Some(at.to_string());
    let ok = item["ok"] != false;
    if ok && item["cut"] == true {
        st.state = StepState::Backgrounded;
    } else {
        st.state = StepState::Done {
            ok,
            exit: item["exit"].as_i64(),
            cut_by: if ok {
                String::new()
            } else {
                cutting.to_string()
            },
        };
    }
    // A subagent's answer stands with the results.
    let out = item["output"]
        .as_str()
        .filter(|_| !st.subagent)
        .unwrap_or("");
    let all: Vec<&str> = out
        .lines()
        .map(str::trim_end)
        .filter(|l| !l.trim().is_empty())
        .collect();
    st.total_output_lines = all.len();
    let keep = all.len().min(TAIL_LINES);
    let mut trunc = all.len() > keep;
    st.output_lines = all[all.len() - keep..]
        .iter()
        .map(|l| {
            let trimmed = l.trim();
            if trimmed.chars().count() > OUT_LINE_CHARS {
                trunc = true;
                head(trimmed, OUT_LINE_CHARS)
            } else {
                trimmed.to_string()
            }
        })
        .collect();
    st.output_truncated = trunc;
}

fn outcome_label(state: &StepState) -> String {
    match state {
        StepState::Running => "no result yet".into(),
        StepState::Backgrounded => "sent to the background, no result yet".into(),
        StepState::Done {
            ok: true,
            exit: Some(c),
            ..
        } => format!("ok, exit {c}"),
        StepState::Done {
            ok: true,
            exit: None,
            ..
        } => "ok, no exit code recorded".into(),
        StepState::Done {
            ok: false,
            exit,
            cut_by,
        } if !cut_by.is_empty() => match exit {
            Some(c) => format!("stopped by {cut_by}, exit {c}"),
            None => format!("stopped by {cut_by}"),
        },
        StepState::Done {
            ok: false,
            exit: Some(c),
            ..
        } => format!("failed, exit {c}"),
        StepState::Done {
            ok: false,
            exit: None,
            ..
        } => "failed, no exit code recorded".into(),
    }
}

fn format_short(step: &Step, end_ts: u64) -> String {
    let when = clock(step.ts, end_ts);
    let refs = match &step.done_at {
        Some(d) if d != &step.at => format!("#{} -> #{d}", step.at),
        _ => format!("#{}", step.at),
    };
    let out = outcome_label(&step.state);
    let body = if !step.description.is_empty() {
        head(&step.description, SHORT_CMD_CHARS)
    } else {
        middle_cut_plain(&clean_one_line(&step.command), SHORT_CMD_CHARS)
    };
    if body.is_empty() {
        format!("- {when} {} ({refs}, {out})\n", step.tool)
    } else {
        format!("- {when} {} ({refs}, {out}): {body}\n", step.tool)
    }
}

fn format_full(id: &str, step: &Step, end_ts: u64) -> String {
    let when = clock(step.ts, end_ts);
    let refs = match &step.done_at {
        Some(d) if d != &step.at => format!("#{} -> #{d}", step.at),
        _ => format!("#{}", step.at),
    };
    let out = outcome_label(&step.state);
    let cmd = middle_cut(&step.command, FULL_CMD_CHARS, id, &step.at).replace('\n', "\n  ");
    let desc = if !step.description.is_empty() && !cmd.contains(&step.description) {
        format!(" [{}]", head(&step.description, 80))
    } else {
        String::new()
    };
    let mut line = if cmd.is_empty() {
        format!("- {when} {} ({refs}, {out}){desc}\n", step.tool)
    } else {
        format!("- {when} {} ({refs}, {out}){desc}: {cmd}\n", step.tool)
    };
    if !step.output_lines.is_empty() {
        let done_ref = step.done_at.as_deref().unwrap_or(&step.at);
        let n = step.output_lines.len();
        let noun = if n == 1 { "line" } else { "lines" };
        let hdr = if step.output_truncated && n < step.total_output_lines {
            format!(
                "  output (last {n} of {} lines; full: `brigadier read {id}#{done_ref} --raw`):\n",
                step.total_output_lines
            )
        } else if step.output_truncated {
            format!("  output ({n} {noun}, cut; full: `brigadier read {id}#{done_ref} --raw`):\n")
        } else {
            format!("  output ({n} {noun}):\n")
        };
        line += &hdr;
        for ol in &step.output_lines {
            line += &format!("    {ol}\n");
        }
    }
    line
}

fn step_json(id: &str, step: &Step) -> Value {
    let (status, exit, cut_by) = match &step.state {
        StepState::Running => ("running", None, ""),
        StepState::Backgrounded => ("backgrounded", None, ""),
        StepState::Done { ok, exit, cut_by } => {
            (if *ok { "ok" } else { "failed" }, *exit, cut_by.as_str())
        }
    };
    json!({
        "ref": format!("{id}#{}", step.at),
        "done_ref": step.done_at.as_ref().map(|d| format!("{id}#{d}")),
        "ts": step.ts,
        "tool": step.tool,
        "description": (!step.description.is_empty()).then_some(&step.description),
        "command": step.command,
        "status": status,
        "outcome": outcome_label(&step.state),
        "exit": exit,
        "stopped_by": (!cut_by.is_empty()).then_some(cut_by),
        "output_tail": step.output_lines,
        "output_lines_total": step.total_output_lines,
    })
}

fn is_finished_ok(step: &Step) -> bool {
    matches!(step.state, StepState::Done { ok: true, .. })
}

fn pack_item(step: &Step) -> String {
    let body = if !step.description.is_empty() {
        head(&step.description, PACK_LABEL_CHARS)
    } else {
        middle_cut_plain(&clean_one_line(&step.command), PACK_LABEL_CHARS)
    };
    if body.is_empty() {
        format!("#{} {}", step.at, step.tool)
    } else {
        format!("#{} {body}", step.at)
    }
}

/// Formats earlier steps (oldest first): failed, running, backgrounded, and stopped steps stay on
/// their own line; consecutive finished `ok` steps pack several to one compact line (never judging
/// by command kind).
fn format_earlier_groups(steps: &[&Step], end_ts: u64) -> Vec<(usize, String)> {
    let mut lines: Vec<(usize, String)> = Vec::new();
    let mut i = 0usize;
    while i < steps.len() {
        if !is_finished_ok(steps[i]) {
            lines.push((1, format_short(steps[i], end_ts)));
            i += 1;
            continue;
        }
        let start_t = clock(steps[i].ts, end_ts);
        let mut end_t = start_t.clone();
        let mut items: Vec<String> = Vec::new();
        let mut count = 0usize;
        let mut chars = 0usize;
        while i < steps.len() && is_finished_ok(steps[i]) {
            let item = pack_item(steps[i]);
            if !items.is_empty() && chars + 2 + item.len() > PACK_LINE_CHARS {
                break;
            }
            end_t = clock(steps[i].ts, end_ts);
            chars += item.len() + if items.is_empty() { 0 } else { 2 };
            items.push(item);
            count += 1;
            i += 1;
        }
        let span_t = if start_t == end_t {
            start_t
        } else {
            format!("{start_t}–{end_t}")
        };
        lines.push((count, format!("- {span_t} (ok): {}\n", items.join("; "))));
    }
    lines
}

/// Renders steps from `anchor_idx` onward within `budget` bytes: up to `FULL_STEPS` newest steps
/// with middle-cut commands + trailing output lines; earlier failed/running/stopped steps on their
/// own line and earlier finished `ok` steps packed several per line; older steps folded to a range.
pub(super) fn render(
    id: &str,
    all_steps: &[Step],
    anchor_idx: usize,
    anchor_label: &str,
    end_ts: u64,
    budget: usize,
) -> (String, Value, Value) {
    let reminder = "Look at the real state (files, git, running jobs or workers) before repeating any step that changes something.\n";
    let slice: Vec<&Step> = all_steps
        .iter()
        .filter(|s| s.entry_idx >= anchor_idx)
        .collect();
    if slice.is_empty() {
        return (
            format!("{reminder}Steps {anchor_label}: none.\n"),
            json!([]),
            Value::Null,
        );
    }
    let total = slice.len();
    let keep_total = total.min(MAX_STEPS);
    let kept = &slice[total - keep_total..];
    let full_n = kept.len().min(FULL_STEPS);
    let split = kept.len() - full_n;
    let (older_cands, newest) = (&kept[..split], &kept[split..]);

    let full_blocks: Vec<String> = newest.iter().map(|s| format_full(id, s, end_ts)).collect();
    let full_len: usize = full_blocks.iter().map(String::len).sum();
    let header = format!("{reminder}Steps {anchor_label} ({total} total):\n");
    let range_reserve = 110usize;
    let avail_for_short = budget.saturating_sub(header.len() + full_len + range_reserve);

    let grouped = format_earlier_groups(older_cands, end_ts);
    let mut short_blocks: Vec<String> = Vec::new();
    let mut used_short = 0usize;
    let mut shown_older = 0usize;
    for (cnt, line) in grouped.into_iter().rev() {
        if used_short + line.len() > avail_for_short {
            break;
        }
        used_short += line.len();
        shown_older += cnt;
        short_blocks.push(line);
    }
    short_blocks.reverse();

    let shown_count = shown_older + full_blocks.len();
    let omitted = total.saturating_sub(shown_count);
    let mut text = header;
    let omitted_json = if omitted > 0 {
        let first_at = &slice[0].at;
        let last_omitted = slice[omitted - 1];
        let last_at = last_omitted.done_at.as_deref().unwrap_or(&last_omitted.at);
        let cmd = format!("brigadier read {id}#{first_at} --to {last_at}");
        text += &format!("({omitted} earlier steps: `{cmd}`)\n");
        json!({"count": omitted, "from": format!("{id}#{first_at}"), "to": format!("{id}#{last_at}"), "read": cmd})
    } else {
        Value::Null
    };
    for l in short_blocks {
        text += &l;
    }
    for b in full_blocks {
        text += &b;
    }
    let shown_steps: Vec<Value> = slice[omitted..].iter().map(|s| step_json(id, s)).collect();
    (text, json!(shown_steps), omitted_json)
}
