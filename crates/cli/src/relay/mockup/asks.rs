//! What a Send asks the worker to draw next: the tab's asks for a new direction [new flow] (a new
//! style or new colours for one, a surprise or none of these for the round), new takes on one, a
//! variant still missing, or the round's notes.

use brigadier_core::mockup::Mockup;
use serde_json::Value;

/// The tab's ask, if any: `style`, `colours`, `surprise` or `none`.
pub(super) fn how(notes: &Value) -> Option<&str> {
    (notes["how"].as_str()).filter(|h| ["style", "colours", "surprise", "none"].contains(h))
}

/// The round the notes are on, 1-based: the one the tab showed, else the newest.
pub(super) fn on_round(m: &Mockup, notes: &Value) -> usize {
    let rounds = m.rounds.len().max(1);
    notes["round"]
        .as_u64()
        .map_or(rounds, |r| (r as usize).clamp(1, rounds))
}

/// Why the tab's ask can't go: New style or New colours names no variant, or None of these is on
/// round `round`, no longer the newest `last` (a stale tab's stops nothing).
pub(super) fn refused(
    how: Option<&str>,
    from: Option<&str>,
    round: usize,
    last: usize,
) -> Option<(&'static str, String)> {
    match how {
        Some("style" | "colours") if from.is_none() => {
            Some(("invalid", "Say which variant it's for.".into()))
        }
        Some("none") if round != last => Some((
            "stale",
            format!("Round {round} is no longer the newest: None of these is for round {last}."),
        )),
        _ => None,
    }
}

/// The tab's words for what started a round: "New colours for A", "Surprise me".
pub(super) fn asked(how: &str, from: &str) -> String {
    match how {
        "style" => format!("New style for {from}"),
        "colours" => format!("New colours for {from}"),
        "surprise" => "Surprise me".into(),
        _ => "None of these".into(),
    }
}

/// What the worker is asked to draw in round `next`, after `was`'s newest round `last`.
pub(super) struct Next<'a> {
    pub was: &'a Mockup,
    pub last: usize,
    pub next: usize,
    pub from: Option<&'a str>,
    pub how: Option<&'a str>,
    pub draw: Option<&'a str>,
    pub drawing: bool,
    pub none_fit: bool,
}

/// The ask, the last block of the message the notes go as.
pub(super) fn ask(a: &Next) -> String {
    let (next, n, last) = (a.next, a.was.count, &a.was.rounds[a.last - 1]);
    match a.from {
        _ if a.none_fit => super::flow::none_fit(last, next),
        Some(l) if a.how == Some("style") => format!(
            "New style for {l}: draw round {next} as {n} new directions, each {l}'s layout and content in a style of its own: other type, shapes, spacing and feel, its colours free to follow. Report each with --round {next}."
        ),
        Some(l) if a.how == Some("colours") => format!(
            "New colours for {l}: draw round {next} as {n} new directions, each {l} exactly, its layout, type and shapes kept, in a colour palette of its own. Report each with --round {next}."
        ),
        _ if a.how == Some("surprise") => format!(
            "Surprise me: draw round {next} as {n} new directions, each bold and unlike every one so far, from the same brief. Report each with --round {next}."
        ),
        Some(l) => format!(
            "New directions from {l}: drop the other variants and draw round {next} as new takes on {l}, each variant its own idea of where {l} could go next, reported with --round {next}."
        ),
        None if let Some(l) = a.draw => format!(
            "Draw {l}, which round {next} still lacks, and report it with --round {next} --variant {l} and its screenshot."
        ),
        None if a.drawing => format!(
            "Fold these into round {next}, the one you draw now, and report each variant again with --round {next}."
        ),
        None => {
            // A round made by notes draws the variants still in the bar; a dismissed one isn't redrawn.
            let kept: Vec<&str> = (last.variants.iter())
                .filter(|v| !v.dismissed)
                .map(|v| v.letter.as_str())
                .collect();
            format!(
                "Draw round {next}: change {} as asked, and report each again with --round {next}.",
                kept.join(" and ")
            )
        }
    }
}
