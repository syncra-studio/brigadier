//! The user's own rules for a server's tool, as the calling agent's settings have them: each call
//! follows them before it runs, at every level, as the agent itself sees only a shell command.

use super::refuse;
use crate::cards::{Ask, Heard};
use brigadier_core::{self as core, adapters::Say, tool_rules::Caller};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

/// The calls the user said yes to that haven't run yet: each yes is for one. Kept in memory only.
static YES: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

fn yes() -> MutexGuard<'static, BTreeSet<String>> {
    YES.lock().unwrap_or_else(|e| e.into_inner())
}

/// What a `call` hears instead of its answer where a rule forbids it, or asks and has no yes yet;
/// None: it runs.
pub(super) fn held(
    data: &Path,
    me: &str,
    args: &[String],
    all: &[Value],
    here: &dyn Fn() -> bool,
) -> Option<Value> {
    let words = args.iter().skip(1).map(String::as_str);
    let words: Vec<&str> = words.filter(|w| *w != "--json").collect();
    let ["call", server, tool, input @ ..] = words.as_slice() else {
        return None;
    };
    // The call itself refuses one that isn't JSON.
    let input = input
        .first()
        .map_or(Ok(json!({})), |i| serde_json::from_str(i));
    let input: Value = input.ok()?;
    let caller = core::load(data, me).and_then(|spec| Caller::of(data, &spec, server, all));
    let rule = match caller {
        Ok(c) => c.rule(tool, &input)?,
        Err(e) => {
            return Some(refuse(&format!(
                "Your rules for {server} couldn't be read, so {tool} wasn't run: {e}"
            )));
        }
    };
    let text = &rule.text;
    match rule.say {
        Say::Allow => return None,
        Say::Deny => {
            return Some(refuse(&format!(
                "The user's own rule `{text}` forbids {server}'s {tool}, so it wasn't run; don't reach it another way."
            )));
        }
        Say::Ask => {}
    }
    let key = json!(["tool", me, server, tool, input]).to_string();
    let took = || yes().remove(&key).then_some(());
    if took().is_some() {
        return None;
    }
    let sends = match input.as_object().is_some_and(|i| i.is_empty()) {
        true => Value::Null,
        false => serde_json::to_string_pretty(&input).ok().into(),
    };
    let ask = Ask {
        event: "tool",
        key: key.clone(),
        about: Value::Null,
        question: &format!(
            "Your own rule \u{201c}{text}\u{201d} asks first. Use {server}'s {tool}?"
        ),
        request: json!({"action": "other", "input": sends}),
        then: "on a yes, make this same call again.",
        within: None,
        keep: {
            let (key, what) = (key.clone(), format!("{server}'s {tool}"));
            Box::new(move |a, _| match a.allow {
                true => {
                    yes().insert(key.clone());
                    let who = a.who();
                    format!(
                        "{who} said yes to {what}, for this one call. Make the same call again now."
                    )
                }
                false => no(a, &what),
            })
        },
    };
    match crate::cards::ask(data, me, ask, &took, here) {
        Err(e) => Some(refuse(&e)),
        Ok(Heard::Over(())) => None,
        Ok(Heard::Said(a)) if a.allow => match took() {
            Some(()) => None,
            None => Some(refuse(&format!(
                "The yes was for one call of {server}'s {tool}, and the same call made beside this one used it, so this one wasn't run."
            ))),
        },
        Ok(Heard::Said(a)) => Some(refuse(&no(&a, &format!("{server}'s {tool}")))),
        Ok(Heard::Waiting(text)) => Some(text),
        Ok(Heard::Gone) => Some(refuse("Stopped.")),
    }
}

fn no(a: &crate::cards::Answer, what: &str) -> String {
    format!(
        "{}. {what} wasn't run; don't reach it another way.",
        a.denied()
    )
}
