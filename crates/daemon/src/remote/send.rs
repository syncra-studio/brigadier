//! The flags a message to an agent may carry from the phone (remote design §4.1 "Acting"): `send`'s,
//! `queue add`'s and a kept draft's `draft adopt`, and the fields the first two share.

use super::allow::{Ctx, Fail, Flags, REFUSED, ids, json_of, number, plain};
use super::paths::parts;

pub(super) const SEND: [(&str, bool); 9] = [
    ("--cid", true),
    ("--edited", true),
    ("--parts", true),
    ("--steer", false),
    ("--chips", true),
    ("--retry-of", true),
    ("--draft", true),
    ("--draft-rev", true),
    ("--from", true),
];
pub(super) const QUEUE_ADD: [(&str, bool); 9] = [
    ("--shell", false),
    ("--edited", false),
    ("--qid", true),
    ("--at", true),
    ("--parts", true),
    ("--chips", true),
    ("--draft", true),
    ("--draft-rev", true),
    ("--to", true),
];
pub(super) const ADOPT: [(&str, bool); 4] = [
    ("--kind", true),
    ("--op", true),
    ("--draft", true),
    ("--draft-rev", true),
];

/// The fields `send` and `queue add` share; true when its parts name a path outside the project.
pub(super) fn send_flags(cx: &Ctx, session: &str, f: &Flags) -> Result<bool, Fail> {
    let wide = (f.get("--parts").map(|p| parts(cx, Some(session), p)))
        .transpose()?
        .unwrap_or(false);
    f.get("--chips").map(ids).transpose()?;
    f.get("--retry-of").map(plain).transpose()?;
    f.get("--draft").map(json_of).transpose()?;
    f.get("--draft-rev").map(number).transpose()?;
    if f.has("--draft-rev") && !f.has("--draft") {
        return Err(REFUSED);
    }
    Ok(wide)
}
