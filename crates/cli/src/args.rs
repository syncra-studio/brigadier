//! How an app's command is read: its words by place, its options only after its text. `send`,
//! `queue <id> add` and a start's `--text` carry the user's words, which may read as an option [C65].

use serde_json::Value;
use std::io;

/// Word `i` of a command, its name the first.
pub(crate) fn arg(args: &[String], i: usize) -> io::Result<&str> {
    args.get(i)
        .map(String::as_str)
        .ok_or_else(|| io::Error::other(crate::USAGE))
}

/// What follows `send <id> <text>`, `queue <id> add <text>` or `start <id>`.
pub(crate) fn opts(args: &[String]) -> &[String] {
    let n = match args.first().map(String::as_str) {
        Some("queue") => 4,
        Some("start") => 2,
        _ => 3,
    };
    &args[n.min(args.len())..]
}

/// Where `name` is among options `o`, stepping over the words `--text` carries.
fn at(o: &[String], name: &str) -> Option<usize> {
    let mut i = 0;
    while i < o.len() {
        if o[i] == name {
            return Some(i);
        }
        i += if o[i] == "--text" { 2 } else { 1 };
    }
    None
}

/// `name`'s value among options `o`.
pub(crate) fn opt<'a>(o: &'a [String], name: &str) -> Option<&'a str> {
    at(o, name).and_then(|i| o.get(i + 1)).map(String::as_str)
}

/// Whether switch `name` is among options `o`.
pub(crate) fn has_opt(o: &[String], name: &str) -> bool {
    at(o, name).is_some()
}

/// A message's `--parts` among options `o`: the composer's draft as its JSON, chips and files; Null
/// for plain text [D109].
pub(crate) fn parts(o: &[String]) -> io::Result<Value> {
    opt(o, "--parts").map_or(Ok(Value::Null), |p| Ok(serde_json::from_str(p)?))
}
