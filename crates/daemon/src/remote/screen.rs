//! One chat browser tab on one phone stream; CDP is acknowledged only after the phone draws it.
use super::allow::{Ctx, Fail, REFUSED, plain};
use super::fresh::{self, Need};
use super::{STATE, State, link, lock};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::thread;
use std::time::{Duration, Instant};

type Action = Box<dyn FnOnce() + Send>;

pub(super) struct Grant {
    actions: SyncSender<Action>,
    owner: String,
    tab: String,
    token: String,
    signed: Instant,
    live: Arc<AtomicBool>,
    to: SyncSender<(u64, Value)>,
    seq: u64,
    waiting: bool,
    sent: Option<Instant>,
    width: f64,
    height: f64,
    held: bool,
    driver: String,
}
impl Drop for Grant {
    fn drop(&mut self) {
        self.live.store(false, Ordering::Relaxed);
    }
}

pub(super) fn ours(args: &[String]) -> bool {
    args.first().is_some_and(|a| a == "screen")
        || args.first().is_some_and(|a| a == "tabs")
            && args
                .get(2)
                .is_some_and(|a| matches!(a.as_str(), "user" | "drive"))
}
pub(super) fn ours_req(req: &Value) -> bool {
    req["args"][0] == "screen"
        || req["args"][0] == "tabs" && matches!(req["args"][2].as_str(), Some("user" | "drive"))
}
fn tab(cx: &Ctx, owner: &str, id: &str) -> Result<Value, Fail> {
    cx.visible(owner)?;
    plain(id)?;
    let tabs = brigadier::run(cx.data, &["tabs".into(), owner.into()]).map_err(|_| REFUSED)?;
    tabs["tabs"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|t| t["id"] == id && t["kind"] == "browser")
        .cloned()
        .ok_or(REFUSED)
}
/// The agent driving the tab now; empty for the user.
fn driver(data: &std::path::Path, owner: &str, tab: &str) -> String {
    let tabs = brigadier::run(data, &["tabs".into(), owner.into()]).unwrap_or_default();
    (tabs["tabs"].as_array().into_iter().flatten())
        .find(|t| t["id"] == tab)
        .and_then(|t| t["driver"].as_str())
        .unwrap_or("")
        .to_string()
}
fn finite(s: &str) -> bool {
    s.parse::<f64>()
        .is_ok_and(|n| n.is_finite() && n.abs() <= 100_000.)
}
/// A web address the phone may open in the tab: http or https, one line, no spaces.
fn web(s: &str) -> bool {
    (s.starts_with("http://") || s.starts_with("https://"))
        && s.len() <= 8_192
        && !s.chars().any(|c| c.is_whitespace() || c.is_control())
}

pub(super) fn row(cx: &Ctx, args: &[String]) -> Result<Option<Need>, Fail> {
    let a = |i: usize| args.get(i).map(String::as_str).ok_or(REFUSED);
    let is_tabs = a(0)? == "tabs";
    let found = tab(cx, a(1)?, a(if is_tabs { 3 } else { 2 })?)?;
    if is_tabs {
        match (a(2)?, args.len()) {
            ("user", 4) => {}
            ("drive", 6) if found["target"] == a(4)? => {
                plain(a(5)?)?;
            }
            _ => return Err(REFUSED),
        }
        return Ok(fresh::power("site", args));
    }
    match (a(3)?, args.len()) {
        ("watch" | "stop" | "back" | "forward" | "reload" | "mute" | "unmute", 4) => {}
        ("click" | "rightclick" | "move" | "scroll", 6) if finite(a(4)?) && finite(a(5)?) => {}
        ("scroll", 8) if finite(a(4)?) && finite(a(5)?) && finite(a(6)?) && finite(a(7)?) => {}
        ("navigate", 5) if web(a(4)?) => {}
        ("type", 5) if a(4)?.len() <= 65_536 => {}
        ("dialog", 6) if matches!(a(4)?, "true" | "false") && a(5)?.len() <= 65_536 => {}
        ("key", 5)
            if matches!(
                a(4)?,
                "Enter"
                    | "Escape"
                    | "Tab"
                    | "Backspace"
                    | "Delete"
                    | "Space"
                    | "ArrowUp"
                    | "ArrowDown"
                    | "ArrowLeft"
                    | "ArrowRight"
                    | "Home"
                    | "End"
                    | "PageUp"
                    | "PageDown"
            ) => {}
        _ => return Err(REFUSED),
    }
    Ok(None)
}

fn reply(s: &mut State, id: u32, re: &Value, mut answer: Value) -> Result<(), String> {
    answer["re"] = re.clone();
    link::reply(s, id, &answer).map_err(|e| e.to_string())
}
fn fail(s: &mut State, id: u32, re: &Value, why: &str) -> Result<(), String> {
    reply(s, id, re, json!({"ok": false, "error": why}))
}
fn live(s: &State, id: u32, token: &str) -> bool {
    let st = s.streams.get(&id);
    st.and_then(|st| st.screen.as_ref())
        .is_some_and(|g| g.token == token && super::terminal::signed_in(s, st) == Some(g.signed))
}

pub(super) fn request(s: &mut State, id: u32, req: &Value) -> Result<(), String> {
    let args: Vec<String> =
        serde_json::from_value(req["args"].clone()).map_err(|e| e.to_string())?;
    let re = req["id"].clone();
    let is_tabs = args[0] == "tabs";
    let owner = args[1].clone();
    let tab = args[if is_tabs { 3 } else { 2 }].clone();
    let verb = args[if is_tabs { 2 } else { 3 }].as_str();
    if verb == "watch" {
        let device = s
            .streams
            .get(&id)
            .map(|st| st.device.clone())
            .unwrap_or_default();
        if s.streams.iter().any(|(other, st)| {
            *other != id
                && st.device != device
                && st
                    .screen
                    .as_ref()
                    .is_some_and(|g| g.tab == tab && live(s, *other, &g.token))
        }) {
            return fail(s, id, &re, "This tab is open on another phone.");
        }
        // Evict any stale grant from the same device (e.g. half-open stream after reconnect).
        for (other, st) in s.streams.iter_mut() {
            if *other != id
                && st.device == device
                && st.screen.as_ref().is_some_and(|g| g.tab == tab)
            {
                st.screen = None;
            }
        }
        let Some(signed) = super::terminal::signed_in(s, s.streams.get(&id)) else {
            return fail(s, id, &re, fresh::NEEDS);
        };
        s.streams.get_mut(&id).unwrap().screen = None;
        let token = brigadier_frames::system::uuid();
        let live = Arc::new(AtomicBool::new(true));
        let (to, from) = mpsc::sync_channel(1);
        let (actions, jobs) = mpsc::sync_channel::<Action>(64);
        thread::spawn(move || {
            for action in jobs {
                action();
            }
        });
        let data = s.data.clone();
        let grant = Grant {
            actions,
            owner: owner.clone(),
            tab: tab.clone(),
            token: token.clone(),
            signed,
            live: Arc::clone(&live),
            to,
            seq: 0,
            waiting: true,
            sent: None,
            width: 0.,
            height: 0.,
            held: false,
            driver: String::new(),
        };
        s.streams.get_mut(&id).unwrap().screen = Some(grant);
        // Sharp frames on a direct link; the relay keeps the small ones.
        let wide = super::site::shown(s, id)["via"] != "relay";
        thread::spawn(move || pump((id, signed, wide), data, owner, tab, token, live, from, re));
        return Ok(());
    }
    let Some(g) = s.streams.get(&id).and_then(|st| st.screen.as_ref()) else {
        return fail(s, id, &re, "Open the live view first.");
    };
    if g.owner != owner || g.tab != tab || !live(s, id, &g.token) {
        return fail(s, id, &re, REFUSED);
    }
    if verb == "stop" {
        s.streams.get_mut(&id).unwrap().screen = None;
        return reply(s, id, &re, json!({"ok": true}));
    }
    if is_tabs && verb == "drive" && (args[5] != g.driver || g.driver.is_empty() || !g.held) {
        return fail(s, id, &re, REFUSED);
    }
    if !is_tabs && !g.held && !matches!(verb, "mute" | "unmute") {
        return fail(s, id, &re, "Take over this tab first.");
    }
    if matches!(verb, "click" | "rightclick" | "move") {
        let x = args[4].parse::<f64>().unwrap_or(-1.);
        let y = args[5].parse::<f64>().unwrap_or(-1.);
        if x < 0. || y < 0. || x >= g.width || y >= g.height {
            return fail(s, id, &re, REFUSED);
        }
    }
    let (width, height) = (g.width, g.height);
    let token = g.token.clone();
    let data = s.data.clone();
    let alive = Arc::clone(&g.live);
    let actions = g.actions.clone();
    let interrupt = verb == "dialog";
    let signed = g.signed;
    let action: Action = Box::new(move || {
        let here = || alive.load(Ordering::Relaxed);
        let result = if !here() {
            json!({"ok": false, "error": "This live view ended."})
        } else if is_tabs {
            brigadier::run(&data, &args)
                .unwrap_or_else(|e| json!({"ok": false, "error": e.to_string()}))
        } else {
            json!({"ok": true})
        };
        let result = if result["ok"] == true && here() && is_tabs {
            brigadier::browser::screen(
                &owner,
                &json!({"op": if args[2] == "user" { "screen_take" } else { "screen_give" }, "tab": tab, "token": token}),
                &here,
            )
        } else if !is_tabs && here() {
            let kind = &args[3];
            let op = if kind == "mute" || kind == "unmute" {
                json!({"op": "screen_mute", "tab": tab, "token": token, "muted": kind == "mute"})
            } else {
                let num = |i: usize| {
                    args.get(i)
                        .and_then(|s| s.parse::<f64>().ok())
                        .unwrap_or(0.)
                };
                let sx = if kind == "scroll" {
                    args.get(6)
                        .and_then(|s| s.parse::<f64>().ok())
                        .filter(|n| n.is_finite() && *n >= 0. && *n < width)
                        .unwrap_or(width / 2.)
                } else {
                    num(4)
                };
                let sy = if kind == "scroll" {
                    args.get(7)
                        .and_then(|s| s.parse::<f64>().ok())
                        .filter(|n| n.is_finite() && *n >= 0. && *n < height)
                        .unwrap_or(height / 2.)
                } else {
                    num(5)
                };
                json!({"op": "screen_input", "tab": tab, "token": token, "kind": kind, "x": sx, "y": sy, "dx": num(4), "dy": num(5), "text": args.get(4), "key": args.get(4), "url": args.get(4), "accept": args.get(4).is_some_and(|a| a == "true"), "prompt": args.get(5).map(String::as_str).unwrap_or("")})
            };
            brigadier::browser::screen(&owner, &op, &here)
        } else {
            result
        };
        let ok = result["ok"] == true || result["done"] == true;
        // Refused input: the computer may have given the tab back to its agent meanwhile.
        let back = (!ok && !is_tabs && here()).then(|| driver(&data, &owner, &tab));
        let mut s = lock(&STATE);
        if !live(&s, id, &token) {
            if super::terminal::signed_in(&s, s.streams.get(&id)) == Some(signed) {
                let _ = fail(&mut s, id, &re, "This live view ended.");
            }
            return;
        }
        if let Some(agent) = back.filter(|d| !d.is_empty()) {
            let g = s.streams.get_mut(&id).unwrap().screen.as_mut().unwrap();
            (g.held, g.driver) = (false, agent);
        }
        if is_tabs && ok {
            let g = s.streams.get_mut(&id).unwrap().screen.as_mut().unwrap();
            g.held = args[2] == "user";
        }
        let answer = if ok {
            json!({"ok": true})
        } else {
            json!({"ok": false, "error": result["message"].as_str().or(result["error"].as_str()).unwrap_or("Couldn't use this tab.")})
        };
        let _ = reply(&mut s, id, &re, answer);
    });
    if interrupt {
        thread::spawn(action);
    } else if actions.try_send(action).is_err() {
        return fail(s, id, &req["id"], "This tab is busy. Try again.");
    }
    Ok(())
}

pub(super) fn ack(s: &mut State, id: u32, req: &Value) -> Result<(), String> {
    if !req["id"].is_u64()
        || req.as_object().is_none_or(|obj| {
            obj.keys()
                .any(|k| !["id", "op", "tab", "seq"].contains(&k.as_str()))
        })
    {
        return fail(s, id, &req["id"], REFUSED);
    }
    let Some(g) = s.streams.get(&id).and_then(|st| st.screen.as_ref()) else {
        return fail(s, id, &req["id"], "This live view ended.");
    };
    let valid = live(s, id, &g.token)
        && req["tab"] == g.tab
        && req["seq"].as_u64() == Some(g.seq)
        && !g.waiting;
    if !valid {
        return fail(s, id, &req["id"], REFUSED);
    }
    let g = s.streams.get_mut(&id).unwrap().screen.as_mut().unwrap();
    g.waiting = true;
    g.sent = None;
    if g.to.try_send((g.seq, req["id"].clone())).is_err() {
        return fail(s, id, &req["id"], REFUSED);
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn pump(
    at: (u32, Instant, bool),
    data: std::path::PathBuf,
    owner: String,
    tab: String,
    token: String,
    alive: Arc<AtomicBool>,
    from: mpsc::Receiver<(u64, Value)>,
    mut re: Value,
) {
    let (id, signed, wide) = at;
    let driver = driver(&data, &owner, &tab);
    {
        let mut s = lock(&STATE);
        if !live(&s, id, &token) {
            return;
        }
        if let Some(g) = s.streams.get_mut(&id).and_then(|st| st.screen.as_mut()) {
            g.driver = driver;
        }
    }
    let mut awaiting = true;
    let mut audio_started = false;
    let here = || alive.load(Ordering::Relaxed);
    let mut op = json!({"op": "screen_watch", "tab": tab, "token": token, "maxWidth": if wide { 1280 } else { 780 }});
    while here() {
        let frame = brigadier::browser::screen(&owner, &op, &here);
        {
            let mut s = lock(&STATE);
            if !live(&s, id, &token) {
                break;
            }
            let way = super::site::shown(&s, id);
            let Some(seq) = frame["seq"].as_u64() else {
                let _ = fail(
                    &mut s,
                    id,
                    &re,
                    frame["message"].as_str().unwrap_or("This live view ended."),
                );
                awaiting = false;
                break;
            };
            let g = s.streams.get_mut(&id).unwrap().screen.as_mut().unwrap();
            if frame["op"] == "frame" {
                g.sent = Some(Instant::now());
                g.width = frame["w"].as_f64().unwrap_or(0.);
                g.height = frame["h"].as_f64().unwrap_or(0.);
            }
            g.seq = seq;
            g.waiting = false;
            let answer = json!({"ok": true, "frame": tab, "seq": seq, "w": frame["w"], "h": frame["h"], "d": frame["jpeg"], "idle": frame["idle"], "dialog": frame["dialog"], "via": way["via"], "usage": way["usage"], "driver": g.driver, "held": g.held});
            awaiting = false;
            if reply(&mut s, id, &re, answer).is_err() {
                break;
            }
        }
        let ack = loop {
            match from.recv_timeout(Duration::from_millis(500)) {
                Ok(ack) => break Some(ack),
                Err(mpsc::RecvTimeoutError::Timeout) if here() => {
                    let s = lock(&STATE);
                    if !live(&s, id, &token) {
                        break None;
                    }
                }
                _ => break None,
            }
        };
        let Some((seq, next)) = ack else {
            break;
        };
        re = next;
        awaiting = true;
        if !audio_started && frame["op"] == "frame" {
            audio_started = true;
            let (o, t, tok, a) = (
                owner.clone(),
                tab.clone(),
                token.clone(),
                Arc::clone(&alive),
            );
            thread::spawn(move || audio_pump(id, o, t, tok, a, !wide));
        }
        op = json!({"op": "screen_ack", "tab": tab, "token": token, "seq": seq});
    }
    alive.store(false, Ordering::Relaxed);
    if awaiting {
        let mut s = lock(&STATE);
        if super::terminal::signed_in(&s, s.streams.get(&id)) == Some(signed) {
            let _ = fail(&mut s, id, &re, "This live view ended.");
        }
    }
    let _ = brigadier::browser::screen(
        &owner,
        &json!({"op": "screen_stop", "tab": tab, "token": token}),
        &|| true,
    );
    let mut s = lock(&STATE);
    if s.streams
        .get(&id)
        .and_then(|st| st.screen.as_ref())
        .is_some_and(|g| g.token == token)
    {
        s.streams.get_mut(&id).unwrap().screen = None;
    }
}

/// Long-polls non-silent PCM16 chunks from the desktop tab and pushes them to the watching phone.
fn audio_pump(
    id: u32,
    owner: String,
    tab: String,
    token: String,
    alive: Arc<AtomicBool>,
    relay: bool,
) {
    let here = || alive.load(Ordering::Relaxed);
    let op = json!({"op": "screen_audio", "tab": tab, "token": token});
    while here() {
        let chunk = brigadier::browser::screen(&owner, &op, &here);
        if !here() || chunk["ended"] == true || chunk["ok"] != true {
            break;
        }
        if chunk["idle"] == true {
            continue;
        }
        let Some(pcm) = chunk["pcm"].as_str().filter(|s| !s.is_empty()) else {
            continue;
        };
        let mut s = lock(&STATE);
        if !live(&s, id, &token) {
            break;
        }
        // No stale sound bursts, and no more sound while a picture is backed up.
        if relay {
            let sent = s.streams[&id].screen.as_ref().and_then(|g| g.sent);
            if pcm.len() > 6_000 || sent.is_some_and(|at| at.elapsed() > Duration::from_millis(400))
            {
                continue;
            }
        }
        let push =
            json!({"screenAudio": tab, "pcm": pcm, "rate": chunk["rate"], "ch": chunk["ch"]});
        if link::reply(&mut s, id, &push).is_err() {
            break;
        }
    }
}
