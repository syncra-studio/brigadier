//! A few simulator actions in one call: every step still settles and checks its effect, starting
//! from the screen the step before read.

use super::{Words, on_device, screen, words};
use crate::sim::simctl::Device;
use std::path::Path;
use std::time::Duration;

const MOST: usize = 32;
const STEPS: [&str; 8] = [
    "tap", "type", "key", "swipe", "open", "launch", "wait", "alert",
];
const HELP: &str = "Not sent: give 1 to 32 steps, each in quotes: brigadier sim run 'tap e5' 'type \"hello world\"' 'wait \"hello world\"'. A step is tap, type, key, swipe, open, launch, alert or wait.";

pub(super) fn parse(rest: &[&str]) -> Result<Vec<Vec<String>>, String> {
    if rest.is_empty() || rest.len() > MOST {
        return Err(HELP.into());
    }
    rest.iter()
        .map(|step| {
            let step = split(step)?;
            let w = words(&step)?;
            if !STEPS.contains(&w.verb) {
                return Err(HELP.into());
            }
            for (i, (flag, _)) in w.flag.iter().enumerate() {
                if !["--expect", "--ms", "--for", "--app", "--edge"].contains(flag) || w.json {
                    return Err("Not sent: a step takes --expect or --ms, wait's --for, open's --app or swipe's --edge; give --device outside the steps.".into());
                }
                if w.flag[..i].iter().any(|(f, _)| f == flag) {
                    return Err(format!("Not sent: a step gives {flag} twice; give it once."));
                }
            }
            if w.json || (w.verb != "wait" && w.get("--for").is_some()) {
                return Err("Not sent: only wait takes --for; give --json outside the steps.".into());
            }
            if w.get("--app").is_some() && w.verb != "open" {
                return Err("Not sent: only an open step takes --app.".into());
            }
            if w.get("--edge").is_some() && w.verb != "swipe" {
                return Err("Not sent: only a swipe step takes --edge.".into());
            }
            if w.verb == "wait" {
                wait_for(&w)?;
            }
            Ok(step)
        })
        .collect()
}

/// The computer run grammar: spaces outside single or double quotes separate words.
fn split(step: &str) -> Result<Vec<String>, String> {
    let (mut out, mut word, mut quote, mut started) = (vec![], String::new(), None, false);
    for c in step.chars() {
        match (c, quote) {
            ('"' | '\'', None) => {
                quote = Some(c);
                started = true;
            }
            (c, Some(q)) if c == q => quote = None,
            (c, None) if c.is_whitespace() => {
                if started {
                    out.push(std::mem::take(&mut word));
                    started = false;
                }
            }
            _ => {
                word.push(c);
                started = true;
            }
        }
    }
    if quote.is_some() {
        return Err("Not sent: close the quote in each step.".into());
    }
    if started {
        out.push(word);
    }
    Ok(out)
}

fn wait_for(w: &Words) -> Result<Duration, String> {
    if w.rest.len() != 1 || w.rest[0].is_empty() {
        return Err("Not sent: wait takes words to look for, as wait \"hello\" --for 8.".into());
    }
    let secs = w.get("--for").unwrap_or("8").parse::<f64>();
    match secs {
        Ok(s) if s > 0.0 && s <= 100.0 => Ok(Duration::from_secs_f64(s)),
        _ => Err("Not sent: wait's --for takes seconds, more than 0 and at most 100.".into()),
    }
}

pub(super) fn run(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    steps: &[Vec<String>],
) -> Result<String, String> {
    screen::in_run(me, &d.udid, || ran(data, here, me, d, steps))
}

fn ran(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    steps: &[Vec<String>],
) -> Result<String, String> {
    crate::sim::act::wake(data, here, d)?;
    let before = screen::before_any(data, here, me, d, false);
    // Each step starts from the step before's last read (screen::before), unless the owner had
    // the device since (verbs.rs on_device).
    let lines = results(steps, &mut |step| {
        let mut w = words(step)?;
        w.batch = true;
        let owner = crate::sim::live::taken(&d.udid);
        let done = match w.verb {
            "wait" => wait(data, here, me, d, &w, owner)?,
            _ => on_device(data, here, me, d, &w)?,
        };
        Ok(done.lines().next().unwrap_or("").trim_end().to_string() + afresh(owner))
    });
    // Every step has already settled: its last read is the final screen.
    let diff = match screen::before(data, here, me, d, true) {
        // A step whose picture alone changed has said so: not "nothing changed" over it.
        Ok(now) if lines.contains(screen::PICTURE) => match screen::diff(&before, &now) {
            d if d.starts_with("Nothing") => "No element read changed over the run.".into(),
            d => d,
        },
        Ok(now) => screen::diff(&before, &now),
        Err(e) => format!("The final screen couldn't be read: {e}"),
    };
    Ok(format!("{lines}\n{diff}"))
}

/// `wait "<words>" [--for <secs>]`, a step or on its own: Done on the first read holding the words.
pub(super) fn wait(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    w: &Words,
    owner: bool,
) -> Result<String, String> {
    let most = wait_for(w)?;
    let text = w.rest[0];
    let want = |s: &screen::Screen| s.items.iter().any(|(_, e)| e.says(text));
    let now = screen::wait_for(data, here, me, d, most, &want)?;
    Ok(match want(&now) {
        _ if !here() => return Err("Not sent: stopped.".into()),
        // A wait sends nothing: read afresh after the owner's Continue, it holds.
        true => format!("Done: \"{text}\" is on the screen.") + afresh(now.owner && !owner),
        false => format!("Sent: waited, but \"{text}\" didn't appear."),
    })
}

/// A step begun while the owner had the device read the screen after their Continue.
fn afresh(owner: bool) -> &'static str {
    match owner {
        true => {
            " (The owner had the device: this step read the screen afresh once they pressed Resume agent.)"
        }
        false => "",
    }
}

fn results(
    steps: &[Vec<String>],
    send: &mut dyn FnMut(&[String]) -> Result<String, String>,
) -> String {
    let (mut lines, mut stopped) = (vec![], None);
    for (i, step) in steps.iter().enumerate() {
        if let Some(at) = stopped {
            lines.push(format!(
                "Step {}: Not run: step {at} stopped the run.",
                i + 1
            ));
            continue;
        }
        let line = match send(step) {
            Ok(text) => text.lines().next().unwrap_or("").trim_end().to_string(),
            Err(e) if e.starts_with("Not sent:") => e,
            Err(e) => format!("Not sent: {e}"),
        };
        if !line.starts_with("Done:") {
            stopped = Some(i + 1);
        }
        lines.push(format!("Step {}: {line}", i + 1));
    }
    lines.join("\n")
}
