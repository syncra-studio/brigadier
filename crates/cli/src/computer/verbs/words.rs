//! An agent's `brigadier computer …` as words: its verb, its other words, its options' values and its flags.
use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::agent::refuse;

pub(super) struct Words<'a> {
    pub(super) verb: &'a str,
    pub(super) rest: Vec<&'a str>,
    pub(super) values: HashMap<&'a str, &'a str>,
    pub(super) flags: HashSet<&'a str>,
}

pub(super) fn words(args: &[String]) -> Result<Words<'_>, Value> {
    let mut w = Words {
        verb: args.get(1).map_or("help", String::as_str),
        rest: vec![],
        values: HashMap::new(),
        flags: HashSet::new(),
    };
    let mut it = args.iter().skip(2).map(String::as_str);
    while let Some(a) = it.next() {
        match a {
            "--window" | "--query" | "--pages" | "--stdin" | "--at" | "--region" | "--asked" => {
                let v = it
                    .next()
                    .ok_or_else(|| refuse(&format!("{a} needs a value.")))?;
                w.values.insert(a, v);
            }
            "--full" | "--menus" | "--double" | "--right" | "--submit" | "--json" | "--help" => {
                w.flags.insert(a);
            }
            _ if a.starts_with("--") => {
                return Err(refuse(&format!(
                    "`{a}` isn't an option of `brigadier computer {}`. `brigadier computer --help` lists them.",
                    w.verb
                )));
            }
            _ => w.rest.push(a),
        }
    }
    Ok(w)
}

impl Words<'_> {
    /// Whether the call asks for the help: its verb or a flag, never a value that reads `--help`.
    pub(super) fn help(&self) -> bool {
        ["help", "--help"].contains(&self.verb) || self.flags.contains("--help")
    }
}

/// Whether `args` ask for the help, read as the help is given.
pub(in crate::computer) fn asks_help(args: &[String]) -> bool {
    words(args).is_ok_and(|w| w.help())
}
