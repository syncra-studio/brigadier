//! The level a turn may run at, shared by start, send, switches and the session row.

use crate::{Spec, adapters};

/// Ask while held [D166], else the spec's or the agent's most restrictive [D222]. Full never
/// silently becomes a level that asks: an untrusted folder or incompatible agent refuses it.
pub fn level(
    spec: &Spec,
    a: &dyn adapters::Adapter,
    held: bool,
) -> Result<Option<&'static str>, String> {
    if held && spec.level.as_deref() == Some("full") {
        return Err(
            "This folder isn't trusted. Trust it in Project settings before using Full access."
                .into(),
        );
    }
    let levels = a.can().levels;
    match if held {
        Some("ask")
    } else {
        spec.level.as_deref()
    } {
        None => Ok(levels.first().copied()),
        Some(want) => {
            let rank = |l: &str| ["ask", "auto", "full"].iter().position(|o| *o == l);
            levels
                .iter()
                .find(|l| **l == want)
                .or(levels.first().filter(|l| want != "full" && rank(l) < rank(want)))
                .copied()
                .map(Some)
                .ok_or_else(|| match held {
                    true => format!(
                        "This folder isn't trusted, so its chats run under Ask, which {} can't do yet. Trust the folder in Project settings to run it.",
                        a.label()
                    ),
                    false => format!("{} can't run at the {want:?} permission level", a.label()),
                })
        }
    }
}
