//! A session's team from the phone [phone-polish D66]: the desktop's strip actions on its workers
//! (`workers <parent> stop [<wid>…]`, `pause|resume <wid>…`, `land|reset|retry <wid>`) and a waiting peer
//! message sent now (`peers <session> send <mid>`). Each a tap, unsigned as a session's own Stop
//! and Resume are; each named worker one the device lists under that parent, which the CLI checks
//! again against its own records.

use super::allow::{Ctx, Fail, REFUSED, plain};
use super::fresh::Need;

pub(super) fn row(cx: &Ctx, args: &[String]) -> Result<Option<Need>, Fail> {
    let a = |i: usize| args.get(i).map(String::as_str).ok_or(REFUSED);
    let lead = a(1)?;
    cx.visible(lead)?;
    match (a(0)?, a(2)?, args.len()) {
        // None named: the CLI stops those still working, as the strip's Stop all.
        ("workers", "stop", _) => args[3..].iter().try_for_each(|w| under(cx, w, lead)),
        ("workers", "pause" | "resume", 4..) => {
            args[3..].iter().try_for_each(|w| under(cx, w, lead))
        }
        ("workers", "land" | "reset" | "retry", 4) => under(cx, a(3)?, lead),
        ("peers", "send", 4) => plain(a(3)?),
        _ => Err(REFUSED),
    }?;
    Ok(None)
}

/// A worker of `lead`'s, its own or further down its tree: up its visible parents to `lead`.
fn under(cx: &Ctx, worker: &str, lead: &str) -> Result<(), Fail> {
    let mut row = cx.visible(worker)?;
    // A tree's depth is bounded; a loop in bad rows ends here too.
    for _ in 0..64 {
        let parent = row["worker"]["parent"].as_str().ok_or(REFUSED)?;
        if parent == lead {
            return Ok(());
        }
        row = cx.visible(parent)?;
    }
    Err(REFUSED)
}
