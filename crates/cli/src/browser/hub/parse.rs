//! Command-line parsing for `brigadier browser <action> ...`.

use crate::agent::form::taught;
use crate::agent::refuse;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// The checked words of an agent's call: its action, the words after it, and its flags.
pub(super) struct Words<'a> {
    pub(super) action: &'a str,
    pub(super) rest: Vec<&'a str>,
    pub(super) values: HashMap<&'a str, &'a str>,
    pub(super) flags: HashSet<&'a str>,
}

const VALUES: [&str; 25] = [
    "--tab",
    "--go",
    "--since",
    "--kinds",
    "--types",
    "--asks",
    "--ref",
    "--role",
    "--text",
    "--gone",
    "--ms",
    "--mins",
    "--credential",
    "--field",
    "--kind",
    "--origin",
    "--label",
    "--subprofile",
    "--profile",
    "--viewports",
    "--settle",
    "--timeout",
    "--with",
    "--answer",
    "--in",
];

// Every tab stays after the turn now; --keep is still taken, as briefs and scripts pass it [D901].
const FLAGS: [&str; 12] = [
    "--keep",
    "--new",
    "--dev-url",
    "--submit",
    "--json",
    "--help",
    "--confirm",
    "--full",
    "--all",
    "--double",
    "--right",
    "--wait",
];

pub(super) fn words(args: &[String]) -> Result<Words<'_>, Value> {
    let mut w = Words {
        action: args.get(1).map_or("help", String::as_str),
        rest: vec![],
        values: HashMap::new(),
        flags: HashSet::new(),
    };
    let wrong = |why: &str| refuse(&taught(why, super::HELP, args));
    let mut it = args.iter().skip(2).map(String::as_str);
    while let Some(a) = it.next() {
        if VALUES.contains(&a) {
            let v = it
                .next()
                .ok_or_else(|| wrong(&format!("{a} needs a value.")))?;
            w.values.insert(a, v);
        } else if FLAGS.contains(&a) {
            w.flags.insert(a);
        } else if a.starts_with("--") && w.rest.is_empty() {
            return Err(wrong(&format!("`brigadier browser` doesn't take `{a}`.")));
        } else {
            w.rest.push(a);
        }
    }
    Ok(w)
}
