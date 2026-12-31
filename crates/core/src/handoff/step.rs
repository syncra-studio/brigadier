//! Continuation instruction for `## Next`, so cut, switched, stopped, forked, and limit handoffs
//! tell the fresh conversation what to resume and what not to repeat.

use super::Past;
use serde_json::Value;

/// Builds the fixed continuation instruction for `## Next`.
#[allow(clippy::too_many_arguments)]
pub(super) fn next(
    id: &str,
    p: &Past,
    why: &str,
    last: &Value,
    branch: &str,
    pending: &str,
    ahead: bool,
    has_undelivered: bool,
) -> String {
    // The limit can arrive after a tool returned, before the agent could use its result.
    if why == "limited"
        && pending.is_empty()
        && last["outcome"] == "limited"
        && let Some((i, tool)) = p.entries.iter().enumerate().next_back()
        && last["began_at"].as_u64().is_some_and(|at| tool.ts >= at)
        && let Some(("done", at)) = p.outcomes.get(&i)
    {
        let output = match tool.out.is_empty() {
            true => "It returned no output.".into(),
            false => format!("Read its output with `brigadier read {id}#{at}` if needed."),
        };
        let ran = match p.ran.is_empty() {
            true => String::new(),
            false => format!(", `{}`,", super::text::head(&p.ran, 200)),
        };
        return format!(
            "Your last {} call{ran} finished before the limit. Do not repeat it. {output} Nothing after it ran. Continue with the next step.",
            tool.who
        );
    }
    let newest = p
        .entries
        .iter()
        .rev()
        .find(|e| matches!(e.from, "user" | "worker" | "peer"));
    match why {
        "cut" | "switched" if why == "cut" || last["outcome"] != "done" => {
            let tool = p
                .entries
                .iter()
                .rev()
                .find(|e| e.from == "tool" && !e.who.is_empty());
            let at = tool.map_or(String::new(), |t| {
                format!(", its last step {} ({id}#{})", t.who, t.at)
            });
            let asked = newest.map_or(String::new(), |n| {
                format!(" of the newest message ({id}#{})", n.at)
            });
            let check = if branch.is_empty() {
                "Carry on"
            } else {
                "Check `git status` first, then carry on"
            };
            let cause = match why {
                _ if last["outcome"] == "failed" && last["why"] == "context" => format!(
                    "The model's window refused your last turn{at}: the old conversation was too full to go on"
                ),
                _ => format!(
                    "Brigadier stopped your last turn mid-way{at} to renew its full context"
                ),
            };
            let cut = p
                .entries
                .iter()
                .rev()
                .take_while(|e| !matches!(e.from, "user" | "worker" | "peer"))
                .any(|e| e.from == "cut");
            let cut = if cut {
                " A step it stopped while starting is listed as stopped: redo it if still needed."
            } else {
                ""
            };
            format!(
                "{cause}; nobody refused anything.{cut} Any unfinished step, unsolved failure, or unreported check is listed right above; all tool outputs stay searchable with `brigadier search \"<1-3 words>\" --in {id}` and `brigadier read {id}#<n> --raw`. {check} with the next step{asked}; don't redo what's done, nor what an older message asked."
            )
        }
        "switched" => {
            let asked = newest.map_or(String::new(), |n| {
                format!(" of the newest message ({id}#{})", n.at)
            });
            let check = if branch.is_empty() {
                "Carry on"
            } else {
                "Check `git status` first, then carry on"
            };
            let said = (p.entries.iter().rev())
                .take_while(|e| !matches!(e.from, "user" | "worker" | "peer"))
                .find(|e| super::records::real_reply(e))
                .map_or(String::new(), |e| {
                    let trimmed = e.text.trim();
                    let n = trimmed.chars().count();
                    let quoted = if n <= 1_200 {
                        trimmed.to_string()
                    } else {
                        let cut = n - 1_200;
                        format!(
                            "{} ...[truncated {cut} chars; full: `brigadier read {id}#{}`]",
                            super::text::head(trimmed, 1_200)
                                .trim_end_matches('…')
                                .trim_end(),
                            e.at
                        )
                    };
                    format!(" ({id}#{}): \"{quoted}\"", e.at)
                });
            format!(
                "The user moved this chat to you in the middle of the work. Brigadier asked the agent before you to finish its step and end its turn, and its last reply says where the work stands{said}; nobody stopped or refused anything. {check} with the next step{asked}; don't redo what's done. If everything asked is done, say so in one line."
            )
        }
        "lost" | "picked" | "forked" if ahead => {
            "The user's command comes next, as its own message: say only that you're ready for it, and start nothing before it.".into()
        }
        "rebirth" | "lost" | "picked" | "forked" | "limited" if !pending.is_empty() => {
            super::FOLLOWS.into()
        }
        _ => {
            let open_turn = p.turns.last().is_some_and(|t| t.end.is_empty());
            let prev_end = p
                .turns
                .len()
                .checked_sub(2)
                .map_or(0, |i| p.turns[i].end_idx)
                .min(p.entries.len());
            let open_worked = open_turn
                && p.turns.last().is_some_and(|t| {
                    !t.texts.is_empty()
                        || p.entries[prev_end..]
                            .iter()
                            .any(|e| e.from == "tool" || super::records::real_reply(e))
                });
            let unworked = open_turn
                || p.turns.last().is_some_and(|t| {
                    t.end == "done"
                        && p.entries[t.end_idx.min(p.entries.len())..]
                            .iter()
                            .any(|e| matches!(e.from, "user" | "peer" | "worker"))
                });
            if open_worked {
                "A turn is in progress. Check the files, carry on from where it stands, and don't redo anything already done.".into()
            } else if unworked {
                "The last message wasn't worked on yet. Do it now.".into()
            } else if last["outcome"] == "done" && has_undelivered {
                "Your last turn was done, and an undelivered worker report is listed under Running & waiting below — read it and carry on.".into()
            } else if last["outcome"] == "done" {
                "Your last turn was done. Look at the live state below, then say only that you're ready for the next message.".into()
            } else if last["began"] == true {
                "The last turn stopped early. Check the files, carry on from where it stopped, and don't redo anything already done.".into()
            } else {
                "The last message wasn't worked on yet. Do it now.".into()
            }
        }
    }
}
