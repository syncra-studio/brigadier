//! The screen as elements with refs, as the browser's snapshot: `e<n>` names one element for as
//! long as it stays where it was with the same role and name (or is the only one with them), across reads and actions; a ref whose
//! element left or moved is refused, never guessed at. An action settles on the screen's frames, then says what changed.

use super::lock;
use super::simctl::Device;
mod elements;
mod settle;
use elements::{Elements, elements};
pub(super) use elements::{SILENT, rebooted};
use serde_json::{Value, json};
pub(super) use settle::{
    Armed, OWNER, PICTURE, arm, before, before_any, changes, drop_kept, in_run, settled, wait_for,
};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::Instant;

#[derive(Clone, PartialEq)]
pub(super) struct El {
    pub role: String,
    pub label: String,
    pub value: String,
    pub id: String,
    pub alert: bool,
    /// x, y, width, height in points.
    pub frame: [f64; 4],
    pub state: Vec<&'static str>,
}

impl El {
    fn who(&self) -> (&str, &str, &str) {
        (&self.role, &self.label, &self.id)
    }

    fn same(&self, o: &El) -> bool {
        let near = (0..4).all(|i| (self.frame[i] - o.frame[i]).abs() <= 2.0);
        self.who() == o.who() && near
    }

    pub fn centre(&self) -> (f64, f64) {
        let [x, y, w, h] = self.frame;
        ((x + w / 2.0).round(), (y + h / 2.0).round())
    }

    /// Where a tap goes: the centre, but a switch row's knob end, as its label doesn't toggle it.
    pub fn aim(&self) -> (f64, f64) {
        let [x, _, w, h] = self.frame;
        match matches!(self.role.as_str(), "CheckBox" | "Switch") && w > 3.0 * h {
            true => ((x + w - 25.0).round(), self.centre().1),
            false => self.centre(),
        }
    }

    /// `Button "Wi-Fi" = "On" (selected) @201,406`.
    pub fn line(&self) -> String {
        let mut s = self.role.clone();
        if !self.label.is_empty() {
            s += &format!(" \"{}\"", clip(&self.label));
        }
        if !self.value.is_empty() {
            s += &format!(" = \"{}\"", clip(&self.value));
        }
        if !self.state.is_empty() {
            s += &format!(" ({})", self.state.join(", "));
        }
        let (x, y) = self.centre();
        s + &format!(" @{x},{y}")
    }

    pub fn focused(&self) -> bool {
        self.state.contains(&"focused")
    }

    /// One that takes typed text.
    pub fn field(&self) -> bool {
        ["TextField", "SecureTextField", "TextArea", "SearchField"].contains(&self.role.as_str())
    }

    /// Its words or value hold `text`.
    pub fn says(&self, text: &str) -> bool {
        let t = text.to_lowercase();
        self.label.to_lowercase().contains(&t) || self.value.to_lowercase().contains(&t)
    }
}

fn clip(s: &str) -> String {
    let s: String = s.chars().filter(|c| !c.is_control()).collect();
    match s.chars().count() > 120 {
        true => s.chars().take(117).collect::<String>() + "…",
        false => s,
    }
}

#[derive(Clone)]
pub(super) struct Screen {
    pub app: String,
    pub size: (f64, f64),
    /// In reading order, each with its ref.
    pub items: Vec<(u32, El)>,
    pub keyboard: bool,
    pub cut: bool,
    pub settled: bool,
    /// The owner took the device over while it settled: it proves nothing of the agent's action.
    pub owner: bool,
    pub offscreen: usize,
    pub scrollable: bool,
    /// After an action, the screen's picture just before it (settle.rs `changes`).
    pub was: Option<String>,
    /// Why it couldn't be read: it has no elements, and before an input only its size.
    pub unread: Option<String>,
}

impl Screen {
    fn unread(size: (f64, f64), why: String) -> Self {
        Screen {
            app: String::new(),
            size,
            items: vec![],
            keyboard: false,
            cut: false,
            settled: false,
            owner: false,
            offscreen: 0,
            scrollable: false,
            was: None,
            unread: Some(why),
        }
    }

    /// The answer for an input that went when what it did couldn't be read back.
    pub fn blind(&self, what: &str) -> Option<String> {
        let why = self.unread.as_ref().filter(|_| !self.owner)?;
        Some(format!(
            "Sent: {what}, but the screen couldn't be read back, so check it with brigadier sim screenshot. {why}"
        ))
    }

    pub fn get(&self, r: u32) -> Option<&El> {
        self.items.iter().find(|(n, _)| *n == r).map(|(_, e)| e)
    }

    /// What `me` was last shown of it, for a diff.
    fn key(&self) -> Vec<String> {
        self.items.iter().map(|(_, e)| e.line()).collect()
    }
}

#[derive(Default)]
struct Refs {
    next: u32,
    app: String,
    live: Vec<(u32, El)>,
}

/// By session and device, the elements its refs name now.
static REFS: Mutex<Option<HashMap<(String, String), Refs>>> = Mutex::new(None);

/// `me`'s refs on `udid` go: the device was shut down or the session left it.
pub(super) fn forget(me: &str, udid: Option<&str>) {
    if let Some(r) = lock(&REFS).as_mut() {
        r.retain(|(s, d), _| s != me || udid.is_some_and(|u| u != d));
    }
    settle::unkeep(me, udid);
}

/// Roles that do something when tapped, kept even with no words.
pub(super) const ACTS: [&str; 10] = [
    "Button",
    "TextField",
    "SecureTextField",
    "TextArea",
    "Switch",
    "CheckBox",
    "Slider",
    "Link",
    "Cell",
    "Tab",
];

pub(super) fn pointing(data: &Path, d: &Device, turn: u64) -> Result<Value, String> {
    let Elements { size, items, .. } = elements(data, &|| true, d, turn, None)?;
    let elements: Vec<_> = items.iter().map(|el| json!({
        "role": clip(&el.role), "label": clip(&el.label), "id": clip(&el.id), "frame": el.frame,
    })).collect();
    Ok(json!({"ok": true, "size": size, "elements": elements}))
}

/// The front app's screen, read just now, with `me`'s refs carried over to what stayed.
pub(super) fn read(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
) -> Result<Screen, String> {
    read_if(data, here, me, d, None, &|_| true).map(|s| s.expect("unconditional read"))
}

/// A probe publishes its refs and run screen only if accepted before its deadline.
fn read_if(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    by: Option<Instant>,
    accept: &dyn Fn(&Screen) -> bool,
) -> Result<Option<Screen>, String> {
    let Elements {
        app,
        size,
        items: els,
        keyboard,
        cut,
        offscreen,
        scrollable,
    } = elements(data, here, d, 0, by)?;
    let udid = d.udid.as_str();
    let mut refs = lock(&REFS);
    let refs = refs
        .get_or_insert_default()
        .entry((me.into(), udid.into()))
        .or_default();
    // Another app in front: none of the last one's refs name anything in it.
    let live = if refs.app == app { &refs.live[..] } else { &[] };
    let mut next = refs.next;
    let mut items: Vec<(u32, El)> = vec![];
    for el in &els {
        let taken = |n: &u32| items.iter().any(|(m, _)| m == n);
        let one =
            |e: &El| e.who() == el.who() && (2..4).all(|i| (e.frame[i] - el.frame[i]).abs() <= 2.0);
        // A layout shift (the keyboard coming up) moves everything: an element alone with its
        // role, name and size in both reads is still the same one.
        let alone = els.iter().filter(|e| one(e)).count() == 1
            && live.iter().filter(|(_, e)| one(e)).count() == 1;
        let r = match live
            .iter()
            .find(|(n, old)| (old.same(el) || alone && one(old)) && !taken(n))
        {
            Some((n, _)) => *n,
            None => {
                next += 1;
                next
            }
        };
        items.push((r, el.clone()));
    }
    let s = Screen {
        app,
        size,
        items,
        keyboard,
        cut,
        settled: false,
        owner: false,
        offscreen,
        scrollable,
        was: None,
        unread: None,
    };
    if !accept(&s) || by.is_some_and(|by| Instant::now() >= by || !here()) {
        return Ok(None);
    }
    refs.next = next;
    refs.app.clone_from(&s.app);
    refs.live.clone_from(&s.items);
    settle::keep(me, udid, &s);
    Ok(Some(s))
}

/// No app and nothing to read: the Home screen, whose icons the simulator doesn't expose.
const HOME: &str = "(no elements: the Home screen's icons can't be read. Start an app with `brigadier sim launch <bundle id|package>` or `brigadier sim open <url>`; if one is still opening, snapshot again)\n";

/// The whole screen as the agent reads it.
pub(super) fn shown(device: &str, s: &Screen) -> String {
    shown_with_ids(device, s, false)
}

fn shown_with_ids(device: &str, s: &Screen, ids: bool) -> String {
    // iOS names no app for the Home screen or a SpringBoard prompt (its label is blank or a space);
    // only a prompt has words of its own.
    let blank = s.app.trim().is_empty();
    let home = blank && !s.items.iter().any(|(_, e)| e.role == "StaticText");
    let mut out = format!(
        "{device} · {}\n",
        match blank {
            true if home => "the Home screen (no app in front)",
            true => "a system prompt (no app in front)",
            false => &s.app,
        }
    );
    for (r, e) in &s.items {
        out += &format!("e{r} {}", e.line());
        if ids && !e.id.is_empty() && e.id.len() <= 120 && !e.id.chars().any(char::is_control) {
            out += &format!(" id:{:?}", e.id);
        }
        out.push('\n');
    }
    if home && s.items.is_empty() {
        out += HOME;
    } else if home {
        out += "(the Home screen: tap an app's icon, or start one with `brigadier sim launch <bundle id|package>` or `brigadier sim open <url>`)\n";
    } else if s.items.is_empty() {
        out += "(no elements: the app may still be starting; snapshot again)\n";
    }
    if s.keyboard {
        out +=
            "(the keyboard is up: `brigadier sim type \"<text>\"` types into the focused field)\n";
    }
    if s.cut {
        out += "(cut at 600 elements)\n";
    }
    out.trim_end().into()
}

/// Opt-in projection only: every read still refreshes the full ref registry.
pub(super) fn snapshot(
    device: &str,
    s: &Screen,
    interactive: bool,
    query: Option<&str>,
    ids: bool,
) -> Result<String, String> {
    if !interactive && query.is_none() {
        return Ok(shown_with_ids(device, s, ids));
    }
    let area = query
        .map(|q| {
            if let Some(n) = q.strip_prefix('e').and_then(|n| n.parse::<u32>().ok()) {
                return s
                    .get(n)
                    .map(|e| e.frame)
                    .ok_or(format!("No ref {q} on the screen: snapshot again."));
            }
            let coords: Result<Vec<f64>, _> = q.split(',').map(str::parse).collect();
            match coords.as_deref() {
                Ok([x, y, w, h])
                    if [x, y, w, h].iter().all(|n| n.is_finite()) && *w > 0.0 && *h > 0.0 =>
                {
                    Ok([*x, *y, *w, *h])
                }
                _ => Err(
                    "--query takes a ref (e5) or an area x,y,width,height with positive size."
                        .into(),
                ),
            }
        })
        .transpose()?;
    let items = s
        .items
        .iter()
        .filter(|(_, e)| {
            let (x, y) = e.centre();
            (!interactive
                || (ACTS.contains(&e.role.as_str()) || e.role == "RadioButton")
                    && !e.state.contains(&"disabled"))
                && area.is_none_or(|[left, top, w, h]| {
                    x >= left && y >= top && x < left + w && y < top + h
                })
        })
        .cloned()
        .collect();
    let filtered = Screen {
        app: s.app.clone(),
        items,
        size: s.size,
        keyboard: s.keyboard,
        cut: s.cut,
        settled: s.settled,
        owner: s.owner,
        offscreen: s.offscreen,
        scrollable: s.scrollable,
        was: None,
        unread: None,
    };
    let mut out = shown_with_ids(device, &filtered, ids);
    if filtered.items.is_empty() && !s.items.is_empty() {
        out = out.replace(HOME.trim_end(), "(no elements match this snapshot filter)");
        out = out.replace(
            "(no elements: the app may still be starting; snapshot again)",
            "(no elements match this snapshot filter)",
        );
    }
    if s.offscreen > 0 {
        out += &format!(
            "\n(off-screen: {} elements; scroll to reveal them)",
            s.offscreen
        );
    } else if s.scrollable {
        out +=
            "\n(off-screen: scrollable content may continue beyond this read; scroll to reveal it)";
    }
    Ok(out)
}

/// `diff` where one of the two wasn't read.
const UNREAD: &str = "(the screen before it wasn't read, so what changed isn't known)";

/// What changed from `a` to `b`, a line each, at most 40.
pub(super) fn diff(a: &Screen, b: &Screen) -> String {
    if a.unread.is_some() || b.unread.is_some() {
        return UNREAD.into();
    }
    let mut lines = vec![];
    if a.app.trim() != b.app.trim() {
        lines.push(format!(
            "now in {}",
            if b.app.trim().is_empty() {
                "no app (the Home screen or a system prompt)"
            } else {
                &b.app
            }
        ));
    }
    for (r, e) in &b.items {
        match a.get(*r) {
            None => lines.push(format!("+ e{r} {}", e.line())),
            // What the agent reads: a frame's sub-point size alone would print the same line twice.
            Some(was) if was.line() != e.line() => {
                lines.push(format!("~ e{r} {} (was {})", e.line(), was.line()))
            }
            _ => {}
        }
    }
    for (r, e) in &a.items {
        if b.get(*r).is_none() {
            lines.push(format!("- e{r} {}", e.line()));
        }
    }
    if a.keyboard != b.keyboard {
        lines.push(format!(
            "the keyboard is {}",
            if b.keyboard { "up" } else { "down" }
        ));
    }
    if lines.is_empty() {
        return "Nothing on the screen changed.".into();
    }
    let more = lines.len().saturating_sub(40);
    lines.truncate(40);
    if more > 0 {
        lines.push(format!("… {more} more: snapshot for the whole screen"));
    }
    format!("Changed:\n{}", lines.join("\n"))
}
