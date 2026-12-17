//! `type`'s proof: the field it went to reads the text back.

use super::fresh;
use crate::sim::screen::{self, Armed, El, OWNER, Screen};
use crate::sim::simctl::Device;
use crate::sim::verbs::Words;
use std::path::Path;
use std::time::Duration;

/// `Done:` once the field reads the text back: the one the tap landed in, else the focused one.
#[allow(clippy::too_many_arguments)]
pub(super) fn typed(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    (from, before): (&Screen, &Screen),
    field: Option<u32>,
    was: Option<String>,
    text: &str,
    w: &Words,
    armed: Armed,
) -> Result<String, String> {
    let secure = |e: &El| e.role == "SecureTextField";
    let was = was.unwrap_or_default();
    let had = was.chars().count();
    // The field as read now: its ref, else (Android narrows it for its clear button, and the ref
    // goes) the focused field with its id.
    let start = field.and_then(|n| before.get(n));
    let now_field = |s: &Screen| {
        let n = field?;
        s.get(n).map(|_| n).or_else(|| {
            let (f, e) = s.items.iter().find(|(_, e)| e.focused() && e.field())?;
            let it = start?;
            // With no id, the same kind of field with the same label where it was.
            let [x, y, w, h] = it.frame;
            let [cx, cy] = [e.frame[0] + e.frame[2] / 2.0, e.frame[1] + e.frame[3] / 2.0];
            let same = match it.id.is_empty() {
                false => it.id == e.id,
                true => {
                    (&it.role, &it.label) == (&e.role, &e.label)
                        && (x..=x + w).contains(&cx)
                        && (y..=y + h).contains(&cy)
                }
            };
            same.then_some(*f)
        })
    };
    let holds = |s: &Screen| {
        now_field(s).and_then(|n| s.get(n)).is_some_and(|e| {
            e.value != was
                && match secure(e) {
                    true => e.value.chars().count() >= had + text.chars().count(),
                    false => e.value.contains(text),
                }
        })
    };
    let most = Duration::from_secs(3);
    let now = screen::settled(data, here, me, d, most, armed, Some(&holds));
    let changed = screen::changes(data, here, d, before, &now);
    let changed = if w.batch && changed != screen::PICTURE {
        ""
    } else {
        &changed
    };
    let shown = if now_field(&now).and_then(|n| now.get(n)).is_some_and(secure) {
        "the text".to_string()
    } else {
        format!("\"{text}\"")
    };
    if now.owner {
        return Ok(format!("Sent: typed {shown}, {OWNER}. {changed}"));
    }
    if let Some(sent) = now.blind(&format!("typed {shown}")) {
        return Ok(sent);
    }
    if holds(&now) && !now.settled {
        return Ok(format!(
            "Sent: typed {shown}, and the field holds it, but the screen didn't settle in 3 s, so it may still change. {changed}"
        ));
    }
    match (holds(&now), w.get("--expect")) {
        (true, None) => Ok(format!(
            "Done: typed {shown}; the field holds it. {changed}"
        )),
        (true, Some(t)) if from.unread.is_some() && now.items.iter().any(|(_, e)| e.says(t)) => {
            Ok(format!(
                "Sent: typed {shown}, and the field holds it; \"{t}\" is on the screen, but may have been there before. {changed}"
            ))
        }
        (true, Some(t)) if fresh(Some(from), &now, t) => Ok(format!(
            "Done: typed {shown}; \"{t}\" is on the screen. {changed}"
        )),
        (true, Some(t)) => Ok(format!(
            "Sent: typed {shown}, and the field holds it, but \"{t}\" didn't appear (new or changed). {changed}"
        )),
        (false, _) if field.is_none() => Ok(format!(
            "Sent: typed {shown}, but no focused field was read to check it (aim it: type <field> \"text\"). {changed}"
        )),
        (false, _) => Ok(format!(
            "Sent: typed {shown}, but the field doesn't read it back. {changed}"
        )),
    }
}
