//! The page lane: an Electron app's page through Cua's typed browser tools, over the app's own
//! DevTools endpoint, so clicks, typing and Return reach it in the background, where
//! accessibility input refuses web content. Its actions are steps of the run engine (engine.rs).
// Its read is macOS's only (window.rs): elsewhere no page is ever bound.
#![cfg_attr(windows, allow(dead_code))]

use super::{Sess, call};
use serde_json::{Value, json};
use std::path::Path;
use std::time::Instant;

/// The page bound to the session's window, kept between reads, and the controls of the read the
/// caller was last shown: a numbered step means those.
#[derive(Clone, Default)]
pub(super) struct Page {
    pub(super) target: String,
    pub(super) tab: String,
    window: u64,
    pub(super) shown: Vec<Ctl>,
    /// The read the caller was last shown is the page's: its numbers are the page's.
    on: bool,
    /// That read, while it's still the tab's last snapshot, so its refs hold: a numbered step
    /// right after it needs no snapshot of its own.
    pub(super) seen: Option<Snap>,
}

/// Whether the session's numbers are its page's: actions on it go through the engine.
pub(super) fn paged(s: &super::Sess) -> bool {
    s.page.as_ref().is_some_and(|p| p.on)
}

/// An accessibility read's numbers replace the page's; the page stays bound for the next read.
pub(super) fn off(s: &mut super::Sess) {
    if let Some(p) = s.page.as_mut() {
        (p.shown, p.on, p.seen) = (vec![], false, None);
    }
}

/// One control of a snapshot. Its ref holds until the tab's next snapshot.
#[derive(Clone, Default)]
pub(super) struct Ctl {
    pub(super) r: String,
    pub(super) role: String,
    pub(super) name: String,
    pub(super) value: Option<String>,
    pub(super) states: Value,
}

impl Ctl {
    /// Role and name: the page a numbered step was read on holds while these do.
    pub(super) fn shape(&self) -> (&str, &str) {
        (&self.role, &self.name)
    }

    /// As a read shows it: `[n] role "name" = "value" (focused)`.
    pub(super) fn row(&self, n: usize, secret: bool) -> String {
        let q = |t: &str| serde_json::to_string(t).unwrap_or_default();
        let mut row = format!("[{n}] {}", self.role);
        if !self.name.is_empty() {
            row.push_str(&format!(" {}", q(&self.name)));
        }
        // A window with a password field shows no field's value: Cua's refs don't say which it is.
        let field =
            ["textbox", "searchbox", "combobox", "spinbutton"].contains(&self.role.as_str());
        if let Some(v) = self.value.as_deref().filter(|v| *v != self.name) {
            match secret && field {
                true => row.push_str(" = (hidden: the window holds a password field)"),
                false => row.push_str(&format!(" = {}", q(v))),
            }
        }
        for (state, word) in [("focused", "focused"), ("disabled", "disabled")] {
            if self.states[state] == true {
                row.push_str(&format!(" ({word})"));
            }
        }
        row
    }
}

/// The page as one snapshot read it.
#[derive(Clone, Default)]
pub(super) struct Snap {
    pub(super) ctls: Vec<Ctl>,
    pub(super) outline: String,
    pub(super) title: String,
    /// The whole page, not a part cut to Cua's budget.
    pub(super) complete: bool,
    /// What covers the page, in words: a dialog drawn in it, or a JavaScript one.
    pub(super) cover: Option<String>,
    /// A JavaScript dialog, which only the user answers: nothing is sent under it.
    pub(super) alert: bool,
    /// The --query it read, when it holds only that part of the page.
    pub(super) part: Option<String>,
}

impl Snap {
    /// Controls a name means: the controls so named, any case, else those it starts at a word
    /// break; text is taken only where no control has the name, as a button's label is a ref too.
    pub(super) fn named(&self, name: &str) -> Vec<usize> {
        const TEXT: [&str; 4] = ["statictext", "generic", "image", "paragraph"];
        let name = name.trim().to_lowercase();
        let all = |f: &dyn Fn(&str) -> bool, text: bool| -> Vec<usize> {
            (0..self.ctls.len())
                .filter(|&i| TEXT.contains(&self.ctls[i].role.as_str()) == text)
                .filter(|&i| f(&self.ctls[i].name.to_lowercase()))
                .collect()
        };
        let exact = |n: &str| n == name;
        let starts = |n: &str| {
            n.strip_prefix(&name)
                .is_some_and(|rest| rest.starts_with(' '))
        };
        [
            all(&exact, false),
            all(&starts, false),
            all(&exact, true),
            all(&starts, true),
        ]
        .into_iter()
        .find(|found| !found.is_empty())
        .unwrap_or_default()
    }

    /// Control `c` again in this snapshot: the same role and name, the same of its like in order.
    pub(super) fn again(&self, was: &Snap, i: usize) -> Option<&Ctl> {
        let like = |s: &Snap, c: &Ctl| -> Vec<usize> {
            (0..s.ctls.len())
                .filter(|&j| s.ctls[j].shape() == c.shape())
                .collect()
        };
        let c = was.ctls.get(i)?;
        let nth = like(was, c).iter().position(|&j| j == i)?;
        like(self, c).get(nth).map(|&j| &self.ctls[j])
    }
}

/// A browser refusal's code and its words, with what to do next.
pub(super) type No = (String, String);

/// One driver call; a browser refusal comes back as a result, so it's turned into its words here.
pub(super) fn browser(
    data: &Path,
    me: &str,
    s: &Sess,
    name: &str,
    mut args: Value,
    here: &dyn Fn() -> bool,
) -> Result<Value, No> {
    // The block list holds by pid, which these calls don't carry (browser_select takes no more).
    if let Some(why) = super::still::closed(name, &json!({"pid": s.pid})) {
        return Err((String::new(), why));
    }
    args["session"] = me.into();
    let once = |args: Value| {
        call(data, name, args, here).map_err(|e| {
            let words = e["error"].as_str().unwrap_or("The driver refused.");
            (String::new(), words.to_string())
        })
    };
    let mut done = once(args.clone())?;
    // A row's hover-only control takes no pointer until its row is hovered, so Cua finds it
    // covered and sends nothing: hover its point, then click once more. Still covered: a real cover.
    let room = || {
        super::super::BY
            .get()
            .is_none_or(|b| b.saturating_duration_since(Instant::now()) >= super::engine::ACT)
    };
    if let Some((x, y)) = refusal(&done)
        .and_then(|r| covered_at(&r))
        .filter(|_| name == "browser_click" && room())
    {
        let mut hover = args.clone();
        hover.as_object_mut().map(|a| a.remove("ref"));
        (hover["action"], hover["x"], hover["y"]) = ("hover".into(), x.into(), y.into());
        if call(data, "browser_pointer", hover, here).is_ok_and(|h| refusal(&h).is_none()) && room()
        {
            done = once(args)?;
        }
    }
    if let Some(r) = refusal(&done) {
        return Err((r["code"].as_str().unwrap_or("").into(), why(s, &r)));
    }
    Ok(done)
}

/// The driver's refusal in a result, either shape: `status` with the refusal, or the helper's
/// `effect` with its code and words, which drops the detail.
fn refusal(done: &Value) -> Option<Value> {
    if done["status"] == "refused" {
        return Some(done["refusal"].clone());
    }
    let message = done["summary"].as_str().unwrap_or("");
    let covered = message.contains("another element covers it");
    (done["effect"] == "refused").then(|| {
        json!({"code": done["error"]["code"], "message": message,
            "detail": {"hit_test": if covered { "covered" } else { "" }}})
    })
}

/// The point a refused click was aimed at when something covered it, from the driver's words:
/// "the ref's trusted input point (250, 275) does not hit…".
fn covered_at(r: &Value) -> Option<(f64, f64)> {
    if r["detail"]["hit_test"] != "covered" {
        return None;
    }
    if let (Some(x), Some(y)) = (r["detail"]["x"].as_f64(), r["detail"]["y"].as_f64()) {
        return Some((x, y));
    }
    let m = r["message"].as_str()?;
    let (x, y) = m
        .split_once("point (")?
        .1
        .split_once(')')?
        .0
        .split_once(", ")?;
    Some((x.parse().ok()?, y.parse().ok()?))
}

/// A browser refusal in plain words, with what to do next.
fn why(s: &Sess, r: &Value) -> String {
    let (code, message) = (
        r["code"].as_str().unwrap_or(""),
        r["message"].as_str().unwrap_or(""),
    );
    match code {
        "browser_requires_setup"
            if r["detail"]["reason"] == "embedded_application_endpoint_closed" =>
        {
            format!(
                "{} wasn't started with --remote-debugging-port=0, so its page can't be reached in the background. Ask the user to quit it and reopen it with that flag: open -a \"{}\" --args --remote-debugging-port=0",
                s.app, s.app
            )
        }
        "browser_ref_stale" | "browser_binding_stale" | "browser_tab_not_found" => {
            "The page changed since your read: read it again.".into()
        }
        _ if r["detail"]["hit_test"] == "covered" => {
            "Something on the page covers it, such as a dialog: read again and answer that first."
                .into()
        }
        _ if !r["detail"]["dialog"].is_null() => alert(&r["detail"]["dialog"]),
        _ => format!("{}'s page refused ({code}): {message}", s.app),
    }
}

fn alert(d: &Value) -> String {
    format!(
        "The page's own {} \"{}\" is open, which computer use can't answer: ask the user to.",
        d["type"].as_str().unwrap_or("dialog"),
        d["message"].as_str().unwrap_or("")
    )
}

/// Binds the session's window to its page once; later reads reuse it until Cua says it's stale.
/// shortcut: a window that switches its page without Cua calling the binding stale keeps the old
/// tab; upgrade by comparing the window's title once Cua returns it with each snapshot.
fn bind(data: &Path, me: &str, s: &mut Sess, here: &dyn Fn() -> bool) -> Result<(), String> {
    if s.page.as_ref().is_some_and(|p| p.window == s.window) {
        return Ok(());
    }
    s.page = None;
    let args = json!({"pid": s.pid, "window_id": s.window});
    let bound = browser(data, me, s, "get_browser_state", args, here).map_err(|e| e.1)?;
    if bound["mutation_allowed"] != true {
        return Err(format!(
            "{}'s page matches this window only by its title, so nothing is sent to it.",
            s.app
        ));
    }
    let tabs = bound["tabs"].as_array().cloned().unwrap_or_default();
    let tab = match tabs.iter().find(|t| t["active"] == true) {
        Some(t) => t,
        None if tabs.len() == 1 => &tabs[0],
        None => {
            return Err(format!(
                "{}'s window shows no one page that can be told apart.",
                s.app
            ));
        }
    };
    s.page = Some(Page {
        target: bound["target_id"].as_str().unwrap_or("").into(),
        tab: tab["tab_id"].as_str().unwrap_or("").into(),
        window: s.window,
        shown: vec![],
        on: false,
        seen: None,
    });
    Ok(())
}

/// The bound page's target and tab, with `extra`: the arguments every browser tool takes.
pub(super) fn on(s: &Sess, extra: Value) -> Value {
    let p = s.page.clone().unwrap_or_default();
    let mut a = json!({"target_id": p.target, "tab_id": p.tab});
    a.as_object_mut()
        .unwrap()
        .extend(extra.as_object().cloned().unwrap_or_default());
    a
}

/// The page now, or why the lane can't reach it. A stale binding is bound afresh once.
pub(super) fn snap(
    data: &Path,
    me: &str,
    s: &mut Sess,
    extra: Value,
    here: &dyn Fn() -> bool,
) -> Result<Snap, String> {
    bind(data, me, s, here)?;
    // A new snapshot voids the refs of the last.
    if let Some(p) = s.page.as_mut() {
        p.seen = None;
    }
    let args = |s: &Sess| on(s, json!({"snapshot_format": "semantic_v2"}).merged(&extra));
    let first = browser(data, me, s, "get_browser_state", args(s), here);
    let got = match first {
        // A helper that started again knows no binding, and says so as an error, with no code.
        Err((code, words))
            if code == "browser_binding_stale"
                || code == "browser_tab_not_found"
                || words.contains("is not a live binding") =>
        {
            s.page = None;
            bind(data, me, s, here)?;
            browser(data, me, s, "get_browser_state", args(s), here)
        }
        r => r,
    };
    let got = match got {
        Ok(got) => got,
        // A JavaScript dialog holds the page: it's what covers it.
        Err((_, words)) => {
            let open = browser(
                data,
                me,
                s,
                "browser_dialog",
                on(s, json!({"action": "inspect"})),
                here,
            )
            .ok()
            .filter(|d| d["dialog"].is_object());
            return match open {
                Some(d) => Ok(Snap {
                    cover: Some(alert(&d["dialog"])),
                    alert: true,
                    ..Snap::default()
                }),
                None => Err(words),
            };
        }
    };
    let ctl = |r: &Value| Ctl {
        r: r["ref"].as_str().unwrap_or("").into(),
        role: r["role"].as_str().unwrap_or("").into(),
        name: r["name"].as_str().unwrap_or("").into(),
        value: r["value"].as_str().map(String::from),
        states: r["states"].clone(),
    };
    let ctls: Vec<Ctl> = got["refs"]
        .as_array()
        .into_iter()
        .flatten()
        .map(ctl)
        .collect();
    // Content outside a modal dialog is inert, so its refs are the dialog's own. Cua lists a dialog
    // in the outline, where it isn't a control: `- dialog "Trust this folder?" [focused=true]`.
    let outline = got["outline"].as_str().unwrap_or("");
    let modal = (outline.lines().map(str::trim_start))
        .find_map(|l| {
            l.strip_prefix("- dialog \"")
                .or(l.strip_prefix("- alertdialog \""))
        })
        .map(|l| l.split('"').next().unwrap_or("").to_string());
    // The row says the window by its title as each read of a run finds it: an Electron window's is its page's.
    let title = got["page"]["title"].as_str().unwrap_or("").to_string();
    if !title.is_empty() {
        s.title = title.clone();
        let window = s.window;
        if let Some(w) = s.wins.iter_mut().find(|w| w.0 == window) {
            w.1 = title.clone();
        }
    }
    Ok(Snap {
        ctls,
        outline: got["outline"].as_str().unwrap_or("").into(),
        title,
        complete: got["snapshot"]["complete"] != false,
        cover: modal.map(|d| {
            format!("The page shows a dialog, \"{d}\", first: answer it with its controls below.")
        }),
        alert: false,
        part: extra["query"].as_str().map(String::from),
    })
}

/// A snapshot as a read shows it, what covers the page first; its controls become the ones
/// numbered steps mean.
pub(super) fn show(s: &mut Sess, snap: &Snap) -> String {
    let secret = !s.secure.is_empty();
    let rows: Vec<String> = (snap.ctls.iter().enumerate())
        .map(|(i, c)| c.row(i + 1, secret))
        .collect();
    if let Some(p) = s.page.as_mut() {
        (p.shown, p.on, p.seen) = (snap.ctls.clone(), true, Some(snap.clone()));
    }
    let mut text = String::new();
    if let Some(cover) = &snap.cover {
        text.push_str(&format!("{cover}\n"));
    }
    text.push_str(&format!(
        "Its page \"{}\" (read in the background):\n{}\nIts controls:\n{}",
        snap.title,
        snap.outline,
        rows.join("\n")
    ));
    if !snap.complete {
        text.push_str("\n(Part of the page: --query WORDS for another part.)");
    }
    text
}

/// The page as a read takes it: the part `q` names, or the whole while a dialog covers it, as the
/// part a query reads leaves the dialog out.
pub(super) fn part(
    data: &Path,
    me: &str,
    s: &mut Sess,
    q: Option<&str>,
    here: &dyn Fn() -> bool,
) -> Result<Snap, String> {
    let whole = snap(data, me, s, json!({}), here)?;
    match q {
        Some(q) if whole.cover.is_none() => snap(data, me, s, json!({"query": q}), here),
        _ => Ok(whole),
    }
}

/// The page of the session's window, its controls numbered, or why the lane can't reach it.
pub(super) fn read(
    data: &Path,
    me: &str,
    s: &mut Sess,
    here: &dyn Fn() -> bool,
) -> Result<String, String> {
    let q = s.query.clone();
    let got = part(data, me, s, q.as_deref(), here);
    if !matches!(&got, Ok(g) if g.part.is_some()) {
        s.query = None;
    }
    match got {
        Ok(snap) => Ok(show(s, &snap)),
        Err(e) => {
            s.page = None;
            Err(e)
        }
    }
}

trait Merged {
    fn merged(self, extra: &Value) -> Value;
}

impl Merged for Value {
    fn merged(mut self, extra: &Value) -> Value {
        if let (Some(a), Some(b)) = (self.as_object_mut(), extra.as_object()) {
            a.extend(b.clone());
        }
        self
    }
}

#[cfg(test)]
mod tests {
    use super::{covered_at, refusal};
    use serde_json::json;

    #[test]
    fn a_covered_click_gives_its_point_in_either_shape() {
        let helper = json!({"effect": "refused", "error": {"code": "browser_input_trust_unavailable"},
            "summary": "refused (browser_input_trust_unavailable): the ref's trusted input point (250, 275) does not hit the ref's element (another element covers it), so a trusted event would land elsewhere"});
        assert_eq!(
            refusal(&helper).and_then(|r| covered_at(&r)),
            Some((250.0, 275.0))
        );
        let own = json!({"status": "refused", "refusal": {"detail": {"hit_test": "covered", "x": 3.0, "y": 4.0}}});
        assert_eq!(refusal(&own).and_then(|r| covered_at(&r)), Some((3.0, 4.0)));
        let other = json!({"effect": "refused", "error": {"code": "x"}, "summary": "refused: a dialog is open"});
        assert!(refusal(&other).is_some_and(|r| covered_at(&r).is_none()));
        assert!(refusal(&json!({"effect": "clicked"})).is_none());
    }
}
