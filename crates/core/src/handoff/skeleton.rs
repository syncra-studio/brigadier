//! Fresh conversation starting text: short header + whole `brigadier now` page (guarded against
//! the next agent's prompt-byte cap and model renewal line, falling back to asking the agent to
//! run `brigadier now` if rendering fails) + `=== CURRENT INPUT ===`.

mod blocks;
mod fact;
mod rules;

use super::Target;
use crate::{Spec, fold::Fold};

pub(super) use self::blocks::{peer_body, slim_picks, words};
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

/// How much of `brigadier now` is inlined into the starting text.
pub(super) enum Inlined<'a> {
    /// None (render failed, or nothing of it fit): ask the agent to run `brigadier now` first,
    /// after the line of what this start stopped, which that page leaves out.
    None(&'a str),
    /// The whole unpaginated page is below: no need to run `brigadier now` first.
    Whole(&'a str),
    /// Page 1 of `total` is below: run `brigadier now --page 2` first for the rest.
    Partial { body: &'a str, total: usize },
}

/// Renders the starting text for a fresh conversation: intro lines, then the inlined `now` body
/// (whole, partial, or fallback order to run `brigadier now`), followed by `=== CURRENT INPUT ===`
/// when a new message goes at the end.
pub(super) fn start(
    spec: &Spec,
    why: &str,
    from: &str,
    pending: &str,
    ahead: bool,
    was: Option<&str>,
    page: Inlined<'_>,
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
    let search_lines = format!(
        "For older talk or full records, use `brigadier search \"<1-3 words>\" --in {id}` or `brigadier read {id}#<n> [{id}#<m> ...]` (`--raw` on one ref for uncut output); the newest word on a thing wins.\n\
         Lost, back after a long wait, or after your CLI compacted: run `brigadier now` again.\n"
    );
    match page {
        Inlined::Whole(body) => {
            out += &format!(
                "\nBelow is what `brigadier now` shows, taken at this moment — you do not need to run `brigadier now` first.\n\
                 {search_lines}\
                 Carry on with the next step, as the same agent would have.\n\n"
            );
            out += body;
        }
        Inlined::Partial { body, total } => {
            out += &format!(
                "\nPage 1 of {total} of `brigadier now` is below, taken at this moment; run `brigadier now --page 2` first to read the rest.\n\
                 {search_lines}\
                 Then carry on with the next step, as the same agent would have.\n\n"
            );
            out += body;
            out += &format!(
                "\n(Page 1 of {total} ends here; run `brigadier now --page 2` to read the rest.)\n"
            );
        }
        Inlined::None(stopped) => {
            out += &format!(
                "\n{stopped}Before anything else, run `brigadier now` — it holds where this session stands right now, the user's decisions, rules, answers and kept lines, your open to-dos, recent talk, and the last steps.\n\
                 {search_lines}\
                 Then carry on with the next step, as the same agent would have.\n"
            );
        }
    }
    if !pending.is_empty() && !ahead {
        out += "\n=== CURRENT INPUT ===";
    }
    out
}

/// The starting text with the `brigadier now` page inlined, and what this start stops. The page goes
/// in whole when intro + page + new message fit both the next adapter's prompt byte cap and the next
/// model's renewal line (`rebirth::room_line`), its recent talk and steps shrunk first if need be.
/// Otherwise page 1 is all that fits, the decisions first in it, and the rest is saved in the next
/// agent's standard pages for `--page N`.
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
    skip_cid: Option<&str>,
) -> std::io::Result<(String, serde_json::Value)> {
    let text = |page: Inlined<'_>| start(spec, why, from, pending, ahead, was, page);
    let adapter = crate::adapters::get(to.backend);
    let max_bytes = adapter.and_then(|a| a.prompt_bytes());
    let shell_bytes = adapter.map_or(24_000, |a| a.shell_output_bytes());
    let line = crate::rebirth::room_line(spec, f, to.backend, to.model);
    let over = crate::adapters::overhead::floor(to.backend);
    let max_tok = (line * 4 / 5).saturating_sub(over) as usize;
    let (pending_len, pending_tok) = match pending.is_empty() || ahead {
        true => (0, 0),
        false => (pending.len() + 2, super::estimate::tokens(pending)),
    };
    let fits = |text: &str| {
        let bytes_ok = max_bytes.is_none_or(|b| text.len() + pending_len <= b);
        let tok_ok = super::estimate::tokens(text) + pending_tok <= max_tok;
        bytes_ok && tok_ok
    };
    let whole_fits = |full: &str| fits(&text(Inlined::Whole(full)));
    let (full, stopped) = super::now::render_whole(spec, f, to, skip_cid, &whole_fits)?;
    if whole_fits(&full) {
        return Ok((text(Inlined::Whole(&full)), stopped));
    }

    // The most whole lines that fit.
    let first = |at: usize| {
        let (body, rest) = full.split_at(at);
        let rest = super::now::split_pages(rest, shell_bytes);
        (
            body,
            text(Inlined::Partial {
                body,
                total: rest.len() + 1,
            }),
            rest,
        )
    };
    let ends: Vec<usize> = full.match_indices('\n').map(|(i, _)| i + 1).collect();
    let n = ends.partition_point(|&at| at < full.len() && fits(&first(at).1));
    if n == 0 {
        let line = super::now::stopped_line(&stopped);
        return Ok((text(Inlined::None(&line)), stopped));
    }
    let (body, seed, mut pages) = first(ends[n - 1]);
    pages.insert(0, body.into());
    super::now::save_cached_pages(spec, shell_bytes, &super::now::add_banners(pages));
    Ok((seed, stopped))
}
