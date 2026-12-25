//! `brigadier browser run`: a few actions on one page in one call, a form filled in one go. Each
//! step is the command it would be alone, with its card and its wait for the user; the run stops at
//! a step the user must answer, a tab they took over, a new page or an error, then says what each
//! step did and what the page changed in all.

use super::parse::words;
use super::{HUB, asks, lock, text};
use crate::agent::{cap, refuse};
use brigadier_core as core;
use serde_json::{Value, json};
use std::path::Path;
use std::time::{Duration, Instant};

const STEPS: [&str; 9] = [
    "click", "type", "select", "press", "hover", "scroll", "drag", "upload", "wait",
];
const MOST: usize = 20;
/// No step begins later than this, and one under way ends by the second: agents' shells stop a
/// command at two minutes.
const BEGIN: Duration = Duration::from_secs(60);
const END: Duration = Duration::from_secs(110);

pub(super) fn run(data: &Path, me: &str, args: &[String], here: &dyn Fn() -> bool) -> Value {
    let w = match words(args) {
        Ok(w) => w,
        Err(e) => return e,
    };
    if !w.flags.is_empty() || w.values.keys().any(|k| *k != "--tab") {
        return refuse(
            "`brigadier browser run` takes only --tab itself: put a step's options inside its quotes.",
        );
    }
    if w.rest.is_empty() || w.rest.len() > MOST {
        return refuse(
            "Give 1 to 20 steps, each in quotes: brigadier browser run 'type e5 \"Ada\"' 'select e8 \"Spanish\"' 'click e9'. A step is click, type, select, press, hover, scroll, drag, upload or wait.",
        );
    }
    let tab = match super::tab_of(&w, me) {
        Ok(tab) => tab,
        Err(e) => return e,
    };
    // Every step is read before the first is sent: a slip in the last leaves no half-filled form.
    let owner = super::owner(data, me);
    let level = match core::load(data, me) {
        Ok(s) => s.level.unwrap_or("ask".into()),
        Err(e) => return refuse(&e.to_string()),
    };
    let mut steps = vec![];
    for (i, step) in w.rest.iter().enumerate() {
        match checked(step, &tab, me, &owner, &level) {
            Ok(args) => steps.push(args),
            Err(why) => return refuse(&format!("Nothing was done: step {}: {why}", i + 1)),
        }
    }
    let read = || {
        let key = (me.to_string(), tab.clone());
        (lock(&HUB.reads).get(&key)).map(|(generation, text, _)| (*generation, text.clone()))
    };
    // Refs mean only what the agent read: a read made here would give the steps' refs to other controls.
    let Some((on, before)) = read() else {
        return refuse(&format!(
            "Nothing was done: you haven't read {tab} this turn, or not since it stopped for the user. `snapshot` it, then run with the refs that shows."
        ));
    };
    // The steps' own answers aren't passed on, so what came on screen in them is still new at the end.
    let had = text::given(me, &tab).unwrap_or_default();
    let began = Instant::now();
    let root = tab.split('/').next().unwrap_or(&tab);
    // A step waits no longer once the user took the tab over: what they do there may change the rest.
    let left = || here() && began.elapsed() < END && !super::paused(root);
    let (mut lines, mut whole, mut done) = (vec![], None, 0);
    for (i, args) in steps.iter().enumerate() {
        let n = i + 1;
        let stopped = if super::paused(root) {
            Some("the user has the tab now. Go on once they hand it back.")
        } else if !here() {
            Some("the call ended.")
        } else if began.elapsed() >= BEGIN {
            Some("the run's 60 s were up.")
        } else {
            None
        };
        if let Some(why) = stopped {
            lines.push(format!("Stopped before step {n}: {why}"));
            break;
        }
        // A step that went through leaves its own verb here; one that waits on a card, or got a no,
        // answers in plain words and leaves this.
        lock(&HUB.last_action).insert(me.to_string(), "run".into());
        let reply = super::agent(data, me, args, &left);
        let said = (reply["error"].as_str().or(reply["text"].as_str())).unwrap_or("it failed.");
        let went = lock(&HUB.last_action).get(me).is_some_and(|a| a != "run");
        if reply["ok"] != true || !went {
            lines.push(format!("Step {n} stopped the run: {said}"));
            break;
        }
        let another = read().is_none_or(|(generation, _)| generation != on)
            || lock(&HUB.tabs).get(me) != Some(&tab);
        // The words it waited for never came, or never went (agent-extras.ts's `waited`): the steps
        // after counted on that.
        if args[1] == "wait" && said.starts_with("(Waited ") {
            let why = said.lines().next().unwrap_or_default();
            lines.push(format!("Step {n} stopped the run: {why}"));
            whole = another.then(|| said.to_string());
            break;
        }
        done = n;
        let name = args[1..args.len() - 2].iter().take(2).cloned();
        let name = name.collect::<Vec<_>>().join(" ");
        // A new page, or a sign-in the tab was let go for: refs of the steps after are of the old.
        if another {
            lines.push(format!(
                "{n}. {name}: done. The page is another now, so the run ends here."
            ));
            whole = Some(said.to_string());
            break;
        }
        // What came before the page: that the user was asked, what a box said, what an upload did.
        let head = format!("{tab} · ");
        let page = said.lines().position(|l| l.starts_with(&head));
        let notes: Vec<&str> = said.lines().take(page.unwrap_or(0)).collect();
        let line = format!("{n}. {name}: done. {}", notes.join(" "));
        lines.push(line.trim_end().into());
    }
    match steps.len() - done {
        0 => {}
        1 => lines.push(format!(
            "Step {} wasn't done: when it can go on, send only that.",
            steps.len()
        )),
        _ => lines.push(format!(
            "Steps {} to {} weren't done: when it can go on, send only those.",
            done + 1,
            steps.len()
        )),
    }
    let page = match (whole, read()) {
        (Some(whole), _) => whole,
        (_, Some((_, after))) if done > 0 || before != after => {
            text::since(me, &tab, (&before, had), &after, false)
        }
        _ => String::new(),
    };
    // The page alone is cut: the steps' lines always come whole.
    let said = format!("{}\n\n{}", lines.join("\n"), cap(&page));
    json!({"ok": true, "text": said.trim_end()})
}

/// A step's words as the call it would be alone on `tab`, else why it can't be one.
fn checked(
    step: &str,
    tab: &str,
    me: &str,
    owner: &str,
    level: &str,
) -> Result<Vec<String>, String> {
    let why = |e: Value| {
        e["error"]
            .as_str()
            .unwrap_or("it can't be read.")
            .to_string()
    };
    let mut args = vec!["browser".to_string()];
    args.extend(split(step).ok_or(format!("a quote isn't closed in {step}"))?);
    let w = words(&args).map_err(why)?;
    if !STEPS.contains(&w.action) {
        return Err(format!(
            "{:?} isn't a step: a step is click, type, select, press, hover, scroll, drag, upload or wait.",
            w.action
        ));
    }
    if let Some(no) = ["--json", "--help"].iter().find(|f| w.flags.contains(*f)) {
        return Err(format!("a step takes no {no}."));
    }
    if w.values.contains_key("--tab") {
        return Err("a run is on one tab: give --tab to the run itself.".into());
    }
    args.extend(["--tab".into(), tab.into()]);
    asks::op(&words(&args).map_err(why)?, me, owner, level).map_err(why)?;
    Ok(args)
}

/// A step's words, split at spaces outside quotes; "" is an empty word, which clears a field, and
/// \" a quote inside double ones. None when a quote isn't closed.
fn split(step: &str) -> Option<Vec<String>> {
    let (mut out, mut word, mut quote) = (vec![], None::<String>, None);
    let mut it = step.chars().peekable();
    while let Some(c) = it.next() {
        match (c, quote) {
            ('"' | '\'', None) => {
                quote = Some(c);
                word.get_or_insert_default();
            }
            (c, Some(q)) if c == q => quote = None,
            ('\\', Some('"')) if matches!(it.peek(), Some('"' | '\\')) => {
                word.get_or_insert_default().extend(it.next());
            }
            (c, None) if c.is_whitespace() => out.extend(word.take()),
            (c, _) => word.get_or_insert_default().push(c),
        }
    }
    out.extend(word);
    quote.is_none().then_some(out)
}
