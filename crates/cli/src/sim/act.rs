//! The verbs that touch the screen, and the log: each settles, then says `Done:` only once its
//! asked effect was read back, else `Sent:` with what changed.

use super::screen::{self, Screen};
use super::simctl::{self, Device};
use super::verbs::Words;
use super::{alert, helper};
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;

/// A ref and the point it's at.
type Aim = Option<(u32, (f64, f64))>;

/// tap, swipe, type, key and button: refused on a stale ref, sent, settled, then proven or not.
pub(super) fn act(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    w: &Words,
) -> Result<String, String> {
    if w.verb == "alert" {
        alert::action(&w.rest)?;
    }
    let u = d.udid.as_str();
    let before = screen::read(data, here, me, d)?;
    let target = |s: &str| -> Result<Aim, String> {
        let Some(n) = s.strip_prefix('e').and_then(|n| n.parse::<u32>().ok()) else {
            return Ok(None);
        };
        match before.get(n) {
            Some(e) => Ok(Some((n, e.aim()))),
            None => Err(format!(
                "Not sent: e{n} isn't on the screen as it was read, so nothing was done: snapshot again for its refs."
            )),
        }
    };
    let point = |s: &str| -> Option<(f64, f64)> {
        let (x, y) = s.split_once(',')?;
        Some((x.trim().parse().ok()?, y.trim().parse().ok()?))
    };
    let call = |req: Value| send(data, here, d, req, Duration::from_secs(15));
    let tap = |(x, y): (f64, f64)| {
        super::live::tapped(u, x / before.size.0, y / before.size.1);
        call(
            json!({"op": "touch", "udid": u, "points": [[x, y]], "screen": [before.size.0, before.size.1]}),
        )
    };
    let arg = w
        .rest
        .first()
        .copied()
        .ok_or("Not sent: brigadier sim --help for this verb's words.")?;
    let (what, aim) = match w.verb {
        "alert" => {
            let n = alert::button(&before, d.android(), alert::action(&w.rest)?)?;
            let e = before.get(n).expect("selected from this screen");
            tap(e.aim())?;
            (format!("{arg} alert via \"{}\"", e.label), Some(n))
        }
        "tap" => {
            let (aim, at) = match target(arg)? {
                Some((n, at)) => (Some(n), at),
                None => (
                    None,
                    point(arg).ok_or("Not sent: tap takes a ref (e5) or points x,y.")?,
                ),
            };
            tap(at)?;
            let said = aim
                .and_then(|n| before.get(n))
                .map_or(format!("{},{}", at.0, at.1), |e| e.line());
            (format!("tapped {said}"), aim)
        }
        "swipe" => {
            let (w2, h2) = (before.size.0 / 2.0, before.size.1 / 2.0);
            let (a, b) = match arg {
                "up" => ((w2, h2 * 1.4), (w2, h2 * 0.6)),
                "down" => ((w2, h2 * 0.6), (w2, h2 * 1.4)),
                "left" => ((w2 * 1.6, h2), (w2 * 0.4, h2)),
                "right" => ((w2 * 0.4, h2), (w2 * 1.6, h2)),
                p => {
                    let n: Vec<f64> = p.split(',').filter_map(|v| v.trim().parse().ok()).collect();
                    match n[..] {
                        [x1, y1, x2, y2] => ((x1, y1), (x2, y2)),
                        _ => {
                            return Err(
                                "Not sent: swipe up|down|left|right, or x1,y1,x2,y2.".into()
                            );
                        }
                    }
                }
            };
            let edge = w.get("--edge");
            if edge.is_some_and(|e| d.android() || !["top", "left", "bottom", "right"].contains(&e))
            {
                return Err("Not sent: --edge is top|left|bottom|right, on iOS only.".into());
            }
            let ms: f64 = w.get("--ms").and_then(|m| m.parse().ok()).unwrap_or(300.0);
            let steps = 12;
            let path: Vec<[f64; 2]> = (0..=steps)
                .map(|i| {
                    let t = i as f64 / steps as f64;
                    [a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t]
                })
                .collect();
            call(
                json!({"op": "touch", "udid": u, "points": path, "ms": ms, "edge": edge, "screen": [before.size.0, before.size.1]}),
            )?;
            (format!("swiped {arg}"), None)
        }
        "type" => {
            // `type e4 "text"` taps the field first.
            let (aim, text) = match (target(arg)?, w.rest.get(1)) {
                (Some((n, at)), Some(text)) => {
                    tap(at)?;
                    std::thread::sleep(Duration::from_millis(400));
                    (Some(n), *text)
                }
                _ => (None, arg),
            };
            // Up to four key events of 8 ms each per character, a shifted one.
            let most = Duration::from_millis(15_000 + 50 * text.chars().count() as u64);
            send(
                data,
                here,
                d,
                json!({"op": "keys", "udid": u, "text": text}),
                most,
            )?;
            return typed(data, here, me, d, &before, aim, text, w);
        }
        "key" if arg == "home" => {
            call(json!({"op": "button", "udid": u, "name": "home"}))?;
            ("pressed home".into(), None)
        }
        "key" => {
            call(json!({"op": "keys", "udid": u, "combo": arg}))?;
            (format!("pressed {arg}"), None)
        }
        _ => {
            call(json!({"op": "button", "udid": u, "name": arg}))?;
            (format!("pressed {arg}"), None)
        }
    };
    after(data, here, me, d, Some(before), w, &what, aim)
}

/// One input to the device: the helper's on iOS, the emulator's gRPC or adb on Android (droid.rs).
fn send(
    data: &Path,
    here: &dyn Fn() -> bool,
    d: &Device,
    req: Value,
    wait: Duration,
) -> Result<(), String> {
    // Taken over since the action began: its screen and refs may be gone.
    if super::live::taken(&d.udid) {
        return Err("Stopped: the owner took this device over. Wait for them to press Continue, then snapshot again.".into());
    }
    match &d.serial {
        Some(s) if d.android() => super::droid::input(data, here, d, s, req, wait),
        _ => helper::call(data, here, req, wait).map(drop),
    }
}

/// Where `screenshot` saves: the session's own folder, gone with it, as computer use's [D35].
pub(super) fn screenshot_file(data: &Path, me: &str) -> Result<String, String> {
    let dir = brigadier_core::session_dir(data, me).join("simulator");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let at = brigadier_frames::log::now_ms();
    Ok(dir
        .join(format!("screen-{at}.png"))
        .to_string_lossy()
        .into_owned())
}

/// Settles, then `Done:` if the asked effect is read back, else `Sent:`, with what changed.
#[allow(clippy::too_many_arguments)]
pub(super) fn after(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    before: Option<Screen>,
    w: &Words,
    what: &str,
    aim: Option<u32>,
) -> Result<String, String> {
    let expect = w.get("--expect");
    let want = |s: &Screen| expect.is_some_and(|t| s.items.iter().any(|(_, e)| e.says(t)));
    // Words already on the screen before the action prove nothing about it.
    let had = before.as_ref().is_some_and(want);
    let expect = expect.filter(|_| !had);
    // Android's one-shot layout needs three ~0.9 s reads to confirm a broad replacement.
    let most = Duration::from_secs(if expect.is_some() {
        8
    } else if d.android() {
        4
    } else {
        3
    });
    let now = screen::settled(
        data,
        here,
        me,
        d,
        most,
        before.as_ref(),
        expect.map(|_| &want as &dyn Fn(&Screen) -> bool),
    )?;
    let changed = before
        .as_ref()
        .map_or("(the screen before it wasn't read)".into(), |b| {
            screen::diff(b, &now)
        });
    let unchanged = changed.starts_with("Nothing");
    let changed = if w.batch { "" } else { &changed };
    if !now.settled {
        return Ok(format!(
            "Sent: {what}, but the screen didn't settle in {} s. {changed}",
            most.as_secs()
        ));
    }
    // The tapped element itself changed state: a switch, a selection, a focused field.
    let own = aim
        .and_then(|n| Some((before.as_ref()?.get(n)?, now.get(n)?)))
        .is_some_and(|(a, b)| a.value != b.value || a.state != b.state);
    if w.verb == "alert" && aim.is_none_or(|n| now.get(n).is_some()) {
        return Ok(format!(
            "Sent: {what}, but the alert button is still on the screen. {changed}"
        ));
    }
    let proof = match expect {
        Some(t) if want(&now) => Some(format!("\"{t}\" is on the screen")),
        Some(t) => {
            return Ok(format!(
                "Sent: {what}, but \"{t}\" didn't appear in {} s. {changed}",
                most.as_secs()
            ));
        }
        None if w.verb == "alert" && aim.is_some_and(|n| now.get(n).is_none()) => {
            Some("the alert button disappeared".into())
        }
        None if own && w.verb != "alert" => Some("it changed state".into()),
        None if had => {
            return Ok(format!(
                "Sent: {what}, but \"{}\" was on the screen before it too, so that proves nothing. {changed}",
                w.get("--expect").unwrap_or_default()
            ));
        }
        None => None,
    };
    Ok(match proof {
        Some(p) => format!("Done: {what}; {p}. {changed}"),
        None if unchanged => format!(
            "Sent: {what}, and nothing on the screen changed, so it may not have landed. Snapshot, or add --expect \"<words>\" to check for a screen."
        ),
        None => format!("Sent: {what} (add --expect \"<words>\" to prove a screen). {changed}"),
    })
}

/// `Done:` once the field holds the text: the aimed one, else the focused one.
#[allow(clippy::too_many_arguments)]
fn typed(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    before: &Screen,
    aim: Option<u32>,
    text: &str,
    w: &Words,
) -> Result<String, String> {
    let field = |s: &Screen| -> Option<screen::El> {
        match aim {
            Some(n) => s.get(n).cloned(),
            None => s
                .items
                .iter()
                .map(|(_, e)| e)
                .find(|e| e.state.contains(&"focused"))
                .cloned(),
        }
    };
    let secure = |e: &screen::El| e.role == "SecureTextField";
    let was = field(before).map(|e| e.value).unwrap_or_default();
    let had = was.chars().count();
    let holds = |s: &Screen| {
        field(s).is_some_and(|e| {
            e.value != was
                && match secure(&e) {
                    true => e.value.chars().count() >= had + text.chars().count(),
                    false => e.value.contains(text),
                }
        })
    };
    let most = Duration::from_secs(if d.android() { 4 } else { 3 });
    let now = screen::settled(data, here, me, d, most, Some(before), Some(&holds))?;
    let changed = if w.batch {
        String::new()
    } else {
        screen::diff(before, &now)
    };
    let shown = if field(&now).as_ref().is_some_and(secure) {
        "the text".to_string()
    } else {
        format!("\"{text}\"")
    };
    if !now.settled {
        return Ok(format!(
            "Sent: typed {shown}, but the screen didn't settle in {} s. {changed}",
            most.as_secs()
        ));
    }
    match (holds(&now), w.get("--expect")) {
        (true, None) => Ok(format!(
            "Done: typed {shown}; the field holds it. {changed}"
        )),
        (true, Some(t)) if now.items.iter().any(|(_, e)| e.says(t)) => Ok(format!(
            "Done: typed {shown}; \"{t}\" is on the screen. {changed}"
        )),
        (true, Some(t)) => Ok(format!(
            "Sent: typed {shown}, and the field holds it, but \"{t}\" isn't on the screen. {changed}"
        )),
        (false, _) => Ok(format!(
            "Sent: typed {shown}, but no field reads it back (is one focused?). {changed}"
        )),
    }
}

/// The device's log, newest last: one app's with --app, errors and faults with --errors.
pub(super) fn logs(u: &str, w: &Words) -> Result<String, String> {
    let last = w.get("--last").unwrap_or("2m");
    if !last
        .trim_end_matches(['s', 'm', 'h'])
        .chars()
        .all(|c| c.is_ascii_digit())
    {
        return Err("--last takes a time such as 30s, 2m or 1h.".into());
    }
    let mut p = vec![];
    if let Some(app) = w.get("--app") {
        p.push(super::tail::predicate(u, app));
    }
    if w.get("--errors").is_some() {
        p.push("(messageType == error OR messageType == fault)".into());
    }
    if let Some(g) = w.get("--grep") {
        p.push(format!(
            "eventMessage CONTAINS[c] \"{}\"",
            simctl::quoted(g)
        ));
    }
    let mut a = vec![
        "spawn", u, "log", "show", "--style", "compact", "--last", last,
    ];
    let pred = p.join(" AND ");
    if !pred.is_empty() {
        a.extend(["--predicate", &pred]);
    }
    let out = simctl::run(&a, 60)?;
    let lines: Vec<&str> = out
        .lines()
        .filter(|l| !l.starts_with("Timestamp") && !l.trim().is_empty())
        .collect();
    let tail = &lines[lines.len().saturating_sub(150)..];
    Ok(match tail.is_empty() {
        true => format!("No log lines in the last {last} for that."),
        false => tail.join("\n"),
    })
}
