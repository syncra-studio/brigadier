//! Fresh conversation starting text: short header + whole `brigadier now` page (guarded against
//! the next agent's prompt-byte cap and model renewal line, falling back to asking the agent to
//! run `brigadier now` if rendering fails) + `=== CURRENT INPUT ===`.

mod blocks;
mod fact;
mod rules;

use super::Target;
use crate::{Spec, fold::Fold};

pub(super) use self::blocks::{peer_body, words};
pub use self::fact::strip_worker_boilerplate;
pub(super) use self::rules::render_all_with_refs as decisions_all;

/// Writes `renewal-<n>.md` when a drill opts in via `BRIGADIER_DUMP_RENEWAL`.
pub fn dump(spec: &Spec, f: &Fold, sent: &str) {
    if std::env::var_os("BRIGADIER_DUMP_RENEWAL").is_some() {
        let at = spec.dir.join(format!("renewal-{}.md", f.generation + 1));
        let _ = std::fs::write(at, sent);
    }
}

/// Opening explanation line tailored to why this is a fresh conversation.
fn reason(why: &str, from: &str, ahead: bool) -> String {
    let base = match why {
        "rebirth" | "cut" => "its context was renewed".into(),
        "compacted" => "its CLI compacted the context".into(),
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
    };
    if ahead {
        format!("{base}; a command of the user's follows as its own message, so wait for it")
    } else {
        base
    }
}

/// Renders the starting text for a fresh conversation: intro lines, then `page` when `Some` (or
/// the fallback order to run `brigadier now` when `None`), followed by `=== CURRENT INPUT ===`
/// when a new message goes at the end.
pub(super) fn start(
    spec: &Spec,
    why: &str,
    from: &str,
    pending: &str,
    ahead: bool,
    was: Option<&str>,
    page: Option<&str>,
) -> String {
    let id = spec.id.as_str();
    let mut out = format!(
        "[This conversation carries on session {id}: {}.]\n",
        reason(why, from, ahead)
    );
    if let Some(w) = was {
        out += &format!(
            "\nThe session worked in {w}; you're in {}: paths under the first are now under this one.\n",
            spec.cwd
        );
    }
    match page {
        Some(body) => {
            out += &format!(
                "\nBelow is what `brigadier now` shows, taken at this moment — you do not need to run `brigadier now` first.\n\
                 For older talk or full records, use `brigadier search \"<1-3 words>\" --in {id}` or `brigadier read {id}#<n> [{id}#<m> ...]` (`--raw` on one ref for uncut output); the newest word on a thing wins.\n\
                 Lost, back after a long wait, or after your CLI compacted: run `brigadier now` again.\n\
                 Carry on with the next step, as the same agent would have.\n\n"
            );
            out += body;
        }
        None => {
            out += &format!(
                "\nBefore anything else, run `brigadier now` — it holds where this session stands right now, the user's decisions, rules, answers and kept lines, your open to-dos, recent talk, and the last steps.\n\
                 For older talk or full records, use `brigadier search \"<1-3 words>\" --in {id}` or `brigadier read {id}#<n> [{id}#<m> ...]` (`--raw` on one ref for uncut output); the newest word on a thing wins.\n\
                 Lost, back after a long wait, or after your CLI compacted: run `brigadier now` again.\n\
                 Then carry on with the next step, as the same agent would have.\n"
            );
        }
    }
    if !pending.is_empty() && !ahead {
        out += "\n=== CURRENT INPUT ===";
    }
    out
}

/// Inlines `full` whole when intro + page + new message fit both the next adapter's prompt byte
/// cap and the next model's renewal line (`rebirth::room_line`). Otherwise splits `full` into the
/// next agent's standard pages, saves them for `--page N`, includes as many whole pages from page
/// 1 as fit, and appends one explicit line naming the omitted pages and `brigadier now --page N`.
#[allow(clippy::too_many_arguments)]
pub(super) fn fit_page(
    spec: &Spec,
    f: &Fold,
    to: Target<'_>,
    why: &str,
    from: &str,
    pending: &str,
    ahead: bool,
    was: Option<&str>,
    full: &str,
) -> String {
    let whole = start(spec, why, from, pending, ahead, was, Some(full));
    let adapter = crate::adapters::get(to.backend);
    let max_bytes = adapter.and_then(|a| a.prompt_bytes());
    let shell_bytes = adapter.map_or(24_000, |a| a.shell_output_bytes());
    let line = crate::rebirth::room_line(spec, f, to.backend, to.model);
    let over = crate::adapters::overhead::floor(to.backend);
    let max_tok = (line * 4 / 5).saturating_sub(over) as usize;
    let pending_len = if pending.is_empty() || ahead {
        0
    } else {
        pending.len() + 2
    };
    let pending_tok = if pending.is_empty() || ahead {
        0
    } else {
        super::estimate::tokens(pending)
    };
    let fits = |text: &str| {
        let bytes_ok = max_bytes.is_none_or(|b| text.len() + pending_len <= b);
        let tok_ok = super::estimate::tokens(text) + pending_tok <= max_tok;
        bytes_ok && tok_ok
    };
    if fits(&whole) {
        return whole;
    }

    let raw = super::now::split_pages(full, shell_bytes);
    let total = raw.len();
    super::now::save_cached_pages(spec, shell_bytes, &super::now::add_banners(raw.clone()));
    for k in (1..total).rev() {
        let left = total - k;
        let noun = if left == 1 { "page" } else { "pages" };
        let mut body: String = raw[..k].concat();
        if !body.ends_with('\n') {
            body.push('\n');
        }
        body += &format!(
            "\n({left} more {noun} of {total} omitted to fit this conversation's limit; run `brigadier now --page {}` to read the rest.)\n",
            k + 1
        );
        let cand = start(spec, why, from, pending, ahead, was, Some(&body));
        if fits(&cand) {
            return cand;
        }
    }
    let note = if total > 1 {
        format!(
            "(All {total} pages of `brigadier now` were omitted to fit this conversation's limit; run `brigadier now` to read from page 1.)\n"
        )
    } else {
        "(The `brigadier now` page was omitted to fit this conversation's limit; run `brigadier now` to read it.)\n".into()
    };
    start(spec, why, from, pending, ahead, was, Some(&note))
}
