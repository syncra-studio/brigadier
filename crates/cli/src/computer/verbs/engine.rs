//! A run on a page the lane binds: each step's target looked up just before it, what covers the
//! window looked for first, the step sent once and said as `Done:`, `Sent:` or `Not sent:`, then
//! one diff against the page as it was before the run (plan 4.23, engine).
#![cfg_attr(windows, allow(dead_code))]

use super::lane::{self, Snap, browser, on};
use super::page::dialog;
use super::window::state_args;
use super::{SECURE, Sess, Words, call};
use serde_json::{Value, json};
use std::cell::Cell;
use std::path::Path;
use std::time::{Duration, Instant};

#[path = "steps.rs"]
mod steps;

/// One run's whole time, its wait in line, waits and steps; and one wait's, unless `--for <s>`.
const DEADLINE: Duration = Duration::from_secs(100);
/// The roles a type step goes into; a contenteditable says it's editable.
const FIELDS: [&str; 4] = ["textbox", "searchbox", "combobox", "spinbutton"];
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
    ctx.fresh(s, &mut cur);
    if let Some(after) = part.and_then(|q| ctx.snap(s, json!({"query": q})).ok()) {
        cur = after;
    }
    let diff = diff(&before, &cur, !s.secure.is_empty());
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
    /// `cur` is the caller's last read, not a snapshot of this run's.
    old: Cell<bool>,
}

impl Ctx<'_> {
    fn snap(&self, s: &mut Sess, extra: Value) -> Result<Snap, String> {
        lane::snap(self.data, self.me, s, extra, self.here)
    }

    fn fresh(&self, s: &mut Sess, cur: &mut Snap) {
        if self.stale.take() {
            self.old.set(false);
            if let Ok(now) = self.snap(s, json!({})) {
                *cur = now;
            }
        }
    }

    fn send(&self, s: &Sess, tool: &str, args: Value) -> Result<Value, String> {
        browser(self.data, self.me, s, tool, on(s, args), self.here).map_err(|e| e.1)
    }

    fn one(
        &self,
        s: &mut Sess,
        st: &Step,
        cur: &mut Snap,
        before: &Snap,
        stdin: &mut Option<String>,
    ) -> Out {
        if st.verb == "wait" {
            self.stale.set(false);
            self.old.set(false);
            return self.wait(s, st, cur, before);
        }
        let named = st
            .pos
            .first()
            .is_some_and(|w| matches!(aim(w), Aim::Name(_)));
        if self.old.get() && (named || !["click", "type", "scroll", "pick"].contains(&st.verb)) {
            self.stale.set(true);
            self.old.set(false);
        }
        self.fresh(s, cur);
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
        self.stale.set(
            !["click", "pick", "type", "scroll"].contains(&st.verb)
                || (st.verb == "pick" && st.pos.len() > 1),
        );
        out
    }

    /// Control `a` on the page now: a number holds while the page has the controls it was read
    /// with; a name must match one.
    fn target(&self, s: &mut Sess, cur: &Snap, a: Aim, items: bool) -> Result<usize, Out> {
        let cover = cur
            .cover
            .clone()
            .map(|c| format!(" {c}"))
            .unwrap_or_default();
        match a {
            Aim::Num(n) => {
                let shown = s.page.as_ref().map(|p| p.shown.clone()).unwrap_or_default();
                let same = shown.len() == cur.ctls.len()
                    && shown
                        .iter()
                        .zip(&cur.ctls)
                        .all(|(a, b)| a.shape() == b.shape());
                match (n >= 1 && n <= shown.len(), same) {
                    (true, true) => Ok(n - 1),
                    (false, _) => Err(Out::No(format!(
                        "[{n}] isn't in your last read: read again."
                    ))),
                    (true, false) if !cover.is_empty() => Err(Out::No(format!(
                        "[{n}] is under what covers the page.{cover}\n{}",
                        listed(s, cur, &(0..cur.ctls.len()).collect::<Vec<_>>())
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
                        "no open menu shows \"{name}\": open it first.{cover}"
                    ))),
                    0 => Err(Out::No(format!(
                        "no control on the page is named \"{name}\".{cover} Read it to see what is."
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

/// Controls `which` of `cur`, numbered as the caller now may use them.
fn listed(s: &mut Sess, cur: &Snap, which: &[usize]) -> String {
    lane::show(s, cur);
    let secret = !s.secure.is_empty();
    (which.iter())
        .map(|&i| cur.ctls[i].row(i + 1, secret))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The page's change over the run: controls come and gone, and text; by name, as numbers need a read.
fn diff(before: &Snap, after: &Snap, secret: bool) -> String {
    const CAP: usize = 40;
    let plain = |c: &lane::Ctl| c.row(0, secret).trim_start_matches("[0] ").to_string();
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
        .map(|i| format!("+ {}", a[i]))
        .collect();
    out.extend(gone_from(&b, &a).into_iter().map(|i| format!("- {}", b[i])));
    let text = |s: &Snap| -> Vec<String> {
        const TEXT: [&str; 7] = [
            "statictext",
            "heading",
            "alert",
            "status",
            "dialog",
            "menu",
            "image",
        ];
        (s.outline.lines())
            .map(|l| l.trim().trim_start_matches("- "))
            .filter(|l| TEXT.iter().any(|t| l.starts_with(&format!("{t} \""))))
            .map(|l| l.split(" [").next().unwrap_or(l).to_string())
            .collect()
    };
    let (tb, ta) = (text(before), text(after));
    out.extend(
        gone_from(&ta, &tb)
            .into_iter()
            .map(|i| format!("+ {}", ta[i])),
    );
    out.extend(
        gone_from(&tb, &ta)
            .into_iter()
            .map(|i| format!("- {}", tb[i])),
    );
    match out.len() {
        0 => "Nothing on the page changed over the run.".into(),
        n if n > CAP => format!(
            "Changed since the run began ({n} lines, the first {CAP}; read for the rest):\n{}",
            out[..CAP].join("\n")
        ),
        _ => format!("Changed since the run began:\n{}", out.join("\n")),
    }
}
