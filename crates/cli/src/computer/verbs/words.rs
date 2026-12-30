//! An agent's `brigadier computer …` as words: its verb, its other words, its options' values and its flags.
use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::agent::form::taught;
use crate::agent::refuse;

pub(super) struct Words<'a> {
    pub(super) verb: &'a str,
    pub(super) rest: Vec<&'a str>,
    pub(super) values: HashMap<&'a str, &'a str>,
    pub(super) flags: HashSet<&'a str>,
}

pub(super) fn words(args: &[String]) -> Result<Words<'_>, Value> {
    // `--asked "<words>"` may come before the verb.
    let at = if args.get(1).is_some_and(|a| a == "--asked") {
        3
    } else {
        1
    };
    let mut w = Words {
        verb: args.get(at).map_or("", String::as_str),
        rest: vec![],
        values: HashMap::new(),
        flags: HashSet::new(),
    };
    let wrong = |why: &str| refuse(&taught(why, super::HELP, args));
    let before = args.iter().take(at).skip(1);
    let mut it = before.chain(args.iter().skip(at + 1)).map(String::as_str);
    while let Some(a) = it.next() {
        match a {
            "--window" | "--query" | "--pages" | "--stdin" | "--at" | "--region" | "--asked" => {
                let v = it
                    .next()
                    .ok_or_else(|| wrong(&format!("{a} needs a value.")))?;
                w.values.insert(a, v);
            }
            "--full" | "--menus" | "--double" | "--right" | "--submit" | "--json" | "--help" => {
                w.flags.insert(a);
            }
            _ if a.starts_with("--") => {
                let why = format!("`brigadier computer {}` doesn't take `{a}`.", w.verb);
                return Err(wrong(&why));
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

/// Refusal when Computer use is off in Plugins, with its row's `[Install]` or `[Turn on]` fix.
pub(in crate::computer) fn off_refusal(data: &std::path::Path) -> Value {
    let fix = if data.join("computer").exists() {
        "Turn on"
    } else {
        "Install"
    };
    refuse(&format!("{} [{fix}]", super::OFF))
}

/// The refusal where the platform hasn't computer use, or it's off; help stays open.
pub(in crate::computer) fn precheck(data: &std::path::Path, args: &[String]) -> Option<Value> {
    let help = asks_help(&crate::routing::asked::without_asked(args));
    if cfg!(target_os = "linux") && !help {
        return Some(refuse(
            "Computer use isn't on Linux, only on macOS and Windows: use files, the shell or `brigadier browser`.",
        ));
    }
    (!help && !super::super::on(data)).then(|| off_refusal(data))
}
