//! The summary turns old logs hold: before 0.2.0 a conversation wrote one of origin `"summary"`
//! before its renewal. None is written now.

/// The turn the held renewal serves, as the fold had it when the summary input came: its cause,
/// its guard count. None with no renewal held, or when a later turn or rewind moved past it.
pub fn served(f: &crate::fold::Fold) -> Option<serde_json::Value> {
    let r = f.renewing.as_ref()?;
    let turn = r["turn"].as_str()?;
    let active = match &f.turn {
        Some(t) => t.id == turn,
        None => f.last.as_ref().is_some_and(|l| l["id"] == turn),
    };
    Some(r["last"].clone()).filter(|l| active && !l.is_null())
}
