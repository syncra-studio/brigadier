//! The screen as elements with refs, as the browser's snapshot: `e<n>` names one element for as
//! long as it stays where it was with the same role and name (or is the only one with them), across reads and actions; a ref whose
//! element left or moved is refused, never guessed at. An action settles, then says what changed.

use super::lock;
use super::simctl::Device;
mod elements;
use elements::{Elements, elements};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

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

pub(super) struct Screen {
    pub app: String,
    pub size: (f64, f64),
    /// In reading order, each with its ref.
    pub items: Vec<(u32, El)>,
    pub keyboard: bool,
    pub cut: bool,
    pub settled: bool,
    pub offscreen: usize,
    pub scrollable: bool,
}

impl Screen {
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
}

/// Roles that do something when tapped, kept even with no words.
const ACTS: [&str; 10] = [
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
    let Elements { size, items, .. } = elements(data, &|| true, d, turn)?;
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
    let Elements {
        app,
        size,
        items: els,
        keyboard,
        cut,
        offscreen,
        scrollable,
    } = elements(data, here, d, 0)?;
    let udid = d.udid.as_str();
    let mut refs = lock(&REFS);
    let refs = refs
        .get_or_insert_default()
        .entry((me.into(), udid.into()))
        .or_default();
    // Another app in front: none of the last one's refs name anything in it.
    if refs.app != app {
        refs.live.clear();
        refs.app = app.clone();
    }
    let mut items: Vec<(u32, El)> = vec![];
    for el in &els {
        let taken = |n: &u32| items.iter().any(|(m, _)| m == n);
        let one =
            |e: &El| e.who() == el.who() && (2..4).all(|i| (e.frame[i] - el.frame[i]).abs() <= 2.0);
        // A layout shift (the keyboard coming up) moves everything: an element alone with its
        // role, name and size in both reads is still the same one.
        let alone = els.iter().filter(|e| one(e)).count() == 1
            && refs.live.iter().filter(|(_, e)| one(e)).count() == 1;
        let r = match refs
            .live
            .iter()
            .find(|(n, old)| (old.same(el) || alone && one(old)) && !taken(n))
        {
            Some((n, _)) => *n,
            None => {
                refs.next += 1;
                refs.next
            }
        };
        items.push((r, el.clone()));
    }
    refs.live = items.clone();
    Ok(Screen {
        app,
        size,
        items,
        keyboard,
        cut,
        settled: false,
        offscreen,
        scrollable,
    })
}

/// The whole screen as the agent reads it.
pub(super) fn shown(device: &str, s: &Screen) -> String {
    let mut out = format!(
        "{device} · {}\n",
        if s.app.is_empty() {
            "no app in front"
        } else {
            &s.app
        }
    );
    for (r, e) in &s.items {
        out += &format!("e{r} {}\n", e.line());
    }
    if s.items.is_empty() {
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
) -> Result<String, String> {
    if !interactive && query.is_none() {
        return Ok(shown(device, s));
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
        offscreen: s.offscreen,
        scrollable: s.scrollable,
    };
    let mut out = shown(device, &filtered);
    if filtered.items.is_empty() {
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

/// Reads until the screen has held its quiet window and the requested effect, within `most`.
#[allow(clippy::too_many_arguments)]
pub(super) fn settled(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    most: Duration,
    before: Option<&Screen>,
    want: Option<&dyn Fn(&Screen) -> bool>,
) -> Result<Screen, String> {
    let until = Instant::now() + most;
    thread::sleep(Duration::from_millis(250).min(most));
    // Between two windows Android has no app window for a moment: such a read is still changing.
    let mut last = loop {
        match read(data, here, me, d) {
            Err(_) if here() && Instant::now() + Duration::from_millis(250) < until => {
                thread::sleep(Duration::from_millis(250))
            }
            r => break r?,
        }
    };
    let mut quiet_since = Instant::now();
    let mut broad = before.is_some_and(|b| replaced(b, &last));
    // The deadline ends the waiting, not a read: under load one read can take seconds, and the
    // screen it reads back still counts, so a slow first read still gets one to compare with.
    loop {
        thread::sleep(Duration::from_millis(250));
        if !here() {
            return Ok(last);
        }
        match read(data, here, me, d) {
            Err(_) => quiet_since = Instant::now(),
            Ok(mut now) => {
                broad |= replaced(&last, &now);
                if now.app != last.app || now.keyboard != last.keyboard || now.key() != last.key() {
                    quiet_since = Instant::now();
                }
                now.settled = quiet_enough(&now, quiet_since.elapsed(), broad)
                    && want.is_none_or(|w| w(&now));
                last = now;
                if last.settled {
                    return Ok(last);
                }
            }
        }
        if Instant::now() >= until {
            return Ok(last);
        }
    }
}

fn quiet_enough(s: &Screen, quiet: Duration, broad: bool) -> bool {
    // Under five elements may be a splash screen: it must hold the long window. None proves nothing.
    let ms = if broad || s.items.len() < 5 {
        1500
    } else {
        500
    };
    !s.items.is_empty() && quiet >= Duration::from_millis(ms)
}

/// Most semantic identities were replaced; movement alone isn't a new screen.
fn replaced(a: &Screen, b: &Screen) -> bool {
    if a.app != b.app {
        return true;
    }
    let mut remaining: Vec<_> = a.items.iter().map(|(_, e)| e.who()).collect();
    let mut shared = 0;
    for (_, e) in &b.items {
        if let Some(i) = remaining.iter().position(|who| *who == e.who()) {
            remaining.swap_remove(i);
            shared += 1;
        }
    }
    shared * 2 < a.items.len().max(b.items.len())
}

/// What changed from `a` to `b`, a line each, at most 40.
pub(super) fn diff(a: &Screen, b: &Screen) -> String {
    let mut lines = vec![];
    if a.app != b.app {
        lines.push(format!(
            "now in {}",
            if b.app.is_empty() { "no app" } else { &b.app }
        ));
    }
    for (r, e) in &b.items {
        match a.get(*r) {
            None => lines.push(format!("+ e{r} {}", e.line())),
            Some(was) if was != e => {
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
