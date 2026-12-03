//! `run` (proposed): a few actions in one call, one round trip. It stops at the first that fails
//! and answers each step's line, then one diff for the whole run.

use super::diff::{Seen, baseline, changes};
#[cfg(not(windows))]
use super::window::shows;
use super::{SESSIONS, Words, asks, holder, lock, refuse, verb, words};
use serde_json::Value;
use std::path::{Path, PathBuf};

const STEPS: [&str; 8] = [
    "click", "type", "key", "scroll", "menu", "drag", "pick", "wait",
];
const MOST: usize = 32;

pub(super) fn run(
    data: &Path,
    me: &str,
    w: &Words,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    let steps: Vec<Vec<String>> = w.rest.iter().map(|s| split(s)).collect();
    let verbs: Vec<&str> = steps
        .iter()
        .map(|s| s.first().map_or("", String::as_str))
        .collect();
    if steps.is_empty() || steps.len() > MOST || verbs.iter().any(|v| !STEPS.contains(v)) {
        return Err(refuse(
            "Give 1 to 32 steps, each in quotes: brigadier computer run 'click \"Settings\"' 'type 5 \"hello\" --submit' 'wait \"hello\"'. A step is click, type, key, scroll, menu, drag, pick or wait.",
        ));
    }
    // Each option once: the check and the step would read different ones.
    if let Some(o) = steps.iter().find_map(|s| twice(s)) {
        return Err(refuse(&format!(
            "Not sent: a step gives {o} twice; give it once."
        )));
    }
    if let Some(v) = steps
        .iter()
        .filter(|s| s[0] == "wait")
        .find_map(|s| bad_for(s))
    {
        return Err(refuse(&format!(
            "Not sent: a wait's --for takes seconds, more than 0 and at most 100, as --for 20, not {v}."
        )));
    }
    // One deadline covers its wait in line and its steps; what was done by then comes back.
    let began = std::time::Instant::now();
    let until = began + std::time::Duration::from_secs(100);
    let was = lock(&SESSIONS).get(me).cloned().unwrap_or_default();
    // The whole run has the computer, its steps one after another [D907].
    let what = holder::doing(&was, format!("run of {} steps", steps.len()));
    // Its wait in line ends at the run's own deadline.
    super::engine::UNTIL.set(Some(until));
    let lease = holder::take(data, me, what, rows, here);
    let _lease = match lease {
        Ok(l) => l,
        Err(e) => {
            super::engine::UNTIL.set(None);
            return Err(e);
        }
    };
    // A page the lane read runs on the engine, which looks each step up just before it. Its
    // lane is the one its own calls ahead in line left, so it's chosen once the line is its.
    if lock(&SESSIONS).get(me).is_some_and(super::lane::paged) {
        let done = verb(data, me, w, rows, here);
        super::engine::UNTIL.set(None);
        return done;
    }
    super::engine::UNTIL.set(None);
    holder::deadline(until);
    // Its own calls ahead of it in line may have read another window meanwhile.
    let mut s = lock(&SESSIONS).get(me).cloned().unwrap_or_default();
    if s.pid != 0 {
        asks::gate(data, me, s.pid, rows, here)?;
    }
    // A native sheet over a page is why its read went this way: it is answered first.
    if verbs.iter().any(|v| ["pick", "wait"].contains(v)) {
        let found = (s.window != 0)
            .then(|| {
                super::call(
                    data,
                    "get_window_state",
                    super::window::state_args(&s, me),
                    here,
                )
                .ok()
            })
            .flatten();
        return Err(refuse(&match found.as_ref().and_then(super::page::sheet) {
            Some((cover, _)) => {
                // Its numbers are this read's now, as a read's would be.
                super::window::learn(&mut s, found.as_ref().unwrap_or(&Value::Null));
                lock(&SESSIONS).insert(me.to_string(), s);
                format!("Not sent: {cover}")
            }
            None => PAGELESS.into(),
        }));
    }
    // A page the lane read is read again at the end, in its own numbers; it needs no baseline.
    if s.window != 0 && !s.snapshot.is_empty() && !super::lane::paged(&s) {
        baseline(data, &mut s, here);
        lock(&SESSIONS).insert(me.to_string(), s);
    }
    batch(me, true);
    super::calls::run(brigadier_core::session_dir(data, me).join("computer"), true);
    let mut lines = vec![];
    #[cfg(not(windows))]
    let mut typed = None;
    for (i, step) in steps.iter().enumerate() {
        // Stop ends a run between steps: the one under way goes on to its end.
        if !here() {
            lines.push(format!("Stopped before step {}.", i + 1));
            break;
        }
        if std::time::Instant::now() >= until {
            lines.push(format!(
                "Stopped before step {}: the run's 100 s were up.",
                i + 1
            ));
            break;
        }
        let mut args = vec!["computer".to_string()];
        args.extend(step.iter().cloned());
        // A type step's own text, `type 4 "hello"`, else stdin's.
        let own = (verbs[i] == "type" && step.get(2).is_some_and(|t| !t.starts_with("--")))
            .then(|| args.remove(3));
        if let (Some(text), "type") = (
            own.as_deref().or(w.values.get("--stdin").copied()),
            verbs[i],
        ) {
            args.extend(["--stdin".into(), text.to_string()]);
            #[cfg(not(windows))]
            {
                typed = step
                    .get(1)
                    .and_then(|n| n.trim_matches(['[', ']']).parse::<u64>().ok())
                    .zip(Some(text.to_string()));
            }
        }
        // A step's calls take what is left of the deadline; Stop waits for the step's end.
        let left = || std::time::Instant::now() < until;
        let done = words(&args).and_then(|sw| verb(data, me, &sw, rows, &left));
        match done {
            Ok(text) => lines.push(text.lines().next().unwrap_or("").to_string()),
            Err(e) => {
                // A card's wait answers in `text`: the user is asked, nothing was done.
                let why = (e["error"].as_str())
                    .or(e["text"].as_str())
                    .unwrap_or("it failed");
                lines.push(format!("Step {} stopped the run: {why}", i + 1));
                break;
            }
        }
    }
    batch(me, false);
    // Its end's read is the run's too: the run's spent line is written after it.
    let end = |text: String| {
        super::calls::run(PathBuf::new(), false);
        Ok(text)
    };
    let mut s = lock(&SESSIONS).get(me).cloned().unwrap_or_default();
    // A level lowered meanwhile and a no: nothing of the app is read.
    if s.window == 0 || s.snapshot.is_empty() || asks::shut(data, me, s.pid) {
        return end(lines.join("\n"));
    }
    let (seen, diff) = changes(data, me, &mut s, here);
    let verdict: String = match seen {
        Seen::No => "No change seen. Read again, or try another way.".into(),
        Seen::Unsure => "Sent; I can't tell what it changed.".into(),
        Seen::Yes => "Change observed.".into(),
    };
    #[cfg(not(windows))]
    let verdict = match typed {
        Some((n, text)) if shows(&s, n, &text) => format!("Done: [{n}] reads the text back."),
        _ => verdict,
    };
    lock(&SESSIONS).insert(me.to_string(), s);
    end(format!(
        "{}\n{verdict}\n{diff}\n({}; {} ms in all.)",
        lines.join("\n"),
        super::calls::spent(),
        began.elapsed().as_millis()
    ))
}

/// Marks `me`'s actions as steps of a run: each is sent, and the run reads once at its end.
fn batch(me: &str, on: bool) {
    lock(&SESSIONS).entry(me.to_string()).or_default().batch = on;
}

/// One verb given alone, as the step a run would have: its words, flags and `--pages`.
pub(super) fn alone(w: &super::Words) -> Vec<String> {
    let pages = w.values.get("--pages").map(|p| ["--pages", p]);
    (std::iter::once(&w.verb).chain(&w.rest))
        .chain(w.flags.iter().filter(|f| **f != "--json"))
        .chain(pages.iter().flatten())
        .map(|t| t.to_string())
        .collect()
}

/// A step's words, split on spaces outside quotes: menu "File > Save As…".
pub fn split(step: &str) -> Vec<String> {
    let (mut out, mut word, mut quote) = (vec![], String::new(), None);
    for c in step.chars() {
        match (c, quote) {
            ('"' | '\'', None) => quote = Some(c),
            (c, Some(q)) if c == q => quote = None,
            (' ', None) => out.extend((!word.is_empty()).then(|| std::mem::take(&mut word))),
            _ => word.push(c),
        }
    }
    out.extend((!word.is_empty()).then_some(word));
    out
}

/// An option a step gives more than once.
fn twice(step: &[String]) -> Option<&String> {
    (step.iter().enumerate())
        .find_map(|(i, w)| (w.starts_with("--") && step[..i].contains(w)).then_some(w))
}

/// A wait step's `--for` that isn't a number of seconds in (0, 100], in words.
fn bad_for(step: &[String]) -> Option<String> {
    let at = step.iter().position(|w| w == "--for")?;
    let Some(v) = step.get(at + 1) else {
        return Some("nothing".into());
    };
    let ok = v.parse::<f64>().is_ok_and(|s| s > 0.0 && s <= 100.0);
    (!ok).then(|| format!("\"{v}\""))
}

/// A run's pick or wait where no page is bound.
const PAGELESS: &str = "Not sent: pick and wait are steps on a page Brigadier reads in the background (an Electron app started with --remote-debugging-port=0). Here, read after the run.";

#[cfg(test)]
mod tests {
    #[test]
    fn a_wait_takes_seconds_in_0_to_100() {
        let bad = |s: &str| super::bad_for(&super::split(s));
        assert_eq!(bad("wait \"x\" --for 20"), None);
        assert_eq!(bad("wait \"x\""), None);
        let twice = |s: &str| super::twice(&super::split(s)).cloned();
        assert_eq!(
            twice("wait \"x\" --for 1 --for NaN").as_deref(),
            Some("--for")
        );
        assert_eq!(twice("type 3 \"a\" --submit"), None);
        for v in ["banana", "NaN", "-1", "0", "101", "inf"] {
            assert!(bad(&format!("wait \"x\" --for {v}")).is_some(), "{v}");
        }
        assert_eq!(bad("wait \"x\" --for").as_deref(), Some("nothing"));
    }

    #[test]
    fn a_scroll_alone_keeps_its_pages() {
        let args: Vec<String> = ["computer", "scroll", "3", "down", "--pages", "3", "--json"]
            .map(String::from)
            .into();
        let w = super::super::words(&args).unwrap();
        assert_eq!(super::alone(&w), ["scroll", "3", "down", "--pages", "3"]);
    }
}
