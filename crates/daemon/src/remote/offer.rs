//! A setup or suggestion card's button from the phone, always signed afresh. It accepts what the
//! phone may already change; a sign-in, a download, a permission, a schedule or another
//! phone stays the computer's. It may put any setup card up, as that changes nothing by itself.

use super::allow::{Ctx, Fail, REFUSED, plain};
use super::fresh::{self, Need};
use serde_json::{Map, Value};

const HERE: &str = "Do this one on your computer";

pub(super) fn row(cx: &Ctx, args: &[String]) -> Result<Option<Need>, Fail> {
    let a = |i: usize| args.get(i).map(String::as_str).ok_or(REFUSED);
    let (chat, id) = (a(1)?, a(2)?);
    cx.visible(chat)?;
    plain(id)?;
    // `offer <session> raise <feature> [target]`.
    if id == "raise" {
        let setup = brigadier_core::offer::find(a(3)?).is_some_and(|f| f.setup);
        if !setup || args.len() > 5 || (args.len() == 5 && super::allow::words(a(4)?).is_err()) {
            return Err(REFUSED);
        }
        return Ok(fresh::signed(args));
    }
    match (a(3)?, args.len()) {
        ("decline" | "cancel", 4) => return Ok(fresh::signed(args)),
        ("retry" | "undo", 4) => {}
        ("accept", 6) if a(4)? == "--fields" => {
            serde_json::from_str::<Map<String, Value>>(a(5)?).map_err(|_| REFUSED)?;
        }
        ("accept", 4) => {}
        _ => return Err(REFUSED),
    }
    let dir = brigadier_core::session_dir(cx.data, chat);
    let fold = brigadier_core::fold(&dir, true).map_err(|_| REFUSED)?.fold;
    let card = fold.offers.get(id).ok_or(REFUSED)?;
    match card["offer"]["feature"].as_str().ok_or(REFUSED)? {
        "awake" | "browser" | "browser-links" | "browser-local" | "connectors" => {
            Ok(fresh::power("settings", args))
        }
        "overnight" => Ok(fresh::power("overnight", args)),
        "pin" | "folder" => Ok(fresh::signed(args)),
        // Only while no link is in its folder, as the phone's own note writes.
        "note" => {
            brigadier::own_notes(cx.data, chat, &[]).ok_or(REFUSED)?;
            Ok(fresh::signed(args))
        }
        _ => Err(HERE),
    }
}
