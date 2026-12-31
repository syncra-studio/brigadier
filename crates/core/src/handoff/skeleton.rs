//! Fresh conversation starting text: short header + whole `brigadier now` page (or fallback
//! asking the agent to run `brigadier now` if rendering failed) + `=== CURRENT INPUT ===`.

mod blocks;
mod fact;
mod rules;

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

/// Renders the starting text for a fresh conversation: intro lines, then the whole `brigadier now`
/// page when `page` is `Some` (or the fallback order to run `brigadier now` when `None`), followed
/// by `=== CURRENT INPUT ===` when a new message goes at the end.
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
