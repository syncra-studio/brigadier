//! Deterministic skeleton renewal: renders a fresh conversation's hand-off directly from
//! Brigadier's session log with no LLM summary turn. User and assistant visible text stays
//! verbatim while tool outputs are reduced to one-line receipts, ordered Primacy (user rules) ->
//! Immutable Fact Bank (depth <= 1 archive) -> Historical Skeleton -> Recency (live state &
//! workboard). `BRIGADIER_LEGACY_NOTE=1` restores the old summary-based note for drills.

mod blocks;
mod live;

use self::blocks::{TurnBlock, blocks, clip, words};
use self::live::live;
pub(super) use self::live::todo;
use super::text::{head, head_lines, tail_lines, upto};
use super::{Past, note, records};
use crate::{Spec, fold::Fold};

/// Section budgets in characters, (rules, fact bank, history, live), sized to the 85k/120k line.
type Caps = [usize; 4];
const LEAN: Caps = [12_000, 28_000, 18_000, 12_000];
/// A post-compaction recovery's, and its most in tokens (about 18 KB).
const RECOVERY_CAPS: Caps = [6_000, 4_000, 8_000, 8_000];
const RECOVERY: usize = 6_000;
/// What a recovery says when its compaction came while a turn ran, the turn going on after it.
const MID_TURN: &str = "\nThis compaction came mid-turn, and the turn goes on. Every earlier tool output, and every image or screenshot read before it, is now a one-line receipt below and no longer in context: re-read any file or image you need before you inspect, describe or ask the user about it. Carry on with the active turn's goal, and keep every commitment made in reply to the user's last message.\n";
/// What fitting never takes a section's cap below: the rules' and live state's core.
const FLOORS: Caps = [2_000, 0, 0, 1_500];

/// Skeleton renewal is the default; `BRIGADIER_LEGACY_NOTE=1` opts back into the old summary note.
pub fn on() -> bool {
    std::env::var_os("BRIGADIER_LEGACY_NOTE").is_none()
}

/// Writes `renewal-<n>.md` when a drill opts in via `BRIGADIER_DUMP_RENEWAL`.
pub fn dump(spec: &Spec, f: &Fold, sent: &str) {
    if on() && std::env::var_os("BRIGADIER_DUMP_RENEWAL").is_some() {
        let at = spec.dir.join(format!("renewal-{}.md", f.generation + 1));
        let _ = std::fs::write(at, sent);
    }
}

fn user_range(id: &str, p: &Past) -> String {
    match (p.entries.first(), p.entries.last()) {
        (Some(a), Some(b)) => format!("brigadier read {id}#{} --to {} --user", a.at, b.at),
        _ => format!("brigadier read {id} --user"),
    }
}

/// A user message that reads as a standing rule, correction or decision; a long one by its
/// opening, which is what its pinned line keeps.
fn ruling(text: &str) -> bool {
    let text = text.trim_start();
    let open = if text.len() > 1_000 { 500 } else { 1_000 };
    let t = text
        .chars()
        .take(open)
        .collect::<String>()
        .to_lowercase()
        .replace('\u{2019}', "'");
    if t.starts_with("no,") || t.starts_with("no.") || t.starts_with("update:") {
        return true;
    }
    let words: Vec<&str> = (t.split(|c: char| !c.is_alphanumeric() && c != '\''))
        .filter(|w| !w.is_empty())
        .collect();
    let single = "always never nevermind don't dont must stop instead only correction actually renamed override ignore forget anymore";
    let pair = "do not|make sure|no longer|scratch that|from now|from today|going forward|changed to|switched to|updated to|is now|are now|at most";
    words.iter().any(|w| single.split(' ').any(|s| s == *w))
        || words.windows(2).any(|w| {
            pair.split('|')
                .any(|p| p.split_once(' ') == Some((w[0], w[1])))
        })
}

/// Section 1, Tier 1: append-only and prefix-stable, no time relative to now. The worker brief,
/// the opening goal, every `brigadier keep` line, then oldest first every user message that reads
/// as a rule or correction and every card answer with the question it answered; a clear marker
/// where the cap cut the rest.
fn rules(spec: &Spec, p: &Past, cap: usize) -> String {
    let id = spec.id.as_str();
    let mut users = p.entries.iter().filter(|e| e.from == "user");
    let first = users.next();
    let mut pinned: Vec<_> = (users.filter(|e| ruling(&e.text)))
        .map(|e| {
            let said = clip(id, e, &words(&spec.dir, e), 1_000).replace('\n', " ");
            (
                records::key(&e.at),
                format!("- [{id}#{} user] {said}\n", e.at),
            )
        })
        .collect();
    for (at, text, by, ord) in &p.answers {
        let who = match by.as_str() {
            "" => String::new(),
            by => format!(" from {by}"),
        };
        let asked = match p
            .asked
            .get(at)
            .map(|a| a.split_whitespace().collect::<Vec<_>>())
        {
            Some(a) if !a.is_empty() => format!(" ({})", head(&a.join(" "), 600)),
            _ => String::new(),
        };
        let text = head(text.trim(), 1_000);
        pinned.push((*ord, format!("- [{id}#{at} answer{who}]{asked} {text}\n")));
    }
    pinned.sort_by_key(|(ord, _)| *ord);
    let pinned: Vec<String> = pinned.into_iter().map(|(_, l)| l).collect();
    // The rulings and card answers keep their own room: kept lines never crowd them out, and on
    // overflow the newest rules and answers are kept rather than older ones.
    let room = pinned.iter().map(String::len).sum::<usize>().min(cap / 2);
    let base = cap.saturating_sub(room);
    let kept: Vec<String> = crate::keeps::list(&spec.dir)
        .into_iter()
        .map(|l| {
            let t = match l.ts {
                0 => String::new(),
                ts => format!(" {}", records::when(ts)),
            };
            format!("- [kept{t}] {}\n", l.text.trim())
        })
        .collect();
    let kept_room = kept.iter().map(String::len).sum::<usize>().min(base / 4);
    let mut lines = vec![];
    let mut used = 0;
    if let Some(b) = note::brief(spec) {
        let heading = "Your brief from your lead, verbatim:\n";
        let max = match first.is_some() {
            true => base / 2,
            false => base.saturating_sub(kept_room),
        };
        let body = upto(&b, max.saturating_sub(heading.len() + 1));
        let line = format!("{heading}{body}\n");
        used += line.len();
        lines.push(line);
    }
    if let Some(e) = first {
        let prefix = format!("- [{id}#{} goal] ", e.at);
        let files = if e.sent.is_empty() {
            String::new()
        } else {
            format!(" [files: {}]", e.sent.join(", "))
        };
        let max = base
            .saturating_sub(used + kept_room)
            .min((cap / 4).clamp(512, 4_000));
        let body_max = max.saturating_sub(prefix.len() + files.len() + 1);
        let goal = clip(id, e, &words(&spec.dir, e), body_max);
        let line = format!("{prefix}{goal}{files}\n");
        let line = match line.len() <= max {
            true => line,
            false => format!("{}\n", upto(line.trim_end(), max.saturating_sub(1))),
        };
        lines.push(line);
    }
    lines.extend(kept);
    let mut out =
        String::from("\n=== 1. USER RULES, DECISIONS & CORRECTIONS (AUTHORITATIVE) ===\n");
    if lines.is_empty() && pinned.is_empty() {
        out += "(all user messages are in Sections 2–3 below)\n";
    }
    let left = put(&mut out, &lines, base, id, p);
    put_newest(&mut out, &pinned, left + room, id, p);
    out
}

/// `lines` into `out`, keeping the newest within `left` characters (in chronological order) when
/// they overflow so recent corrections and card answers are never dropped.
fn put_newest(out: &mut String, lines: &[String], left: usize, id: &str, p: &Past) {
    let mut kept = vec![];
    let mut rem = left;
    for l in lines.iter().rev() {
        if l.len() > rem {
            break;
        }
        rem -= l.len();
        kept.push(l.as_str());
    }
    kept.reverse();
    let dropped = lines.len() - kept.len();
    if dropped > 0 {
        *out += &format!(
            "({dropped} older pinned lines omitted: `{}` reads every user word)\n",
            user_range(id, p)
        );
    }
    for l in kept {
        *out += l;
    }
}

/// `lines` into `out`, oldest first, within `left` characters, a clear marker where it cut the
/// rest; what's left.
fn put(out: &mut String, lines: &[String], mut left: usize, id: &str, p: &Past) -> usize {
    for (n, l) in lines.iter().enumerate() {
        if l.len() > left {
            let more = lines.len() - n;
            *out += &format!(
                "({more} more pinned lines omitted: `{}` reads every user word, `brigadier keep` lists the kept lines)\n",
                user_range(id, p)
            );
            return 0;
        }
        left -= l.len();
        *out += l;
    }
    left
}

/// Section 2: deterministic depth-1 archive of turns spilled from Section 3, newest kept first
/// when it overflows, with where the rest is.
/// `skip`: a turn shown verbatim elsewhere.
fn fact_bank(spilled: &[TurnBlock], skip: Option<usize>, cap: usize, range: &str) -> String {
    let out = String::from("\n=== 2. IMMUTABLE FACT BANK (DEPTH-1 ARCHIVE) ===\n");
    let all = || {
        (spilled.iter().enumerate())
            .filter(move |(i, _)| Some(*i) != skip)
            .filter_map(|(_, b)| b.fact.as_deref())
    };
    let total = all().count();
    let mut left = cap;
    let mut facts: Vec<&str> = all()
        .rev()
        .take_while(|l| (l.len() <= left).then(|| left -= l.len()).is_some())
        .collect();
    facts.reverse();
    if facts.is_empty() && total == 0 {
        return out + "Empty.\n";
    }
    let more = match total - facts.len() {
        0 => String::new(),
        n => format!("({n} older turns omitted: `{range}`)\n"),
    };
    out + &more + &facts.concat()
}

/// Metadata describing why a renewal/switch/fork hand-off is being built.
pub(super) struct Context<'a> {
    pub why: &'a str,
    pub from: &'a str,
    pub to: &'a str,
    pub model: Option<&'a str>,
    pub last: &'a serde_json::Value,
    pub pending: &'a str,
    pub ahead: bool,
    pub was: Option<&'a str>,
}

/// Opening explanation sentence tailored to renewal, cut, switch, limit, lost, or fork handoffs.
fn reason(why: &str, from: &str) -> String {
    match why {
        "rebirth" | "cut" => "its context was renewed".into(),
        "unresumable" => {
            format!("{from} couldn't resume it on this account; this is a fresh conversation")
        }
        "lost" => format!(
            "{from}'s own record of it is gone, so it couldn't be resumed; this is a fresh conversation"
        ),
        "picked" | "switched" => format!("the user picked you to carry on from {from}"),
        "forked" => {
            "the user forked it at one of the agent's answers to try another way from there".into()
        }
        _ => format!("{from} reached its usage limit"),
    }
}

/// Splits turn blocks into `(spilled, kept_text)` within `cap` bytes, preserving whole recent turns.
fn split_history(all: &[TurnBlock], cap: usize) -> (&[TurnBlock], String) {
    if cap == 0 {
        return (all, String::new());
    }
    let total: usize = all.iter().map(|b| b.text.len()).sum();
    if total <= cap {
        return (&[], all.iter().map(|b| b.text.as_str()).collect());
    }
    let (mut kept_len, mut cut_idx) = (0usize, all.len());
    for (i, b) in all.iter().enumerate().rev() {
        if kept_len + b.text.len() > cap && cut_idx < all.len() {
            break;
        }
        kept_len += b.text.len();
        cut_idx = i;
    }
    let text: String = all[cut_idx..].iter().map(|b| b.text.as_str()).collect();
    let clipped = if text.len() > cap {
        let marker = "\n...[earlier steps in this turn omitted]...\n";
        let top = head_lines(&text, (cap / 3).min(2_000));
        if !top.is_empty() && top.len() + marker.len() + 64 < cap {
            let rest = cap.saturating_sub(top.len() + marker.len());
            let end = tail_lines(&text[top.len()..], rest);
            format!("{top}{marker}{end}")
        } else {
            tail_lines(&text, cap).to_string()
        }
    } else {
        text
    };
    (&all[..cut_idx], clipped)
}

/// The full log's range, oldest first.
fn range(id: &str, p: &Past) -> String {
    match (p.entries.first(), p.entries.last()) {
        (Some(a), Some(b)) => format!("brigadier read {id}#{} --to {}", a.at, b.at),
        _ => format!("brigadier read {id} --last 1000"),
    }
}

/// Renders the full skeleton packet with explicit per-section character budgets.
fn render(
    spec: &Spec,
    f: &Fold,
    p: &Past,
    all: &[TurnBlock],
    ctx: &Context<'_>,
    [rules_cap, bank_cap, hist_cap, live_cap]: Caps,
) -> String {
    let id = spec.id.as_str();
    let mut out = format!(
        "[This conversation carries on session {id}: {}. Below are the user's words, the conversation so far with each step on one line and its output left out, then the state now. Any record whole: `brigadier read {id}#<n>`.]\n",
        reason(ctx.why, ctx.from)
    );
    if let Some(w) = ctx.was {
        out += &format!(
            "\nThe session worked in {w}; you're in {}: paths under the first are now under this one.\n",
            spec.cwd
        );
    }
    let (mut spilled, mut recent) = split_history(all, hist_cap);
    // Keep the user's last turn verbatim in Section 3 even when worker/session turns pushed it out.
    let pin = (hist_cap >= 1_024)
        .then(|| all.iter().rposition(|b| b.user))
        .flatten()
        .filter(|&u| u < spilled.len());
    let mut pinned = String::new();
    if let Some(u) = pin {
        let turn = ends(&all[u].text, hist_cap / 2);
        let (sp, rest) = split_history(all, hist_cap.saturating_sub(turn.len()));
        (spilled, recent) = (sp, rest);
        pinned = format!("(The user's last turn and your replies in it:)\n{turn}\n");
        if spilled.len() > u + 1 {
            let (a, b) = (all[u + 1].turn, all[spilled.len() - 1].turn);
            pinned += &format!("(Turns {a}–{b} since are in the Fact Bank above.)\n");
        }
        pinned += "\n(The newest turns:)\n";
    }
    let range = range(id, p);
    out += &rules(spec, p, rules_cap);
    out += &fact_bank(spilled, pin, bank_cap, &range);
    out += "\n=== 3. HISTORICAL CONVERSATION SKELETON (VERBATIM TEXT; TOOL OUTPUTS STRIPPED) ===\nHistorical log for factual recall only. Tool outputs are replaced by 1-line receipts. Where historical prose conflicts with Section 4 (LIVE STATE), Section 4 is authoritative.\n";
    if let Some(b) = spilled.last() {
        out += &format!(
            "(turns 1–{} archived to Fact Bank above; full log oldest first: `{range}`)\n",
            b.turn
        );
    }
    out += &pinned;
    out += &recent;
    out += &live(spec, f, p, ctx, live_cap);
    if !ctx.pending.is_empty() && !ctx.ahead {
        out += "\n\n=== CURRENT INPUT ===";
    }
    out
}

/// The full renewal/switch/fork packet for a fresh conversation on a `window`-token model, strictly
/// fitted to `room` tokens.
pub(super) fn packet(spec: &Spec, f: &Fold, p: &Past, ctx: &Context<'_>, room: usize) -> String {
    let id = spec.id.as_str();
    let minimal = || {
        let tail = if !ctx.pending.is_empty() && !ctx.ahead {
            "\n\n=== CURRENT INPUT ==="
        } else {
            ""
        };
        format!(
            "[Session {id}: {}. Context room is tight — run `brigadier read {id} --note` and `{}` for full history and rules.]{tail}",
            reason(ctx.why, ctx.from),
            user_range(id, p)
        )
    };
    if room == 0 {
        return minimal();
    }
    let all = blocks(spec, p);
    fit(room, LEAN, |caps| render(spec, f, p, &all, ctx, caps)).unwrap_or_else(minimal)
}

/// What `draw` renders within `room` tokens: history and the fact bank give way first, in
/// proportion to their caps, then the rules and live state down to their floors; none only when
/// even the floors don't fit.
fn fit(room: usize, mut caps: Caps, draw: impl Fn(Caps) -> String) -> Option<String> {
    for _ in 0..32 {
        let out = draw(caps);
        let used = super::estimate::tokens(&out);
        if used <= room {
            return Some(out);
        }
        // A cap above what its section holds frees nothing: each gives way from what it drew. The
        // fact bank keeps its cap while history can still spill turns into it.
        let drawn = lens(&out);
        let shown: Caps = std::array::from_fn(|i| caps[i].min(drawn[i]));
        let spills = shown[2] > FLOORS[2];
        caps = std::array::from_fn(|i| if i == 1 && spills { caps[i] } else { shown[i] });
        // About three characters a token, and a margin so it settles in a few passes.
        let over = (used - room) * 3 + 256;
        let spare: [usize; 4] = std::array::from_fn(|i| shown[i].saturating_sub(FLOORS[i]));
        let group = [[1, 2], [0, 3]]
            .into_iter()
            .find(|g| g.iter().any(|&i| spare[i] > 0))?;
        let all: usize = group.iter().map(|&i| spare[i]).sum();
        for i in group {
            caps[i] -= (over * spare[i]).div_ceil(all).min(spare[i]);
        }
    }
    None
}

/// Each numbered section's length in `out`, by its `=== n.` header.
fn lens(out: &str) -> Caps {
    let (mut at, mut from) = ([out.len(); 5], 0);
    for (n, at) in at.iter_mut().take(4).enumerate() {
        if let Some(i) = out[from..].find(&format!("\n=== {}. ", n + 1)) {
            (*at, from) = (from + i, from + i + 1);
        }
    }
    std::array::from_fn(|n| {
        at[n + 1]
            .min(out.len())
            .saturating_sub(at[n].min(at[n + 1]))
    })
}

/// `text` within about `max` bytes: its start and end on clean line/word boundaries.
fn ends(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.into();
    }
    let start = head_lines(text, max / 2).trim_end();
    let end = tail_lines(text, max / 2);
    format!("{start}\n...[middle cut; `brigadier read` has it whole]...\n{end}")
}

/// Post-compaction recovery block, for any agent: never reads any CLI's compaction summary text.
/// It carries Tier 1 (every rule, kept line and card answer), the fact bank's newest turns, the
/// user's last turn and the last two turns verbatim, however many worker or session turns came
/// since, and the live state with its file and check index; at most `RECOVERY`
/// tokens, and half the room a fresh hand-off has, so it never fills the
/// conversation back up to its next compaction.
pub(super) fn recovery(spec: &Spec, f: &Fold, p: &Past) -> String {
    let id = spec.id.as_str();
    let b = crate::rebirth::backend(spec, f);
    let ctx = Context {
        why: "",
        from: "",
        to: b,
        model: None,
        last: &serde_json::Value::Null,
        pending: "",
        ahead: false,
        was: None,
    };
    let room = super::room::room(spec, f, b, None, "") / 2;
    let all = blocks(spec, p);
    let n = all.len().saturating_sub(2);
    let last_user = all.iter().rposition(|b| b.user);
    let range = range(id, p);
    let mid = if f.turn.is_some() { MID_TURN } else { "" };
    let draw = |[rules_cap, bank_cap, hist_cap, live_cap]: Caps| {
        let (spilled, mut recent) = split_history(&all[n..], hist_cap);
        let mut cut = n + spilled.len();
        // The user's last turn, with the promises made in it, stays whole in its own share: worker
        // reports and session messages since never push it out.
        let pin = last_user.filter(|&u| u < cut);
        let mut pinned = String::new();
        if let Some(u) = pin {
            let turn = ends(&all[u].text, hist_cap / 2);
            let (spilled, rest) = split_history(&all[n..], hist_cap.saturating_sub(turn.len()));
            (cut, recent) = (n + spilled.len(), rest);
            pinned = format!("(The user's last turn and your replies in it:)\n{turn}");
            if cut > u + 1 {
                let (a, b) = (all[u + 1].turn, all[cut - 1].turn);
                pinned += &format!("\n(Turns {a}–{b} since are in the Fact Bank above.)\n");
            }
            pinned += "\n(The newest turns:)\n";
        }
        format!(
            "[Brigadier, after this compaction: session {id}'s rules, the facts of its older turns, its last turns and live state; `brigadier read {id} --note` shows all of it.]\n{mid}{}{}\n=== 3. THE LAST TURNS, VERBATIM ===\n{pinned}{recent}{}",
            rules(spec, p, rules_cap),
            fact_bank(&all[..cut], pin, bank_cap, &range),
            live(spec, f, p, &ctx, live_cap)
        )
    };
    fit(room.min(RECOVERY), RECOVERY_CAPS, draw).unwrap_or_else(|| {
        format!("[Brigadier, after this compaction: `brigadier read {id} --note` shows session {id}'s rules, conversation and live state.]")
    })
}
