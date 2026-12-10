//! A worker's receipt: what it runs on, in a line [D3018].

use super::*;

/// The receipt [D3018]: "Write code → ‹model› · High · Work (5-hour 40%, resets 15:10)", from
/// the start's snapshot in `ran`; once the reset has passed, without it, or "Usage limit" for a
/// window that was at its limit [D379]; the account alone with no quota known (proposed). One
/// from before jobs names its row.
pub(crate) fn receipt(ran: &Value) -> Option<String> {
    ran.get("label")?;
    let job = (ran["job"].as_str().map(String::from)).or(ran["row"].as_str().map(capital));
    let model = ran["name"].as_str().or(ran["model"].as_str())?;
    // A retry's: "Retry 1 of 2 → Write code: fake · High (tests failed)" [D2037] (proposed).
    let mut text = match (ran["retry"].as_str(), job) {
        (Some(t), Some(r)) => format!("{t} → {r}: {model}"),
        (None, Some(r)) => format!("{r} → {model}"),
        (Some(t), None) => format!("{t} → {model}"),
        (None, None) => model.to_string(),
    };
    if let Some(e) = ran["effort"].as_str() {
        text += &format!(" · {}", level(e));
    }
    if let Some(f) = ran["failed"].as_str() {
        text += &format!(" ({f})");
    }
    let q = &ran["quota"];
    let passed = q["resets"].as_u64().is_some_and(|at| at <= log::now_ms());
    let quota = match (q["used"].as_u64(), passed) {
        (None, _) => String::new(),
        (Some(u), true) if u >= 100 => " (Usage limit)".into(),
        (Some(u), true) => format!(" ({} {u}%)", str_of(q, "name")),
        (Some(u), false) => match q["resets"].as_u64() {
            Some(at) => format!(" ({} {u}%, resets {})", str_of(q, "name"), clock(at)),
            None => format!(" ({} {u}%)", str_of(q, "name")),
        },
    };
    if let Some(l) = ran["label"].as_str().filter(|l| !l.is_empty()) {
        text += &format!(" · {l}{quota}");
    }
    for note in [&ran["capped"], &ran["note"]] {
        if let Some(n) = note.as_str() {
            text += &format!("; {n}");
        }
    }
    Some(text)
}

/// A receipt for an agent: without its account's email, its quota and notes kept, as the agent's
/// context goes to its provider [D46].
pub(crate) fn no_email(receipt: &str) -> String {
    let part = |p: &str| {
        p.split(' ')
            .filter(|w| !w.contains('@'))
            .collect::<Vec<_>>()
            .join(" ")
    };
    (receipt.split(" · ").map(part))
        .filter(|p| !p.trim().is_empty())
        .collect::<Vec<_>>()
        .join(" · ")
}

/// `label` on an already-loaded `accounts.json` and `usage.json`.
pub(crate) fn label_in(data: &Path, v: &Value, u: &Value, agent: &str, id: &str) -> String {
    if adapters::get(agent).is_none_or(|a| a.accounts().is_none()) {
        return String::new();
    }
    match (
        crate::accounts::start::named_in(data, v, u, agent, id),
        id.is_empty(),
    ) {
        (Some(name), _) => name,
        (None, true) => "This computer's login".into(),
        (None, false) => "Another account".into(),
    }
}

/// An account as Providers names it, for the receipt [D24]: its name, else which login it is.
pub(crate) fn label(data: &Path, v: &Value, agent: &str, id: &str) -> String {
    label_in(data, v, &usage::load(data), agent, id)
}

const SAME_BRIEF: &str = "You are of the same company as its author, so you may share its blind spots: trust none of its reasoning, and check each claim against the code yourself.";

/// A review's brief, told when its reviewer is of its author's company [D40].
pub(crate) fn brief_of(ran: &Value, brief: &str) -> String {
    // A retry's brief is its first one's: it says so only while this pick is of that company.
    let brief = brief.strip_suffix(SAME_BRIEF).map_or(brief, str::trim_end);
    match ran["same_company"] == true {
        true => format!("{brief}\n\n{SAME_BRIEF}"),
        false => brief.into(),
    }
}
