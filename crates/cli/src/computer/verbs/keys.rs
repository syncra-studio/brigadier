//! A run's key the page lane can't press, sent to the window by the driver (engine.rs).

use super::super::lane::Snap;
use super::super::{Sess, act, front, refuse};
use super::{ACT, Ctx, Out, POLL};
use serde_json::Value;
use std::thread;
use std::time::{Duration, Instant};

impl Ctx<'_> {
    /// A key the page lane can't press, Shift+Return or Cmd+Enter as much as Escape, goes to the
    /// window in the background, as the driver posts it to the app [D241]. Only one the page shows
    /// nothing of goes again with the app in front, once the user says yes; never a caret move,
    /// which shows nothing even when it lands. Its card may wait past the turn's end: then nothing
    /// more is sent.
    pub(super) fn keys(&self, s: &mut Sess, key: &str, cur: &mut Snap) -> Out {
        let line = format!("Pressed {key}");
        let why = |e: Value| -> String {
            (e["error"].as_str().or(e["text"].as_str()))
                .unwrap_or("")
                .trim_start_matches("Not sent: ")
                .into()
        };
        let (tool, args) = match act::key(s, self.me, key) {
            Ok(k) => k,
            Err(e) => return Out::No(why(e)),
        };
        if self.until.saturating_duration_since(Instant::now()) < ACT {
            return Out::No("too little of the run's 100 s is left for it to end in them.".into());
        }
        let here = || (self.stop)() && (self.here)();
        // An accessibility call voids the page's numbers: the window stays paged, its numbers the
        // caller's read, still checked control by control. As a run's step, it reads nothing: the
        // page's own read below does.
        let page = s.page.clone();
        let batch = std::mem::replace(&mut s.batch, true);
        crate::computer::BY.set(Some(self.until));
        let sent = act::act(self.data, self.me, s, &line, tool, args, &here);
        crate::computer::BY.set(None);
        s.batch = batch;
        if page.is_some() {
            s.page = page.clone();
        }
        if let Err(e) = sent {
            // Sent with no answer back: it may have landed, so it's never said as not sent.
            let e = why(e);
            return match e.contains("the outcome is unknown") || e.contains("outcome unknown") {
                true => Out::Sent(e),
                false => Out::No(e),
            };
        }
        // The page draws a key a moment after it's posted: read until it shows, a second at most,
        // so a key that landed is never sent twice.
        let by = Instant::now() + Duration::from_secs(1);
        let landed = loop {
            match self.change(s, cur) {
                Ok(false) if Instant::now() < by && here() => thread::sleep(POLL),
                done => break done,
            }
        };
        match landed {
            Ok(true) => Out::Done(format!("{line}: the page changed.")),
            Err(e) => Out::Sent(format!(
                "{line}, but the page couldn't be read after it: {e}"
            )),
            Ok(false) if act::caret(key) => Out::Sent(format!(
                "{line}: nothing on the page changed. Read again before relying on it."
            )),
            Ok(false) => {
                let no = refuse(&format!(
                    "{line} in the background, and nothing on the page changed."
                ));
                let sent = front::key(self.data, self.me, s, key, no, &here);
                if page.is_some() {
                    s.page = page;
                }
                match sent {
                    Ok(text) => Out::Sent(text.lines().next().unwrap_or("").to_string()),
                    Err(_) if !(self.here)() => Out::Sent(format!(
                        "{line}: nothing on the page changed, and the run's 100 s were up before it could go again in front."
                    )),
                    Err(e) => Out::Sent(format!(
                        "{line}: nothing on the page changed, and it wasn't sent again in front: {}",
                        why(e)
                    )),
                }
            }
        }
    }
}
