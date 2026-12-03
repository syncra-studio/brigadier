//! A run on a page the lane binds: each step's target looked up just before it, what covers the
//! window looked for first, the step sent once and said as `Done:`, `Sent:` or `Not sent:`, then
//! one diff against the page as it was before the run (plan 4.23, engine).
#![cfg_attr(windows, allow(dead_code))]

use super::lane::{self, Snap, browser, on};
use super::window::state_args;
use super::{SECURE, Sess, Words, call};
use serde_json::{Value, json};
use std::cell::Cell;
use std::path::Path;
use std::time::{Duration, Instant};

#[path = "change.rs"]
mod change;
use change::{covered, listed, sheet};
#[path = "steps.rs"]
mod steps;

/// One run's whole time, its wait in line, waits and steps; and one wait's, unless `--for <s>`.
const DEADLINE: Duration = Duration::from_secs(100);
/// The roles a type step goes into; a contenteditable says it's editable.
const FIELDS: [&str; 4] = ["textbox", "searchbox", "combobox", "spinbutton"];
const WAIT: Duration = Duration::from_secs(10);
/// The least time an acting call starts with: a warm click takes under 1 s, a cold one 5.
pub(super) const ACT: Duration = Duration::from_secs(3);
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

/// Whether the engine takes `w` on a page: a run, or one step alone.
pub(super) fn takes(w: &Words) -> bool {
    ["run", "click", "type", "scroll", "key", "menu", "drag"].contains(&w.verb)
        && !w.values.contains_key("--at")
}

/// `w`, a run or one step, on the session's page; a reply that sent nothing is a refusal.
pub(super) fn verb(
    data: &Path,
    me: &str,
    s: &mut Sess,
    w: &Words,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    let steps: Vec<Vec<String>> = match w.verb {
        "run" => w.rest.iter().map(|t| super::run::split(t)).collect(),
        _ => vec![
            (std::iter::once(&w.verb)
                .chain(&w.rest)
                .chain(w.flags.iter().filter(|f| **f != "--json")))
            .map(|t| t.to_string())
            .collect(),
        ],
    };
    let stdin = w.values.get("--stdin").map(|t| t.to_string());
    let text = run(data, me, s, &steps, stdin, rows, here);
    match text.starts_with("Not sent:") {
        true => Err(super::refuse(&text)),
        false => Ok(text),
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
        mute: Cell::new(false),
        old: Cell::new(false),
    };
    // Right after a read, its snapshot is the page's last, and its refs hold: a number goes to
    // its control without another. A name is looked up afresh, just before its step.
    let seen = s.page.as_ref().and_then(|p| p.seen.clone());
    // A --query read holds part of the page: the diff ends on the same part, or the rest reads as new.
    let part = (seen.is_some()).then(|| s.query.clone()).flatten();
    ctx.old.set(seen.is_some());
    let mut cur = match seen.map_or_else(|| ctx.snap(s, json!({})), Ok) {
        Ok(c) => c,
        Err(e) => return format!("Not sent: the page couldn't be read: {e}"),
    };
    let before = cur.clone();
    let mut lines = vec![];
    for (i, words) in steps.iter().enumerate() {
        let st = step(words);
        let why = match (
            super::holder::step(data, me, s, words, rows, here, until),
            here(),
            left(),
        ) {
            (_, false, _) => "Stop was pressed",
            (_, _, false) => "the run's 100 s were up",
            (false, ..) => "the user paused computer use in this chat",
            _ => "",
        };
        if !why.is_empty() {
            lines.push(format!("Not sent: step {} on: {why}.", i + 1));
            break;
        }
        let out = ctx.one(s, &st, &mut cur, &before, &mut stdin);
        // A wait next reads what the step did; steps aim by ref or name, so none hangs on a scroll.
        let next_waits = steps.get(i + 1).is_some_and(|w| w[0] == "wait") || st.verb == "scroll";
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
    // Nothing sent, nothing to diff.
    if lines
        .iter()
        .all(|l| l.starts_with("Not sent:") || l.starts_with("Steps "))
    {
        return format!(
            "{}\n({}; {} ms in all.)",
            lines.join("\n"),
            super::calls::spent(),
            start.elapsed().as_millis()
        );
    }
    // The diff ends on the part the run began on, unless a dialog now covers the page.
    let read = match part.and_then(|q| lane::part(data, me, s, Some(&q), &left).ok()) {
        Some(after) => {
            cur = after;
            true
        }
        None => ctx.fresh(s, &mut cur),
    };
    // A part against the whole reads as all changed: past the deadline the part can't be read.
    let diff = match (read, cur.part != before.part && cur.cover.is_none()) {
        (false, _) => "The page couldn't be read again after the run: read the window before anything else.".to_string(),
        (_, true) => "The page couldn't be read again as your read was before the run's 100 s ended: read the window before anything else.".to_string(),
        _ => change::diff(&before, &cur, !s.secure.is_empty()),
    };
    let diff = match ctx.mute.get() && read {
        true => format!(
            "A step's call went unanswered, so this read may be from before the page took it: read the window before anything else.\n{diff}"
        ),
        false => diff,
    };
    // What covers the page comes first, as in a read: a native sheet or dialog before its own.
    let diff = match &cur.cover {
        Some(c) if !cur.alert => format!("{c}\n{diff}"),
        _ => diff,
    };
    let over = call(data, "get_window_state", state_args(s, me), &left).ok();
    let diff = match over.and_then(|f| sheet(s, &f)) {
        Some(c) => format!("{c}\n{diff}"),
        None => diff,
    };
    // Numbers keep meaning the caller's last read: Cua orders controls anew after each action, and
    // a diff shows no whole order, so a number is refused once the page changed under it.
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
    /// A step's call went unanswered: a read after it may be from before the page took it.
    mute: Cell<bool>,
    /// `cur` is the caller's last read, not a snapshot of this run's.
    old: Cell<bool>,
}

impl Ctx<'_> {
    fn snap(&self, s: &mut Sess, extra: Value) -> Result<Snap, String> {
        lane::snap(self.data, self.me, s, extra, self.here)
    }

    /// Reads the page again when the last step left it unread; false when that read failed, so
    /// `cur` is from before the step.
    fn fresh(&self, s: &mut Sess, cur: &mut Snap) -> bool {
        if !self.stale.take() {
            return true;
        }
        self.old.set(false);
        self.snap(s, json!({})).map(|now| *cur = now).is_ok()
    }

    /// An acting call: it starts only with time left for it, and can't land after the run.
    fn send(&self, s: &mut Sess, tool: &str, args: Value) -> Result<Value, String> {
        if self.until.saturating_duration_since(Instant::now()) < ACT {
            return Err("too little of the run's 100 s is left for it to end in them.".into());
        }
        // Stop holds for each call that acts, its hover and its Return too: the driver checks it
        // last just before it sends.
        let here = || (self.stop)() && (self.here)();
        if !here() {
            return Err("Stopped.".into());
        }
        crate::computer::BY.set(Some(self.until));
        let done = browser(self.data, self.me, s, tool, on(s, args), &here).map_err(|e| e.1);
        crate::computer::BY.set(None);
        if done.as_ref().is_err_and(|e| e.starts_with("Sent")) {
            self.mute.set(true);
        }
        // Input a page took can't be called back: a call still unanswered at the end may yet land.
        match done {
            Err(e) if e.starts_with("Sent") && Instant::now() >= self.until => Err(
                "Sent, but the run's 100 s ended before the page answered, so it may still take effect: read the window before anything else.".into(),
            ),
            d => d,
        }
    }

    fn one(
        &self,
        s: &mut Sess,
        st: &Step,
        cur: &mut Snap,
        before: &Snap,
        stdin: &mut Option<String>,
    ) -> Out {
        let named = st
            .pos
            .first()
            .is_some_and(|w| matches!(aim(w), Aim::Name(_)));
        let wait = st.verb == "wait";
        if !wait
            && self.old.get()
            && (named || !["click", "type", "scroll", "pick"].contains(&st.verb))
        {
            self.stale.set(true);
            self.old.set(false);
        }
        if !wait {
            self.fresh(s, cur);
        }
        // What covers the window, afresh: a native sheet or dialog, then the page's own.
        let found = match call(
            self.data,
            "get_window_state",
            state_args(s, self.me),
            self.here,
        ) {
            Ok(f) => f,
            Err(e) => {
                return Out::No(
                    e["error"]
                        .as_str()
                        .unwrap_or("The window couldn't be read.")
                        .into(),
                );
            }
        };
        // Password fields as the window has them now: Cua's page refs don't mark them.
        s.secure = (found["elements"].as_array().into_iter().flatten())
            .filter(|e| e["subrole"] == SECURE)
            .filter_map(|e| e["element_index"].as_u64())
            .collect();
        if let Some(why) = sheet(s, &found) {
            return Out::No(format!("{}: {why}", st.verb));
        }
        if wait {
            self.stale.set(false);
            self.old.set(false);
            return self.wait(s, st, cur, before);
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
            return Out::No(format!(
                "{}: say which control, by number or \"name\".",
                st.verb
            ));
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
                if !s.secure.is_empty() {
                    return Out::No(
                        "this window holds a password field: ask the user to type in it.".into(),
                    );
                }
                let text = match st.pos.get(1).map(|t| t.to_string()).or_else(|| stdin.take()) {
                    Some(t) if !t.trim_end_matches(['\n', '\r']).is_empty() => t,
                    _ => return Out::No("type: give the text, as 'type 4 \"hello\"', or pipe it in for one type step.".into()),
                };
                let text = text.trim_end_matches(['\n', '\r']).to_string();
                // Typing goes into a field only: Cua would type into a button too.
                if !FIELDS.contains(&c.role.as_str()) && !(c.states["editable"].is_string()) {
                    return Out::No(format!(
                        "{what} isn't a field to type into. Read again and give the field's number or name."
                    ));
                }
                // A native dropdown picks the option so named; Cua refuses any other before changing it.
                if c.role == "combobox"
                    && !st.flags.contains(&"--submit")
                    && let Out::Done(l) = self.select(s, &c.r, &text, &what)
                {
                    self.stale.set(true);
                    return Out::Done(l);
                }
                self.typed(s, cur, i, &text, st.flags.contains(&"--submit"), &what)
            }
            _ => self.scroll(s, st, &c.r, &what, cur),
        };
        // The page after the step is the next one's, and the run's end; a click read it already.
        // A part a query read is no step's page.
        // A step whose own read after it failed left it unread too, as does one that wasn't Done:
        // its call may have gone unanswered, with no read after it.
        self.stale.set(
            self.stale.get()
                || !matches!(out, Out::Done(_))
                || !["click", "pick", "type", "scroll"].contains(&st.verb)
                || (st.verb == "pick" && st.pos.len() > 1)
                || cur.part.is_some(),
        );
        out
    }

    /// Control `a` on the page now: a number is the control the caller's read showed, still that
    /// control; a name must match one.
    fn target(&self, s: &mut Sess, cur: &mut Snap, a: Aim, items: bool) -> Result<usize, Out> {
        match a {
            Aim::Num(n) => {
                let p = s.page.as_ref();
                let live = p.is_some_and(|p| p.seen.is_some());
                let shown = p.map(|p| p.shown.clone()).unwrap_or_default();
                let Some(was) = shown.get(n.wrapping_sub(1)).cloned() else {
                    return Err(Out::No(format!(
                        "[{n}] isn't in your last read: read again."
                    )));
                };
                if super::holder::stale(self.me, s.pid) {
                    return Err(Out::No(format!(
                        "[{n}]: another chat acted in {} since your last read, so your numbers may point elsewhere now: read it again.",
                        s.app
                    )));
                }
                // Cua acts on a ref's node whatever it became, and its refs die at the next
                // snapshot: the node, read alone, must still be the control so named.
                let now = (live.then(|| self.snap(s, json!({"scope_ref": was.r})).ok())).flatten();
                // An earlier step's read voided the refs: the page, read as the caller read it,
                // must read the same, control for control, for its numbers to name their controls.
                let q = s.query.clone();
                let again = (!live)
                    .then(|| lane::part(self.data, self.me, s, q.as_deref(), self.here).ok());
                if let Some(a) = again.flatten().filter(|a| steps::same(&a.ctls, &shown)) {
                    // Rows match by place there, and twins that swapped places read the same.
                    if steps::twinned(&a.ctls, n - 1) {
                        return Err(Out::No(format!(
                            "[{n}]: a step before it in this run read the page anew, and another control there is also {} \"{}\", so the number can't be matched to its control. Read again, and start the next run with the click.",
                            was.role, was.name
                        )));
                    }
                    *cur = a;
                    return Ok(n - 1);
                }
                match now.and_then(|n| n.root(was.shape()).cloned()) {
                    Some(c) if cur.ctls.get(n - 1).is_some_and(|k| k.shape() == c.shape()) => {
                        cur.ctls[n - 1].r = c.r;
                        Ok(n - 1)
                    }
                    _ if cur.cover.is_some() => Err(Out::No(format!(
                        "[{n}] is under what covers the page.{}",
                        covered(s, cur)
                    ))),
                    _ => Err(Out::No(format!(
                        "[{n}]: the page changed since your read, so nothing was sent. Read again, or name the control in quotes, as click \"Send\"."
                    ))),
                }
            }
            Aim::Name(name) => {
                const ITEMS: [&str; 4] =
                    ["menuitem", "menuitemradio", "menuitemcheckbox", "option"];
                let all = cur.named(&name);
                let found: Vec<usize> = match items {
                    true => all
                        .into_iter()
                        .filter(|&i| ITEMS.contains(&cur.ctls[i].role.as_str()))
                        .collect(),
                    false => all,
                };
                match found.len() {
                    1 => Ok(found[0]),
                    0 if items => Err(Out::No(format!(
                        "no open menu shows \"{name}\": open it first.{}",
                        covered(s, cur)
                    ))),
                    0 => Err(Out::No(format!(
                        "no control on the page is named \"{name}\".{}",
                        match cur.cover {
                            Some(_) => covered(s, cur),
                            None => " Read it to see what is.".into(),
                        }
                    ))),
                    n => Err(Out::No(format!(
                        "\"{name}\" names {n} controls; say which by number:\n{}",
                        listed(s, cur, &found)
                    ))),
                }
            }
        }
    }
}
