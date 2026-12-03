//! The steps of a run on a page (engine.rs): each sent once, its outcome read back.

use super::super::lane::{self, Snap};
use super::super::page::clockless;
use super::super::{SESSIONS, Sess, lock, words};
use super::{Ctx, Out, POLL, Step, WAIT};
use serde_json::json;
use std::thread;
use std::time::{Duration, Instant};

impl Ctx<'_> {
    pub(super) fn click(
        &self,
        s: &mut Sess,
        st: &Step,
        r: &str,
        what: &str,
        cur: &mut Snap,
    ) -> Out {
        let (verb, tool, args) = match (
            st.flags.contains(&"--double"),
            st.flags.contains(&"--right"),
        ) {
            (true, _) => (
                "Double-clicked",
                "browser_pointer",
                json!({"ref": r, "action": "double_click"}),
            ),
            (_, true) => (
                "Right-clicked",
                "browser_pointer",
                json!({"ref": r, "action": "right_click"}),
            ),
            _ => ("Clicked", "browser_click", json!({"ref": r})),
        };
        let line = format!("{verb} {what}");
        if let Err(no) = super::super::act::wait_for_user(self.data, s, self.here) {
            return Out::No(no["error"].as_str().unwrap_or("").into());
        }
        let done = match self.send(s, tool, args) {
            Ok(d) => d,
            Err(e) => return failed(&line, e),
        };
        if done["dialog"]["present"] == true {
            return Out::Sent(format!(
                "{line}: the page opened its own alert, which computer use can't answer: ask the user to."
            ));
        }
        // shortcut: after a reused read, a change the page made itself since counts as the click's;
        // upgrade with a cheap probe before the click once Cua offers one.
        let confirmed = done["_text"]
            .as_str()
            .is_some_and(|t| t.contains("confirmed a target-state change"));
        // The same kind of read as before it: a part a query read against the whole reads as changed.
        let q = cur.part.clone();
        let after = lane::part(self.data, self.me, s, q.as_deref(), self.here);
        let moved = after.as_ref().is_ok_and(|a| changed(cur, a));
        if let Ok(a) = &after {
            *cur = a.clone();
        }
        match after {
            Ok(_) if moved => Out::Done(format!("{line}: the page changed.")),
            // The driver saw the control change, yet the page reads as before: a menu that shut again.
            Ok(_) if confirmed => Out::Sent(format!(
                "{line}: the control took it, but the page reads as it did before. Read again before relying on it."
            )),
            Ok(_) => Out::Sent(format!(
                "{line}: nothing on the page changed. Read again before relying on it."
            )),
            Err(e) => Out::Sent(format!(
                "{line}, but the page couldn't be read after it: {e}"
            )),
        }
    }

    pub(super) fn select(&self, s: &mut Sess, r: &str, label: &str, what: &str) -> Out {
        let line = format!("Picked \"{label}\" in {what}");
        match self.send(s, "browser_select", json!({"ref": r, "label": label})) {
            Ok(_) => Out::Done(line),
            Err(e) => failed(&line, e),
        }
    }

    /// Types `text` into control `i` of `cur`; Done once the field reads it back exactly, and a
    /// submit only once the field then lets the text go. Each read after is the whole page's: it's
    /// the next step's too.
    pub(super) fn typed(
        &self,
        s: &mut Sess,
        cur: &mut Snap,
        i: usize,
        text: &str,
        submit: bool,
        what: &str,
    ) -> Out {
        let mut line = format!("Typed {} characters into {what}", text.chars().count());
        if let Err(no) = super::super::act::wait_for_user(self.data, s, self.here) {
            return Out::No(no["error"].as_str().unwrap_or("").into());
        }
        let r = cur.ctls[i].r.clone();
        match self.send(
            s,
            "browser_type",
            json!({"ref": r, "text": text, "replace": true}),
        ) {
            Ok(_) => {}
            Err(e) => return failed(&line, e),
        }
        let field = cur.ctls[i].clone();
        // The typed node itself, read alone: another field of its name never stands in for it.
        let own = |s: &mut Sess, r: &str| -> Result<Option<lane::Ctl>, String> {
            let n = self.snap(s, json!({"scope_ref": r}))?;
            Ok(n.root(field.shape())
                .filter(|f| holds(f, &n, text))
                .cloned())
        };
        // The whole page again, for the steps after it: a scoped read is no page.
        let full = |s: &mut Sess, cur: &mut Snap| {
            let a = self.snap(s, json!({}));
            self.stale.set(a.is_err());
            a.map(|a| *cur = a).ok();
        };
        let f = match own(s, &r) {
            Ok(Some(f)) => f,
            got => {
                full(s, cur);
                let why = match got {
                    Ok(_) => "the field doesn't read it back exactly",
                    Err(_) => "the page couldn't be read after it",
                };
                return Out::Sent(format!("{line}, but {why}. Read it before going on."));
            }
        };
        if !submit {
            full(s, cur);
            return Out::Done(format!("{line}: it reads back exactly."));
        }
        // A newline as a key is a real Return even in a contenteditable, where inserted it's a line break.
        if let Err(e) = self.send(
            s,
            "browser_type",
            json!({"ref": f.r, "text": "\n", "mode": "keystrokes"}),
        ) {
            full(s, cur);
            // A Return sent and unanswered went: say so, as `key Return` does.
            return match e.starts_with("Sent") {
                true if e.contains("100 s") => Out::Sent(format!(
                    "{line} and sent Return, but {}",
                    e.trim_start_matches("Sent, but ")
                )),
                true => Out::Sent(format!(
                    "{line} and sent Return, but the page didn't answer in time: read the window before anything else."
                )),
                false => Out::Sent(format!(
                    "{line}: it reads back, but Return wasn't pressed: {e}"
                )),
            };
        }
        line.push_str(" and pressed Return");
        let kept = own(s, &f.r);
        full(s, cur);
        match kept {
            Ok(None) => Out::Done(format!("{line}: submitted, the field let the text go.")),
            Ok(Some(_)) => Out::Sent(format!(
                "{line}, but the field still holds the text: read to see whether it went."
            )),
            Err(e) => Out::Sent(format!(
                "{line}, but the page couldn't be read after it: {e}"
            )),
        }
    }

    pub(super) fn scroll(
        &self,
        s: &mut Sess,
        st: &Step,
        r: &str,
        what: &str,
        cur: &mut Snap,
    ) -> Out {
        let Some(way) = st
            .pos
            .get(1)
            .filter(|d| ["up", "down", "left", "right"].contains(*d))
        else {
            return Out::No("scroll: say which way, up, down, left or right.".into());
        };
        let pages: f64 = st
            .value
            .filter(|v| v.0 == "--pages")
            .and_then(|v| v.1.parse().ok())
            .unwrap_or(1.0f64)
            .clamp(1.0, 10.0);
        // shortcut: a page is taken as 600 CSS px; read its viewport once Cua returns it on scroll.
        let d = 600.0
            * pages
            * if ["up", "left"].contains(way) {
                -1.0
            } else {
                1.0
            };
        let axis = if ["left", "right"].contains(way) {
            "delta_x"
        } else {
            "delta_y"
        };
        let line = format!("Scrolled {what} {way}");
        match self.send(
            s,
            "browser_pointer",
            json!({"ref": r, "action": "scroll", axis: d}),
        ) {
            Ok(_) => self.seen(s, cur, line),
            Err(e) => failed(&line, e),
        }
    }

    /// A step's outcome by the page after it: Done once it changed, else Sent, as it may yet.
    fn seen(&self, s: &mut Sess, cur: &mut Snap, line: String) -> Out {
        // The same kind of read as before it, as a click's: a part against the whole reads as changed.
        let q = cur.part.clone();
        match lane::part(self.data, self.me, s, q.as_deref(), self.here) {
            Ok(after) if changed(cur, &after) => {
                *cur = after;
                Out::Done(format!("{line}: the page changed."))
            }
            Ok(after) => {
                *cur = after;
                Out::Sent(format!(
                    "{line}: nothing on the page changed. Read again before relying on it."
                ))
            }
            Err(e) => Out::Sent(format!(
                "{line}, but the page couldn't be read after it: {e}"
            )),
        }
    }

    /// Return alone goes to a page, to the control that has focus.
    pub(super) fn key(&self, s: &mut Sess, st: &Step, cur: &mut Snap) -> Out {
        let key = st.pos.first().copied().unwrap_or("");
        if !["return", "enter"].contains(&key.to_lowercase().as_str()) {
            let no = super::super::refuse(&format!(
                "{key}: {}'s page takes Return alone in the background. Click a button or pick a menu item instead.",
                s.app
            ));
            // The front lane sends it with the app in front, once the user says yes.
            // Its card may wait past the turn's end: then nothing is sent.
            let here = || (self.stop)() && (self.here)();
            // The accessibility read that checks a step in front voids the page's numbers: the
            // window stays paged, its numbers the caller's read, still checked control by control.
            let page = s.page.clone();
            let sent = super::super::front::key(self.data, self.me, s, key, no, &here);
            if page.is_some() {
                s.page = page;
            }
            return match sent {
                Ok(text) => Out::Sent(text.lines().next().unwrap_or("").to_string()),
                Err(_) if !(self.here)() => Out::No("the run's 100 s were up.".into()),
                Err(e) => Out::No(
                    (e["error"].as_str().or(e["text"].as_str()))
                        .unwrap_or("")
                        .trim_start_matches("Not sent: ")
                        .into(),
                ),
            };
        }
        let Some(c) = cur
            .ctls
            .iter()
            .find(|c| c.states["focused"] == true)
            .cloned()
        else {
            return Out::No(
                "Return: nothing on the page has focus. Type into the field with --submit.".into(),
            );
        };
        if let Err(no) = super::super::act::wait_for_user(self.data, s, self.here) {
            return Out::No(no["error"].as_str().unwrap_or("").into());
        }
        let line = format!("Pressed Return in {} {}", c.role, json!(c.name));
        if let Err(e) = self.send(
            s,
            "browser_type",
            json!({"ref": c.r, "text": "\n", "mode": "keystrokes"}),
        ) {
            return failed(&line, e);
        }
        self.seen(s, cur, line)
    }

    /// A menu bar item goes through accessibility, by the app's pid, as a lone `menu` does.
    pub(super) fn menu(&self, s: &mut Sess, st: &Step, cur: &mut Snap) -> Out {
        let mut args = vec!["computer".to_string(), "menu".to_string()];
        args.extend(st.pos.iter().map(|p| p.to_string()));
        // Unbound meanwhile, else the menu would come back here.
        let page = s.page.take();
        lock(&SESSIONS).insert(
            self.me.to_string(),
            Sess {
                batch: true,
                ..s.clone()
            },
        );
        let done = words(&args)
            .and_then(|w| super::super::verb(self.data, self.me, &w, self.rows, self.here));
        *s = lock(&SESSIONS).get(self.me).cloned().unwrap_or_default();
        (s.page, s.batch) = (page, false);
        match done {
            Ok(text) => {
                let line = text.lines().next().unwrap_or("").trim_end_matches('.');
                self.seen(s, cur, line.to_string())
            }
            Err(e) => Out::No(e["error"].as_str().unwrap_or("").into()),
        }
    }

    /// `wait "<text>"`, `wait gone "<text>"`, `wait enabled "<name>"`: the page read until it
    /// shows that, to `--for <s>` (10 s) or the run's end.
    pub(super) fn wait(&self, s: &mut Sess, st: &Step, cur: &mut Snap, before: &Snap) -> Out {
        let (kind, what) = match st.pos[..] {
            ["gone", t] => ("gone", t),
            ["enabled", t] => ("enabled", t),
            [t] => ("text", t),
            _ => return Out::No("wait: say what for, as wait \"Sent\", wait gone \"Loading\" or wait enabled \"Send\".".into()),
        };
        let secs = st
            .value
            .filter(|v| v.0 == "--for")
            .and_then(|v| v.1.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .unwrap_or(WAIT.as_secs_f64());
        let left = self.until.saturating_duration_since(Instant::now());
        let until = Duration::from_secs_f64(secs.clamp(0.0, 100.0)).min(left);
        let began = Instant::now();
        let mut cut = false;
        loop {
            if let Ok(now) = self.snap(s, json!({})) {
                let has = shows(&now, what);
                let met = match kind {
                    "gone" => now.complete && !has,
                    "enabled" => now
                        .named(what)
                        .iter()
                        .any(|&i| now.ctls[i].states["disabled"] != true),
                    _ => has,
                };
                cut |= kind == "gone" && !now.complete;
                *cur = now;
                if met {
                    let t = began.elapsed().as_secs_f64();
                    return Out::Done(match kind {
                        "gone" => format!("\"{what}\" is gone ({t:.1} s)."),
                        "enabled" => format!("\"{what}\" is enabled ({t:.1} s)."),
                        // A read shows the viewport only, so a new one can't be told from an old one.
                        _ if shows(before, what) => format!(
                            "\"{what}\" is there ({t:.1} s), but it was there before the run too: wait for words only the new one has."
                        ),
                        _ => format!("\"{what}\" is there ({t:.1} s)."),
                    });
                }
            }
            if !(self.stop)() {
                return Out::No(format!("Stopped while waiting for \"{what}\"."));
            }
            if began.elapsed() >= until || !(self.here)() {
                let why = if cut {
                    " The page reads only in part, so its going can't be proved."
                } else {
                    ""
                };
                return Out::No(format!(
                    "waited {:.0} s, and \"{what}\" wasn't {}.{why} Read the window to see what it shows now.",
                    until.as_secs_f64(),
                    match kind {
                        "gone" => "gone",
                        "enabled" => "enabled",
                        _ => "there",
                    }
                ));
            }
            thread::sleep(POLL);
        }
    }
}

/// A step whose call failed: Sent when it went with no answer, else Not sent.
fn failed(line: &str, e: String) -> Out {
    match e.starts_with("Sent") {
        true => Out::Sent(match e.strip_prefix("Sent, but ") {
            Some(rest) => format!("{line}, but {rest}"),
            None => format!("{line}: {}", e.trim_start_matches("Sent: ")),
        }),
        false => Out::No(format!("{line}: {e}")),
    }
}

/// Whether the page shows `text`: in its text or a control's name or value.
fn shows(snap: &Snap, text: &str) -> bool {
    snap.outline.contains(text)
        || (snap.ctls.iter())
            .any(|c| c.name.contains(text) || c.value.as_deref().is_some_and(|v| v.contains(text)))
}

/// Whether field `f` of `snap` holds exactly `text`: as its value, or, a contenteditable that has
/// none, each line as a text of the page.
fn holds(f: &lane::Ctl, snap: &Snap, text: &str) -> bool {
    match f.value.as_deref() {
        Some(v) => v == text,
        None => {
            let own = inside(&snap.outline, f);
            text.lines()
                .filter(|l| !l.trim().is_empty())
                .all(|l| own.contains(&serde_json::to_string(l.trim()).unwrap_or_default()))
        }
    }
}

/// The outline's lines under control `f`'s own line, those indented deeper than it.
fn inside(outline: &str, f: &lane::Ctl) -> String {
    let head = format!("- {} {}", f.role, json!(f.name));
    let depth = |l: &str| l.len() - l.trim_start().len();
    let mut lines = outline
        .lines()
        .skip_while(|l| !l.trim_start().starts_with(&head));
    let Some(top) = lines.next() else {
        return String::new();
    };
    (lines.take_while(|l| depth(l) > depth(top)))
        .collect::<Vec<_>>()
        .join("\n")
}

fn changed(a: &Snap, b: &Snap) -> bool {
    clockless(&a.outline) != clockless(&b.outline) || !same(&a.ctls, &b.ctls)
}

/// Whether control `i` of `ctls` has a twin there: another of its role and name.
pub(super) fn twinned(ctls: &[lane::Ctl], i: usize) -> bool {
    (ctls.get(i)).is_some_and(|c| ctls.iter().filter(|k| k.shape() == c.shape()).count() > 1)
}

/// Whether two reads show the same controls, in order, each as it was.
pub(super) fn same(a: &[lane::Ctl], b: &[lane::Ctl]) -> bool {
    let key =
        |c: &lane::Ctl| clockless(&format!("{} {} {:?} {}", c.role, c.name, c.value, c.states));
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| key(x) == key(y))
}

#[cfg(test)]
mod tests {
    use super::lane;

    #[test]
    fn a_number_with_a_twin_cant_be_matched_by_place() {
        let ctl = |role: &str, name: &str| lane::Ctl {
            role: role.into(),
            name: name.into(),
            ..lane::Ctl::default()
        };
        let rows = [
            ctl("button", "Archive session"),
            ctl("button", "New chat"),
            ctl("button", "Archive session"),
        ];
        assert!(super::twinned(&rows, 0));
        assert!(super::twinned(&rows, 2));
        assert!(!super::twinned(&rows, 1));
    }
}
