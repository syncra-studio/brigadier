//! The verbs that touch the screen, and the log: each settles, then says `Done:` only once its
//! asked effect was read back, else `Sent:` with what changed.

use super::screen::{self, Armed, El, OWNER, Screen};
use super::simctl::{self, Device};
use super::verbs::Words;
use super::{alert, helper};
mod aim;
mod buttons;
mod fingers;
mod record;
pub(super) mod secrets;
mod typed;
use aim::{focused, landed, point, target};
pub(super) use buttons::{open_url, read_back, wake, wakes};
pub(crate) use record::{played, shown};
pub(super) use record::{record, stop, turn_ended};
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;
use typed::typed;

/// tap, swipe, type and key: refused on a stale ref, sent, settled, then proven or not.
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
    let arg = w
        .rest
        .first()
        .copied()
        .ok_or_else(|| super::wrong("Not sent: something is missing.", w.verb))?;
    // Only an element to find needs the screen read: the rest go without it.
    let finds = match w.verb {
        "alert" => true,
        "tap" | "double-tap" => point(arg).is_none(),
        "type" => w.rest.len() > 1 && point(arg).is_none(),
        _ => false,
    };
    let mut before = match finds {
        true => screen::before(data, here, me, d, w.batch)?,
        false => screen::before_any(data, here, me, d, w.batch),
    };
    if w.verb != "key" && (before.size.0 < 1.0 || before.size.1 < 1.0) {
        return Err(format!(
            "Not sent: the screen's size didn't read. {}",
            before.unread.unwrap_or_default()
        ));
    }
    // In a run, the step before's read may be a wait's passing match: a ref is checked on the
    // screen as it is now, and refused if its element went.
    let is_ref = arg
        .strip_prefix('e')
        .is_some_and(|n| n.parse::<u32>().is_ok());
    if w.batch && is_ref && ["tap", "type"].contains(&w.verb) {
        before = screen::read(data, here, me, d)?;
    }
    if ["pinch", "twist"].contains(&w.verb) {
        return fingers::gesture(data, here, me, d, w, before);
    }
    // tap's, and type's field when it's given one: a ref, a point, or words on the screen.
    let aimed = match (w.verb, w.rest.len()) {
        ("tap" | "double-tap", _) | ("type", 2..) => Some(target(
            data,
            here,
            me,
            d,
            &mut before,
            arg,
            w.verb == "type",
        )?),
        _ => None,
    };
    let call = |req: Value| send(data, here, d, req, Duration::from_secs(15));
    let size = before.size;
    // `n` taps in one helper call: a double-tap's second comes at a finger's pace.
    let taps = |(x, y): (f64, f64), n: u8| {
        super::live::tapped(u, x / size.0, y / size.1);
        let screen = [size.0, size.1];
        call(json!({"op": "touch", "udid": u, "points": [[x, y]], "screen": screen, "taps": n}))
    };
    let arm = || screen::arm(data, here, d);
    let (what, aim, armed) = match w.verb {
        "alert" => {
            let n = alert::button(&before, d.android(), alert::action(&w.rest)?)?;
            let e = before.get(n).expect("selected from this screen");
            let armed = arm();
            taps(e.aim(), 1)?;
            (format!("{arg} alert via \"{}\"", e.label), Some(n), armed)
        }
        "tap" | "double-tap" => {
            let (aim, at) = aimed.expect("tap aims");
            let armed = arm();
            taps(at, 1 + u8::from(w.verb == "double-tap"))?;
            let said = aim
                .and_then(|n| before.get(n))
                .map_or(format!("{},{}", at.0, at.1), |e| e.line());
            (format!("{}ped {said}", w.verb), aim, armed)
        }
        "swipe" => {
            let (w2, h2) = (size.0 / 2.0, size.1 / 2.0);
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
            let armed = arm();
            call(
                json!({"op": "touch", "udid": u, "points": path, "ms": ms, "edge": edge, "screen": [size.0, size.1]}),
            )?;
            (format!("swiped {arg}"), None, armed)
        }
        "type" => {
            // `--expect`'s words are new since before the tap: tap and type are one action.
            let from = before.clone();
            // `type <field> "text"` taps the field first, then waits for its focus.
            let (field, text) = match (aimed, w.rest.get(1)) {
                (Some((n, at)), Some(text)) => {
                    let was = n.and_then(|n| before.get(n).cloned());
                    let armed = arm();
                    taps(at, 1)?;
                    let focus = |s: &Screen| s.keyboard || s.items.iter().any(|(_, e)| e.focused());
                    let most = Duration::from_secs(3);
                    before = screen::settled(data, here, me, d, most, armed, Some(&focus));
                    // The keyboard can come up a moment before the risen field reads as focused.
                    let field_at = |s: &Screen| {
                        landed(s, n, was.as_ref(), at).filter(|n| {
                            arg.strip_prefix("id:")
                                .is_none_or(|id| s.get(*n).is_some_and(|e| e.id == id))
                        })
                    };
                    if field_at(&before).is_none() && !before.owner && before.unread.is_none() {
                        let more = Duration::from_secs(1);
                        before =
                            screen::wait_for(data, here, me, d, more, &|s| field_at(s).is_some())?;
                    }
                    if let Some(sent) = before.blind("tapped the field and typed nothing") {
                        return Ok(sent);
                    }
                    if before.owner {
                        return Ok(format!(
                            "Sent: tapped the field, {OWNER}; nothing was typed."
                        ));
                    }
                    let field = field_at(&before);
                    // Keys go to the focused field: another one has it, or none took it, so none are sent.
                    match (field, focused(&before)) {
                        (Some(_), _) => {}
                        (None, Some(other)) => {
                            let e = before.get(other).expect("read here");
                            return Err(format!(
                                "Not sent: tapped the field, but {} (e{other}) has the focus, so nothing was typed: tap the field you mean, then type.",
                                e.line()
                            ));
                        }
                        (None, None) => return Err("Not sent: tapped there, but no field took the focus, so nothing was typed: snapshot, then aim at a text field.".into()),
                    }
                    (field, *text)
                }
                _ => (focused(&before), arg),
            };
            // Up to four key events of 8 ms each per character, a shifted one.
            let most = Duration::from_millis(15_000 + 50 * text.chars().count() as u64);
            let was = field.and_then(|n| before.get(n)).map(|e| e.value.clone());
            let armed = arm();
            send(
                data,
                here,
                d,
                json!({"op": "keys", "udid": u, "text": text}),
                most,
            )?;
            return typed(
                data,
                here,
                me,
                d,
                (&from, &before),
                field,
                was,
                text,
                w,
                armed,
            );
        }
        "key" if buttons::is(arg) => {
            buttons::refuse(data, d, arg)?;
            if let Some(done) = buttons::read_back(data, here, d, arg, &call) {
                return done;
            }
            let armed = arm();
            call(json!({"op": "button", "udid": u, "name": arg}))?;
            (format!("pressed {arg}"), None, armed)
        }
        _ => {
            let armed = arm();
            call(json!({"op": "keys", "udid": u, "combo": arg}))?;
            (format!("pressed {arg}"), None, armed)
        }
    };
    after(data, here, me, d, before, w, &what, aim, armed)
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
        return Err("Stopped: the owner took this device over. Snapshot again once they press Resume agent: it waits for them.".into());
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

/// A screenshot's answer: its file, and how the agent shows it to the owner.
pub(super) fn saved(file: &str) -> String {
    let url = file
        .replace('%', "%25")
        .replace(' ', "%20")
        .replace('(', "%28")
        .replace(')', "%29");
    format!("Saved {file}\nTo show it to the user, put ![Screenshot](file://{url}) in your reply.")
}

/// Settles, then `Done:` if the asked effect is read back, else `Sent:`, with what changed. The
/// effect: `--expect`'s words newly on the screen (fresh); else the aimed element's
/// own state; a swipe's content moved; a key's focused field, keyboard or front app changed.
#[allow(clippy::too_many_arguments)]
pub(super) fn after(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    before: Screen,
    w: &Words,
    what: &str,
    aim: Option<u32>,
    armed: Armed,
) -> Result<String, String> {
    let expect = w.get("--expect");
    let b = Some(&before).filter(|b| b.unread.is_none());
    let want = |s: &Screen| expect.is_some_and(|t| fresh(b, s, t));
    let most = Duration::from_secs(if expect.is_some() { 8 } else { 3 });
    let wanted = expect.map(|_| &want as &dyn Fn(&Screen) -> bool);
    // Run's next step can send input immediately while the old screen is still sliding out.
    let armed = if ["tap", "double-tap"].contains(&w.verb) && expect.is_some() && !w.batch {
        armed.prove_early()
    } else {
        armed
    };
    let now = screen::settled(data, here, me, d, most, armed, wanted);
    let changed = screen::changes(data, here, d, &before, &now);
    let unchanged = changed.starts_with("Nothing");
    let changed = if w.batch && changed != screen::PICTURE {
        ""
    } else {
        &changed
    };
    if now.owner {
        return Ok(format!("Sent: {what}, {OWNER}. {changed}"));
    }
    if let Some(sent) = now.blind(what) {
        return Ok(sent);
    }
    if w.verb == "alert" && aim.is_none_or(|n| now.get(n).is_some()) {
        return Ok(format!(
            "Sent: {what}, but the alert button is still on the screen. {changed}"
        ));
    }
    if let Some(t) = expect {
        // The proving read can finish a tap during the frame wait.
        return Ok(match want(&now) {
            true if b.is_none() => format!(
                "Sent: {what}; \"{t}\" is on the screen, but may have been there before. {changed}"
            ),
            true if now.settled => format!("Done: {what}; \"{t}\" is on the screen. {changed}"),
            true => format!(
                "Sent: {what}; \"{t}\" is on the screen, but it didn't settle in {} s, so it may still change. {changed}",
                most.as_secs()
            ),
            false => format!(
                "Sent: {what}, but \"{t}\" didn't appear (new or changed) in {} s. {changed}",
                most.as_secs()
            ),
        });
    }
    if !now.settled {
        return Ok(format!(
            "Sent: {what}, but the screen didn't settle in {} s. {changed}",
            most.as_secs()
        ));
    }
    // The tapped element itself changed state: a switch, a selection, a focused field.
    let own = aim
        .and_then(|n| Some((b?.get(n)?, now.get(n)?)))
        .is_some_and(|(a, b)| a.value != b.value || a.state != b.state);
    let proof = match w.verb {
        "alert" => Some("the alert button disappeared".to_string()),
        _ if own => Some("it changed state".into()),
        "swipe" if b.is_some_and(|b| moved(b, &now)) => Some("the content moved".into()),
        "key" => b.and_then(|b| keyed(b, &now)).or_else(|| {
            // Home, back and the switcher are proven by the screen they bring.
            let button = w.rest.first().is_some_and(|a| buttons::is(a));
            (button && !unchanged).then(|| "the screen changed".into())
        }),
        _ => None,
    };
    Ok(match proof {
        Some(p) => format!("Done: {what}; {p}. {changed}"),
        None if unchanged => format!(
            "Sent: {what}, and nothing on the screen changed, so it may not have landed. Snapshot, or add --expect \"<words>\" to check for a screen."
        ),
        None => format!("Sent: {what} (add --expect \"<words>\" to prove a screen). {changed}"),
    })
}

/// `--expect`'s proof: `t` on an element that didn't say it before, nor stood in its place saying
/// it. Words already there prove nothing, nor a countdown relabelled in place ("Ready 90", "Ready 92").
/// Another app in front is all new, wherever its words are.
fn fresh(before: Option<&Screen>, s: &Screen, t: &str) -> bool {
    let before = before.filter(|b| b.app == s.app);
    (s.items.iter()).any(|(n, e)| {
        e.says(t)
            && before.is_none_or(|b| {
                !(b.items.iter()).any(|(m, was)| was.says(t) && (m == n || over(was, e)))
            })
    })
}

/// A swipe's proof: an element still there moved, or another came into view.
fn moved(a: &Screen, b: &Screen) -> bool {
    if a.unread.is_some() || b.unread.is_some() {
        return false;
    }
    // An element gone from where a new one now is was relabelled in place (a countdown), not moved.
    let gone: Vec<&El> = (a.items.iter())
        .filter(|(n, _)| b.get(*n).is_none())
        .map(|(_, e)| e)
        .collect();
    (b.items.iter()).any(|(n, e)| match a.get(*n) {
        Some(was) => !near(was, e),
        None => !gone.iter().any(|g| near(g, e)),
    })
}

/// In the same place: either one's centre inside the other (a centred label's width may change).
fn over(x: &El, y: &El) -> bool {
    let inside = |p: (f64, f64), [fx, fy, fw, fh]: [f64; 4]| {
        (fx..=fx + fw).contains(&p.0) && (fy..=fy + fh).contains(&p.1)
    };
    inside(x.centre(), y.frame) || inside(y.centre(), x.frame)
}

/// At the same place, to a point.
fn near(x: &El, y: &El) -> bool {
    (0..2).all(|i| (x.frame[i] - y.frame[i]).abs() <= 1.0)
}

/// A key's proof: what changed of the front app, the keyboard and the focused field.
fn keyed(a: &Screen, b: &Screen) -> Option<String> {
    let field = |s: &Screen| {
        (s.items.iter()).find(|(_, e)| e.focused()).map(|(_, e)| {
            (
                e.role.clone(),
                e.label.clone(),
                e.id.clone(),
                e.value.clone(),
            )
        })
    };
    if a.app.trim() != b.app.trim() {
        return Some(format!(
            "now in {}",
            if b.app.trim().is_empty() {
                "no app"
            } else {
                &b.app
            }
        ));
    }
    if a.keyboard != b.keyboard {
        return Some(format!(
            "the keyboard is {}",
            if b.keyboard { "up" } else { "down" }
        ));
    }
    match (field(a), field(b)) {
        (x, y) if x == y => None,
        (_, Some((.., v))) => Some(format!("the focused field reads \"{v}\"")),
        (_, None) => Some("the field lost its focus".into()),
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

/// A failed verb's words for the agent: a device tool's raw error comes with what it means, and
/// any failure with what to do next, as a device's errors often pass.
pub(super) fn plain(e: String) -> String {
    if e.starts_with("Not sent") || e.starts_with("No verb") || e.starts_with("Stopped") {
        return e;
    }
    let e = match ["simctl ", "adb ", "am start"]
        .iter()
        .any(|t| e.starts_with(t))
    {
        true => format!("The device refused it ({e})."),
        false => e,
    };
    format!("{e} A device error is often brief: run the command again before you report it.")
}
