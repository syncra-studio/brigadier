//! A run on a page the lane binds: each step's target looked up just before it, what covers the
//! window looked for first, the step sent once and said as `Done:`, `Sent:` or `Not sent:`, then
//! one diff against the page as it was before the run (plan 4.23, engine).
#![cfg_attr(windows, allow(dead_code))]

use super::lane::{self, Snap, browser, on};
use super::page::dialog;
use super::window::state_args;
use super::{SECURE, SESSIONS, Sess, call, lock, words};
use serde_json::{Value, json};
use std::cell::Cell;
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

/// One run's whole time, its wait in line, waits and steps; and one wait's, unless `--for <s>`.
const DEADLINE: Duration = Duration::from_secs(100);
const WAIT: Duration = Duration::from_secs(10);
/// Between two looks of a wait: the page is read, never slept on blind.
const POLL: Duration = Duration::from_millis(100);

thread_local! {
    /// The run's deadline, set before its wait in line: a lone step has its own 100 s.
    pub(super) static UNTIL: Cell<Option<Instant>> = const { Cell::new(None) };
}

enum Out {
    Done(String),
    Sent(String),
    No(String),
}

/// What a step names: a control of the read last shown, or one by name, looked up now.
enum Aim {
    Num(usize),
    Name(String),
}

/// A step's words: its verb, then positionals and options.
struct Step<'a> {
    verb: &'a str,
    pos: Vec<&'a str>,
    flags: Vec<&'a str>,
    value: Option<(&'a str, &'a str)>,
}

fn step(words: &[String]) -> Step<'_> {
    let mut st = Step {
        verb: words.first().map_or("", String::as_str),
        pos: vec![],
        flags: vec![],
        value: None,
    };
    let mut it = words.iter().skip(1).map(String::as_str);
    while let Some(w) = it.next() {
        match w {
            "--for" | "--pages" => st.value = it.next().map(|v| (w, v)),
            _ if w.starts_with("--") => st.flags.push(w),
            _ => st.pos.push(w),
        }
    }
    st
}

fn aim(word: &str) -> Aim {
    match word.trim_matches(['[', ']']).parse::<usize>() {
        Ok(n) => Aim::Num(n),
        Err(_) => Aim::Name(word.to_string()),
    }
}

/// Runs `steps` on the session's page. `stdin` is the text of a type step that gives none.
#[allow(clippy::too_many_arguments)]
pub(super) fn run(
    data: &Path,
    me: &str,
    s: &mut Sess,
    steps: &[Vec<String>],
    mut stdin: Option<String>,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> String {
    let start = Instant::now();
    let until = UNTIL.take().unwrap_or(start + DEADLINE);
    // Each call of a step takes what is left of the deadline; Stop waits for the step's end.
    let left = || Instant::now() < until;
    let ctx = Ctx {
        data,
        me,
        rows,
        here: &left,
        stop: here,
        until,
        stale: Cell::new(false),
    };
    let mut cur = match ctx.snap(s, json!({})) {
        Ok(c) => c,
        Err(e) => return format!("Not sent: the page couldn't be read: {e}"),
    };
    let before = cur.clone();
    let mut lines = vec![];
    for (i, words) in steps.iter().enumerate() {
        let st = step(words);
        let why = match (here(), left()) {
            (false, _) => "Stop was pressed",
            (_, false) => "the run's 100 s were up",
            _ => "",
        };
        if !why.is_empty() {
            lines.push(format!("Not sent: step {} on: {why}.", i + 1));
            break;
        }
        let out = ctx.one(s, &st, &mut cur, &mut stdin);
        let next_waits = steps.get(i + 1).is_some_and(|w| w[0] == "wait");
        let (line, go) = match out {
            Out::Done(l) => (format!("Done: {l}"), true),
            Out::Sent(l) => (format!("Sent: {l}"), next_waits),
            Out::No(l) => (format!("Not sent: {l}"), false),
        };
        lines.push(line);
        if !go {
            if i + 1 < steps.len() {
                lines.push(format!("Steps {} on weren't sent.", i + 2));
            }
            break;
        }
    }
    ctx.fresh(s, &mut cur);
    let diff = diff(&before, &cur);
    // The page as it ends is the read the caller was shown: numbers mean its controls.
    if s.page.is_some() {
        lane::show(s, &cur);
    }
    format!(
        "{}\n{diff}\n({}; {} ms in all.)",
        lines.join("\n"),
        super::calls::spent(),
        start.elapsed().as_millis()
    )
}

struct Ctx<'a> {
    data: &'a Path,
    me: &'a str,
    rows: &'a dyn Fn() -> Vec<Value>,
    /// False once the run's deadline passed.
    here: &'a dyn Fn() -> bool,
    /// False once the user pressed Stop.
    stop: &'a dyn Fn() -> bool,
    until: Instant,
    /// The page changed since `cur` was read: read it before it's next needed.
    stale: Cell<bool>,
}

impl Ctx<'_> {
    fn snap(&self, s: &mut Sess, extra: Value) -> Result<Snap, String> {
        lane::snap(self.data, self.me, s, extra, self.here)
    }

    fn fresh(&self, s: &mut Sess, cur: &mut Snap) {
        if self.stale.take() {
            if let Ok(now) = self.snap(s, json!({})) {
                *cur = now;
            }
        }
    }

    fn send(&self, s: &Sess, tool: &str, args: Value) -> Result<Value, String> {
        browser(self.data, self.me, s, tool, on(s, args), self.here).map_err(|e| e.1)
    }

    fn one(&self, s: &mut Sess, st: &Step, cur: &mut Snap, stdin: &mut Option<String>) -> Out {
        if st.verb == "wait" {
            self.stale.set(false);
            return self.wait(s, st, cur);
        }
        self.fresh(s, cur);
        // What covers the window, afresh: a native sheet or dialog, then the page's own.
        let found = match call(self.data, "get_window_state", state_args(s, self.me), self.here) {
            Ok(f) => f,
            Err(e) => return Out::No(e["error"].as_str().unwrap_or("The window couldn't be read.").into()),
        };
        if dialog(&found) {
            s.page = None;
            return Out::No(format!(
                "{}: a native sheet or dialog covers the window. Read it (`brigadier computer read`) and answer it first.",
                st.verb
            ));
        }
        if cur.alert {
            return Out::No(cur.cover.clone().unwrap_or_default());
        }
        match st.verb {
            "click" | "type" | "scroll" | "pick" => {}
            "key" => return self.key(s, st, cur),
            "menu" => return self.menu(s, st, cur),
            "drag" => {
                return Out::No(format!(
                    "drag: {} is built on Chromium, where a background drag can crash it. Use its menus or keys, or ask the user.",
                    s.app
                ));
            }
            v => return Out::No(format!("`{v}` isn't a step.")),
        }
        // `pick "<item>"` opens nothing: it names an item of an open menu.
        let menu_pick = st.verb == "pick" && st.pos.len() == 1;
        let Some(word) = st.pos.first() else {
            return Out::No(format!("{}: say which control, by number or \"name\".", st.verb));
        };
        let i = match self.target(s, cur, aim(word), menu_pick) {
            Ok(i) => i,
            Err(out) => return out,
        };
        let c = cur.ctls[i].clone();
        let what = format!("[{}] {} {}", i + 1, c.role, json!(c.name));
        let out = match st.verb {
            "click" | "pick" if st.pos.len() < 2 => self.click(s, st, &c.r, &what, cur),
            "pick" => self.select(s, &c.r, st.pos[1], &what),
            "type" => {
                let tree = found["tree_markdown"].as_str().unwrap_or("");
                if !s.secure.is_empty() || tree.contains(SECURE) {
                    return Out::No("this window holds a password field: ask the user to type in it.".into());
                }
                let text = match st.pos.get(1).map(|t| t.to_string()).or_else(|| stdin.take()) {
                    Some(t) if !t.trim_end_matches(['\n', '\r']).is_empty() => t,
                    _ => return Out::No("type: give the text, as 'type 4 \"hello\"', or pipe it in for one type step.".into()),
                };
                let text = text.trim_end_matches(['\n', '\r']).to_string();
                // A native dropdown picks the option so named; Cua refuses any other before changing it.
                if c.role == "combobox" && !st.flags.contains(&"--submit") {
                    if let Out::Done(l) = self.select(s, &c.r, &text, &what) {
                        self.stale.set(true);
                        return Out::Done(l);
                    }
                }
                self.typed(s, &c.r, &text, st.flags.contains(&"--submit"), &what)
            }
            _ => self.scroll(s, st, &c.r, &what),
        };
        // The page after the step is the next one's, and the run's end; a click read it already.
        self.stale.set(!["click", "pick"].contains(&st.verb) || st.pos.len() > 1);
        out
    }

    /// Control `a` on the page now: a number holds while the page has the controls it was read
    /// with; a name must match one.
    fn target(&self, s: &mut Sess, cur: &Snap, a: Aim, items: bool) -> Result<usize, Out> {
        let cover = cur.cover.clone().map(|c| format!(" {c}")).unwrap_or_default();
        match a {
            Aim::Num(n) => {
                let shown = s.page.as_ref().map(|p| p.shown.clone()).unwrap_or_default();
                let same = shown.len() == cur.ctls.len()
                    && shown.iter().zip(&cur.ctls).all(|(a, b)| a.shape() == b.shape());
                match (n >= 1 && n <= shown.len(), same) {
                    (true, true) => Ok(n - 1),
                    (false, _) => Err(Out::No(format!("[{n}] isn't in your last read: read again."))),
                    (true, false) if !cover.is_empty() => Err(Out::No(format!(
                        "[{n}] is under what covers the page.{cover}\n{}",
                        listed(s, cur, &(0..cur.ctls.len()).collect::<Vec<_>>())
                    ))),
                    _ => Err(Out::No(format!(
                        "[{n}]: the page changed since your read, so nothing was sent. Read again, or name the control in quotes."
                    ))),
                }
            }
            Aim::Name(name) => {
                const ITEMS: [&str; 4] = ["menuitem", "menuitemradio", "menuitemcheckbox", "option"];
                let all = cur.named(&name);
                let found: Vec<usize> = match items {
                    true => all.into_iter().filter(|&i| ITEMS.contains(&cur.ctls[i].role.as_str())).collect(),
                    false => all,
                };
                match found.len() {
                    1 => Ok(found[0]),
                    0 if items => Err(Out::No(format!("no open menu shows \"{name}\": open it first.{cover}"))),
                    0 => Err(Out::No(format!("no control on the page is named \"{name}\".{cover} Read it to see what is."))),
                    n => Err(Out::No(format!(
                        "\"{name}\" names {n} controls; say which by number:\n{}",
                        listed(s, cur, &found)
                    ))),
                }
            }
        }
    }

    fn click(&self, s: &mut Sess, st: &Step, r: &str, what: &str, cur: &mut Snap) -> Out {
        let (verb, tool, args) = match (st.flags.contains(&"--double"), st.flags.contains(&"--right")) {
            (true, _) => ("Double-clicked", "browser_pointer", json!({"ref": r, "action": "double_click"})),
            (_, true) => ("Right-clicked", "browser_pointer", json!({"ref": r, "action": "right_click"})),
            _ => ("Clicked", "browser_click", json!({"ref": r})),
        };
        let line = format!("{verb} {what}");
        if let Err(no) = super::act::wait_for_user(self.data, s, self.here) {
            return Out::No(no["error"].as_str().unwrap_or("").into());
        }
        let done = match self.send(s, tool, args) {
            Ok(d) => d,
            Err(e) if e.starts_with("Sent") => return Out::Sent(format!("{line}: {e}")),
            Err(e) => return Out::No(format!("{line}: {e}")),
        };
        if done["dialog"]["present"] == true {
            return Out::Sent(format!(
                "{line}: the page opened its own alert, which computer use can't answer: ask the user to."
            ));
        }
        let confirmed = done["_text"].as_str().is_some_and(|t| t.contains("confirmed a target-state change"));
        let after = self.snap(s, json!({}));
        let moved = after.as_ref().is_ok_and(|a| changed(cur, a));
        if let Ok(a) = &after {
            *cur = a.clone();
        }
        match after {
            Ok(_) if confirmed || moved => Out::Done(format!("{line}: the page changed.")),
            Ok(_) => Out::Sent(format!(
                "{line}: nothing on the page changed. A control that shows only on hover takes no click until it shows: try another way to it, such as its row's menu, then read again."
            )),
            Err(e) => Out::Sent(format!("{line}, but the page couldn't be read after it: {e}")),
        }
    }

    fn select(&self, s: &Sess, r: &str, label: &str, what: &str) -> Out {
        let line = format!("Picked \"{label}\" in {what}");
        match self.send(s, "browser_select", json!({"ref": r, "label": label})) {
            Ok(_) => Out::Done(line),
            Err(e) => Out::No(format!("{line}: {e}")),
        }
    }

    /// Types `text` into ref `r`; Done once the field reads it back exactly, and a submit only
    /// once the field then empties.
    fn typed(&self, s: &mut Sess, r: &str, text: &str, submit: bool, what: &str) -> Out {
        let mut line = format!("Typed {} characters into {what}", text.chars().count());
        if let Err(no) = super::act::wait_for_user(self.data, s, self.here) {
            return Out::No(no["error"].as_str().unwrap_or("").into());
        }
        match self.send(s, "browser_type", json!({"ref": r, "text": text, "replace": true})) {
            Ok(_) => {}
            Err(e) if e.starts_with("Sent") => return Out::Sent(format!("{line}: {e}")),
            Err(e) => return Out::No(format!("{line}: {e}")),
        }
        let field = |s: &mut Sess, r: &str| self.snap(s, json!({"scope_ref": r})).ok();
        let Some(f) = field(s, r).filter(|f| holds(f, text)) else {
            return Out::Sent(format!("{line}, but the field doesn't read it back exactly. Read it before going on."));
        };
        if !submit {
            return Out::Done(format!("{line}: it reads back exactly."));
        }
        let Some(r) = f.ctls.first().map(|c| c.r.clone()) else {
            return Out::Sent(format!("{line}: it reads back, but Return wasn't pressed: the field can't be found again."));
        };
        // A newline as a key is a real Return even in a contenteditable, where inserted it's a line break.
        if let Err(e) = self.send(s, "browser_type", json!({"ref": r, "text": "\n", "mode": "keystrokes"})) {
            return Out::Sent(format!("{line}: it reads back, but Return wasn't pressed: {e}"));
        }
        line.push_str(" and pressed Return");
        match field(s, &r) {
            Some(f) if !holds(&f, text) => Out::Done(format!("{line}: submitted, the field emptied.")),
            _ => Out::Sent(format!("{line}, but the field still holds the text: read to see whether it went.")),
        }
    }

    fn scroll(&self, s: &Sess, st: &Step, r: &str, what: &str) -> Out {
        let Some(way) = st.pos.get(1).filter(|d| ["up", "down", "left", "right"].contains(*d)) else {
            return Out::No("scroll: say which way, up, down, left or right.".into());
        };
        let pages: f64 = st.value.filter(|v| v.0 == "--pages").and_then(|v| v.1.parse().ok()).unwrap_or(1.0f64).clamp(1.0, 10.0);
        // shortcut: a page is taken as 600 CSS px; read its viewport once Cua returns it on scroll.
        let d = 600.0 * pages * if ["up", "left"].contains(way) { -1.0 } else { 1.0 };
        let axis = if ["left", "right"].contains(way) { "delta_x" } else { "delta_y" };
        let line = format!("Scrolled {what} {way}");
        match self.send(s, "browser_pointer", json!({"ref": r, "action": "scroll", axis: d})) {
            Ok(_) => Out::Sent(line),
            Err(e) => Out::No(format!("{line}: {e}")),
        }
    }

    /// Return alone goes to a page, to the control that has focus.
    fn key(&self, s: &mut Sess, st: &Step, cur: &mut Snap) -> Out {
        let key = st.pos.first().copied().unwrap_or("");
        if !["return", "enter"].contains(&key.to_lowercase().as_str()) {
            let no = super::refuse(&format!(
                "{key}: {}'s page takes Return alone in the background. Click a button or pick a menu item instead.",
                s.app
            ));
            // The front lane sends it with the app in front, once the user says yes.
            return match super::front::key(self.data, self.me, s, key, no, self.here) {
                Ok(text) => Out::Sent(text.lines().next().unwrap_or("").to_string()),
                Err(e) => Out::No(e["error"].as_str().or(e["text"].as_str()).unwrap_or("").into()),
            };
        }
        let Some(c) = cur.ctls.iter().find(|c| c.states["focused"] == true).cloned() else {
            return Out::No("Return: nothing on the page has focus. Type into the field with --submit.".into());
        };
        if let Err(no) = super::act::wait_for_user(self.data, s, self.here) {
            return Out::No(no["error"].as_str().unwrap_or("").into());
        }
        let line = format!("Pressed Return in {} {}", c.role, json!(c.name));
        if let Err(e) = self.send(s, "browser_type", json!({"ref": c.r, "text": "\n", "mode": "keystrokes"})) {
            return Out::No(format!("{line}: {e}"));
        }
        match self.snap(s, json!({})) {
            Ok(after) => {
                let how = if changed(cur, &after) { "the page changed" } else { "nothing on the page changed" };
                *cur = after;
                Out::Sent(format!("{line}: {how}."))
            }
            Err(e) => Out::Sent(format!("{line}, but the page couldn't be read after it: {e}")),
        }
    }

    /// A menu bar item goes through accessibility, by the app's pid, as a lone `menu` does.
    fn menu(&self, s: &mut Sess, st: &Step, cur: &mut Snap) -> Out {
        let mut args = vec!["computer".to_string(), "menu".to_string()];
        args.extend(st.pos.iter().map(|p| p.to_string()));
        lock(&SESSIONS).insert(self.me.to_string(), Sess { batch: true, ..s.clone() });
        let done = words(&args).and_then(|w| super::verb(self.data, self.me, &w, self.rows, self.here));
        let page = s.page.take();
        *s = lock(&SESSIONS).get(self.me).cloned().unwrap_or_default();
        (s.page, s.batch) = (page, false);
        if let Ok(after) = self.snap(s, json!({})) {
            *cur = after;
        }
        match done {
            Ok(text) => Out::Sent(text.lines().next().unwrap_or("").to_string()),
            Err(e) => Out::No(e["error"].as_str().unwrap_or("").into()),
        }
    }

    /// `wait "<text>"`, `wait gone "<text>"`, `wait enabled "<name>"`: the page read until it
    /// shows that, to `--for <s>` (10 s) or the run's end.
    fn wait(&self, s: &mut Sess, st: &Step, cur: &mut Snap) -> Out {
        let (kind, what) = match st.pos[..] {
            ["gone", t] => ("gone", t),
            ["enabled", t] => ("enabled", t),
            [t] => ("text", t),
            _ => return Out::No("wait: say what for, as wait \"Sent\", wait gone \"Loading\" or wait enabled \"Send\".".into()),
        };
        let secs = st.value.filter(|v| v.0 == "--for").and_then(|v| v.1.parse::<f64>().ok()).unwrap_or(WAIT.as_secs_f64());
        let left = self.until.saturating_duration_since(Instant::now());
        let until = Duration::from_secs_f64(secs.clamp(0.0, 100.0)).min(left);
        let began = Instant::now();
        let mut cut = false;
        loop {
            if let Ok(now) = self.snap(s, json!({})) {
                let has = shows(&now, what);
                let met = match kind {
                    "gone" => now.complete && !has,
                    "enabled" => now.named(what).iter().any(|&i| now.ctls[i].states["disabled"] != true),
                    _ => has,
                };
                cut |= kind == "gone" && !now.complete;
                *cur = now;
                if met {
                    let t = began.elapsed().as_secs_f64();
                    return Out::Done(match kind {
                        "gone" => format!("\"{what}\" is gone ({t:.1} s)."),
                        "enabled" => format!("\"{what}\" is enabled ({t:.1} s)."),
                        _ => format!("\"{what}\" is there ({t:.1} s)."),
                    });
                }
            }
            if began.elapsed() >= until || !(self.here)() || !(self.stop)() {
                let why = if cut { " The page reads only in part, so its going can't be proved." } else { "" };
                return Out::No(format!("waited {:.0} s, and \"{what}\" wasn't {}.{why}", until.as_secs_f64(), match kind {
                    "gone" => "gone",
                    "enabled" => "enabled",
                    _ => "there",
                }));
            }
            thread::sleep(POLL);
        }
    }
}

/// Whether the page shows `text`: in its text or a control's name or value.
fn shows(snap: &Snap, text: &str) -> bool {
    snap.outline.contains(text)
        || (snap.ctls.iter()).any(|c| c.name.contains(text) || c.value.as_deref().is_some_and(|v| v.contains(text)))
}

/// Whether a field's own snapshot holds exactly `text`: as its value, or each line as its text.
fn holds(field: &Snap, text: &str) -> bool {
    let value = field.ctls.first().and_then(|c| c.value.as_deref());
    value == Some(text)
        || text.lines().filter(|l| !l.trim().is_empty()).all(|l| {
            field.outline.contains(&serde_json::to_string(l.trim()).unwrap_or_default())
        })
}

fn changed(a: &Snap, b: &Snap) -> bool {
    let key = |s: &Snap| {
        (s.ctls.iter())
            .map(|c| format!("{} {} {:?} {}", c.role, c.name, c.value, c.states))
            .collect::<Vec<_>>()
    };
    a.outline != b.outline || key(a) != key(b)
}

/// Controls `which` of `cur`, numbered as the caller now may use them.
fn listed(s: &mut Sess, cur: &Snap, which: &[usize]) -> String {
    lane::show(s, cur);
    let secret = !s.secure.is_empty();
    (which.iter())
        .map(|&i| cur.ctls[i].row(i + 1, secret))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The page's change over the run: controls come and gone, with the end's numbers, and text.
fn diff(before: &Snap, after: &Snap) -> String {
    const CAP: usize = 40;
    let plain = |c: &lane::Ctl| c.row(0, true).trim_start_matches("[0] ").to_string();
    let gone_from = |a: &[String], b: &[String]| -> Vec<usize> {
        let mut left: Vec<Option<&String>> = b.iter().map(Some).collect();
        (0..a.len())
            .filter(|&i| match left.iter().position(|x| *x == Some(&a[i])) {
                Some(j) => {
                    left[j] = None;
                    false
                }
                None => true,
            })
            .collect()
    };
    let (b, a): (Vec<String>, Vec<String>) = (
        before.ctls.iter().map(plain).collect(),
        after.ctls.iter().map(plain).collect(),
    );
    let mut out: Vec<String> = gone_from(&a, &b)
        .into_iter()
        .map(|i| format!("+ [{}] {}", i + 1, a[i]))
        .collect();
    out.extend(gone_from(&b, &a).into_iter().map(|i| format!("- {}", b[i])));
    let text = |s: &Snap| -> Vec<String> {
        const TEXT: [&str; 7] = ["statictext", "heading", "alert", "status", "dialog", "menu", "image"];
        (s.outline.lines())
            .map(|l| l.trim().trim_start_matches("- "))
            .filter(|l| TEXT.iter().any(|t| l.starts_with(&format!("{t} \""))))
            .map(|l| l.split(" [").next().unwrap_or(l).to_string())
            .collect()
    };
    let (tb, ta) = (text(before), text(after));
    out.extend(gone_from(&ta, &tb).into_iter().map(|i| format!("+ {}", ta[i])));
    out.extend(gone_from(&tb, &ta).into_iter().map(|i| format!("- {}", tb[i])));
    match out.len() {
        0 => "Nothing on the page changed over the run.".into(),
        n if n > CAP => format!(
            "Changed since the run began ({n} lines, the first {CAP}; read for the rest):\n{}",
            out[..CAP].join("\n")
        ),
        _ => format!("Changed since the run began:\n{}", out.join("\n")),
    }
}
