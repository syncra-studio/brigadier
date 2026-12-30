//! The archive [D88, D103]: what a session's conversations said, from its own log and a fork's
//! inherited copy, each entry under a reference that never shifts: its log frame's number, or
//! `i<line>` of the inherited copy, which is written once.

use serde_json::Value;
use std::io;
use std::path::Path;

/// Most of a tool's input or a failure's kept in an entry; the log keeps all of it.
const CAP: usize = 1000;
/// Most of a tool's output indexed for search, so sizes/logs/captured text stay searchable.
const OUT_CAP: usize = 16_000;
/// Most of one pasted text an entry carries for search and read.
const PASTE: usize = 16_000;

pub struct Entry {
    /// `123` (its log frame) or `i45` (its inherited copy's line).
    pub at: String,
    /// user, agent, worker, peer, tool, error, or brigadier: its own line (`noted`).
    pub from: &'static str,
    /// The worker, the session or the tool it names; `!` for a command the user ran.
    pub who: String,
    pub text: String,
    pub files: Vec<String>,
    pub ts: u64,
    /// The files sent with it, under the session's sent ones.
    pub sent: Vec<String>,
    /// A hand-off's pointer to the step's output in the log; never set in the archive [D485].
    pub out: String,
    /// The user's answer to a question: a hand-off gives it on its own path, once delivered [D55].
    pub answer: bool,
    /// An answer's card: each question with its options, as `read` shows it [D43].
    pub asked: String,
    /// The ids of the pasted texts it carries, under the session's sent files.
    pub pasted: Vec<String>,
}

fn capped(s: &str) -> String {
    upto(s, CAP)
}

fn upto(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", &s[..at]),
        None => s.to_string(),
    }
}

fn paths(changes: &Value) -> Vec<String> {
    (changes.as_array().into_iter().flatten())
        .filter_map(|c| c["path"].as_str().map(String::from))
        .collect()
}

/// An item's entry, if it says anything worth finding: the user's words, a worker's result,
/// another session's message, the agent's text, a tool call and the files it changed, a failure.
pub fn entry(item: &Value, at: String) -> Option<Entry> {
    let s = |k: &str| item[k].as_str().unwrap_or("");
    let (from, who, text, files): (&str, String, String, Vec<String>) = match s("kind") {
        // A control (a Stop, a model change) is no message; Brigadier's own (a hand-off) isn't the
        // user's. Their answer to a question is, but not one the night, a reviewer or a lead gave.
        "input" if item["control"].is_object() => {
            let text = answer(item).filter(|_| item["control"]["by"].is_null())?;
            ("user", String::new(), text, vec![])
        }
        "input" => match s("origin").split(':').collect::<Vec<_>>()[..] {
            // A `!` command they ran reads as theirs too: `who` says so.
            ["user"] => {
                let shell = item["parts"]["shell"].is_string();
                let who = if shell { "!" } else { "" };
                ("user", who.into(), s("text").into(), vec![])
            }
            // A merge suffix may follow: result:finished:<id>:merged=main.
            ["result", _, worker, ..] => ("worker", worker.into(), s("text").into(), vec![]),
            ["peer", from] => ("peer", from.into(), s("text").into(), vec![]),
            _ => return None,
        },
        "text" | "draw_page" => ("agent", String::new(), s("text").into(), vec![]),
        "tool" => (
            "tool",
            s("name").into(),
            // A shell edit's input names only its file: what it ran comes under it.
            match s("command") {
                ran if s("step") == "edit" && !ran.is_empty() && ran != s("input") => {
                    capped(&format!("{}\n{ran}", s("input")))
                }
                _ => capped(s("input")),
            },
            paths(&item["changes"]),
        ),
        "tool_done" if item["ok"] == false => (
            "error",
            String::new(),
            capped(s("output")),
            paths(&item["changes"]),
        ),
        "tool_done" if item["changes"].as_array().is_some_and(|c| !c.is_empty()) => (
            "tool",
            String::new(),
            String::new(),
            paths(&item["changes"]),
        ),
        "failed" => ("error", String::new(), s("message").into(), vec![]),
        // A summary the conversation wrote of itself, as it ended [repo-merge D85].
        "note" if item["event"] == "summary" => {
            ("summary", s("model").into(), s("text").into(), vec![])
        }
        _ => return None,
    };
    // A message that is only a paste or a file still is one [F16 #22].
    let sent = crate::message::notes::files(&item["parts"]);
    if text.trim().is_empty() && files.is_empty() && sent.is_empty() {
        return None;
    }
    Some(Entry {
        at,
        from,
        who,
        text,
        files,
        ts: item["ts"].as_u64().unwrap_or(0),
        sent,
        out: String::new(),
        answer: item["control"].is_object(),
        asked: String::new(),
        pasted: (item["parts"]["parts"].as_array().into_iter().flatten())
            .filter(|p| p["kind"] == "paste")
            .filter_map(|p| p["attachmentId"].as_str().map(String::from))
            .collect(),
    })
}

/// Brigadier's own lines that `search` and `read` find besides the entries, never a hand-off's:
/// what it told the agent ("[Brigadier: The user pressed Start night …]"), a worker's start, a
/// result its parent's wait or next message took, which has no input of its own, a line the agent
/// kept, and a question card's words.
pub fn noted(item: &Value, at: &str) -> Option<Entry> {
    let s = |k: &str| item[k].as_str().unwrap_or("");
    let (who, text) = match (s("kind"), s("event"), s("phase")) {
        ("input", ..) if s("origin") == "system" && item["control"].is_null() => {
            (String::new(), s("text").to_string())
        }
        ("note", "kept", _) if matches!(s("op"), "add" | "replace") => {
            (String::new(), format!("kept line: {}", s("text")))
        }
        ("question", ..) => (String::new(), format!("card: {}", card(item)?.1)),
        ("note", "worker", "started") => {
            let on = Some(s("on")).filter(|o| !o.is_empty());
            let on = on.map_or(String::new(), |o| format!(" on {o}"));
            (s("id").to_string(), format!("started: {}{on}", s("title")))
        }
        // `finished:<wid>[:merged=<into>][:open|:wakes]`
        ("note", "worker", "result") => {
            let mut said = s("result").split(':');
            let (how, wid) = (said.next()?, said.next()?);
            if how == "asks" {
                return None;
            }
            let merge = said.find_map(|p| p.split_once('='));
            let merge = merge.map_or(String::new(), |(m, into)| format!(", {m} into {into}"));
            let took = if item["took"] == true {
                "; your wait took its result"
            } else {
                ""
            };
            (wid.to_string(), format!("{how}{merge}{took}"))
        }
        _ => return None,
    };
    (!text.trim().is_empty()).then(|| Entry {
        at: at.to_string(),
        from: "brigadier",
        who,
        text,
        files: vec![],
        ts: item["ts"].as_u64().unwrap_or(0),
        sent: vec![],
        out: String::new(),
        answer: false,
        asked: String::new(),
        pasted: vec![],
    })
}

/// What `search` and `read` find under a reference: Brigadier's own line, a step's output, an
/// entry, or an answer given for the user.
pub fn found(item: &Value, at: String) -> Option<Entry> {
    (noted(item, &at).or_else(|| returned(item, &at)))
        .or_else(|| entry(item, at.clone()))
        .or_else(|| answer_entry(item, at).filter(|e| e.from == "answer"))
}

/// A step's output that came back well, capped, so search finds what it returned; its reference
/// opens it whole [D485].
fn returned(item: &Value, at: &str) -> Option<Entry> {
    let ok = item["kind"] == "tool_done" && item["ok"] != false;
    let out = (item["output"].as_str()).filter(|o| ok && !o.trim().is_empty())?;
    Some(Entry {
        at: at.to_string(),
        from: "output",
        who: String::new(),
        text: upto(out.trim_end(), OUT_CAP),
        files: paths(&item["changes"]),
        ts: item["ts"].as_u64().unwrap_or(0),
        sent: vec![],
        out: String::new(),
        answer: false,
        asked: String::new(),
        pasted: vec![],
    })
}

/// An entry's words with each text it pasted after them, each up to `max` characters, read from the
/// session's sent files, so a paste-only message isn't blank.
pub(crate) fn words(dir: &Path, e: &Entry, max: usize) -> String {
    let sent = crate::message::sent(dir);
    let pastes = (e.pasted.iter())
        .filter_map(|id| crate::message::file_in(&sent, id))
        .filter_map(|f| std::fs::read_to_string(f).ok());
    let all: Vec<String> = std::iter::once(e.text.clone()).chain(pastes).collect();
    all.iter()
        .map(|t| upto(t.trim(), max))
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// An entry carrying what it pasted, so search and read find it.
pub fn pasted(dir: &Path, mut e: Entry) -> Entry {
    if !e.pasted.is_empty() {
        e.text = words(dir, &e, PASTE);
    }
    e
}

/// An own log item's reference: its frame.
pub fn at(item: &Value) -> String {
    item["f"].as_u64().unwrap_or(0).to_string()
}

/// Where an item under reference `at` stands in its session's history, oldest first, the one
/// order its readers keep [§8]: `(0, line)` in a fork's inherited copy, then `(1, frame)` in its
/// own log. A night's decision logged late, as one held for the next pass is, stands after the
/// frame it was made after; its `seq` names its own log's frames only, so one in an inherited
/// copy stands where the copy put it.
pub fn place(item: &Value, at: &str) -> (u8, u64) {
    let (log, n) = match at.strip_prefix('i') {
        Some(n) => (0, n.parse().unwrap_or(0)),
        None => (1, at.parse().unwrap_or(0)),
    };
    let made = item["seq"].as_u64();
    let made = made.filter(|_| log == 1 && item["kind"] == "note" && item["event"] == "overnight");
    (log, made.map_or(n, |s| s.saturating_sub(1).min(n)))
}

/// Every item under its reference, oldest first: a fork's inherited copy, then what still stands of
/// its own log.
pub fn each(dir: &Path, mut f: impl FnMut(&Value, String)) -> io::Result<()> {
    let text = std::fs::read_to_string(dir.join("inherited.jsonl")).unwrap_or_default();
    for (n, l) in text.lines().enumerate() {
        if let Ok(item) = serde_json::from_str(l) {
            f(&item, format!("i{n}"));
        }
    }
    crate::rewind::read_active(dir, |item| f(item, at(item)))
}

/// The items under a reference, own or inherited, whole: what `read --raw` writes out.
pub fn items(dir: &Path, at: &str) -> io::Result<Vec<Value>> {
    let mut found = vec![];
    each(dir, |item, here| {
        if here == at {
            found.push(item.clone())
        }
    })?;
    Ok(found)
}

/// A step's tool and whole output, from the log or a fork's copy, by its `tool_done` reference:
/// what a hand-off's step reference opens [D485]. Nothing indexes it; only the log keeps it.
pub fn output(dir: &Path, at: &str) -> Option<(String, String)> {
    let (mut names, mut found) = (std::collections::HashMap::new(), None);
    // shortcut: steps that end in one shared frame open as its last; key by step if an agent does so.
    each(dir, |item, here| match item["kind"].as_str() {
        Some("tool") => {
            names.insert(
                item["id"].to_string(),
                item["name"].as_str().unwrap_or("").to_string(),
            );
        }
        Some("tool_done") if here == at && item["ok"] != false => {
            let name = names
                .get(&item["id"].to_string())
                .cloned()
                .unwrap_or_default();
            found = Some((name, item["output"].as_str().unwrap_or("").to_string()));
        }
        _ => {}
    })
    .ok()?;
    found.filter(|(_, o)| !o.trim().is_empty())
}

/// The user's answer to an agent's question, if `item` is one.
pub fn answer(item: &Value) -> Option<String> {
    let c = &item["control"];
    if item["kind"] != "input" || c["kind"] != "answer" {
        return None;
    }
    let given = (c["answers"].as_array().into_iter().flatten())
        .filter_map(Value::as_str)
        .collect::<Vec<_>>()
        .join("\n");
    let text = c["reply"].as_str().map_or(given, String::from);
    Some(text).filter(|t| !t.trim().is_empty())
}

/// What the user still says in session `dir`, as `plain` text: their messages and card answers,
/// none a rewind dropped.
pub fn user_said(dir: &Path) -> Vec<String> {
    let mut all = vec![];
    let _ = crate::rewind::read_said(dir, |i| {
        if i["kind"] == "input" && i["origin"] == "user" {
            let text = answer(i).unwrap_or_else(|| i["text"].as_str().unwrap_or("").into());
            all.push(plain(&text));
        }
    });
    all
}

/// Lowercase text with its whitespace collapsed, for matching the user's words.
pub fn plain(t: &str) -> String {
    t.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Whether `quote` is three or more words in a row of one of `said`, case, punctuation and
/// apostrophes aside: "drive it yourself" in "Drive it, yourself!".
pub fn quoted(said: &[String], quote: &str) -> bool {
    let words = |t: &str| -> Vec<String> {
        let t = t.to_lowercase().replace(['\'', '\u{2019}', '\u{2018}'], "");
        (t.split(|c: char| !c.is_alphanumeric()))
            .filter(|w| !w.is_empty())
            .map(String::from)
            .collect()
    };
    let q = words(quote);
    q.len() >= 3 && (said.iter()).any(|t| words(t).windows(q.len()).any(|w| w == q))
}

/// An answer or an Overnight decision, from the log or a fork's copy, by the reference a hand-off
/// gives it, as the user's entry or the one who gave it. Nothing
/// indexes it; only the log keeps it.
pub fn answered(dir: &Path, at: &str) -> Option<Entry> {
    let (mut found, mut cards) = (None, Cards::default());
    // A fork's inherited answers too, under their `i<line>` references.
    each(dir, |item, here| {
        cards.saw(item);
        if here == at {
            found = found
                .take()
                .or_else(|| Some(cards.on(item, answer_entry(item, here)?)));
        }
    })
    .ok()?;
    found
}

/// Overnight's decisions, which `read` leaves out of its entries, under their references, inherited
/// ones too; the answers others gave for the user are entries (`found`).
pub fn answers_by(dir: &Path) -> Vec<Entry> {
    let (mut all, mut cards) = (vec![], Cards::default());
    let _ = each(dir, |item, here| {
        cards.saw(item);
        if item["event"] == "overnight" {
            all.extend(answer_entry(item, here).map(|e| cards.on(item, e)));
        }
    });
    all
}

/// An Overnight decision's words, if `item` is its note [repo-merge §8].
pub fn decision(item: &Value) -> Option<String> {
    let note = item["kind"] == "note" && item["event"] == "overnight";
    let d = item["decided"].as_object().filter(|_| note)?;
    let s = |k: &str| {
        d.get(k)
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim_end_matches('.')
    };
    let (title, why, other) = (s("title"), s("why"), s("other"));
    Some(format!("{title}. Why: {why}. The other option: {other}"))
}

fn answer_entry(item: &Value, at: String) -> Option<Entry> {
    // Only the user's own is theirs: Overnight's, a reviewer's or a parent's says so (O50).
    let by = item["control"]["by"].as_str();
    let (from, who, text) = match decision(item) {
        Some(d) => ("decided", "overnight", d),
        None if by.is_none() => ("user", "", answer(item)?),
        None => ("answer", by.unwrap_or(""), answer(item)?),
    };
    Some(Entry {
        at,
        from,
        who: who.into(),
        text,
        files: vec![],
        ts: item["ts"].as_u64().unwrap_or(0),
        sent: vec![],
        out: String::new(),
        answer: true,
        asked: String::new(),
        pasted: vec![],
    })
}

/// Whether `item` is in a summary turn, from its input to its end, so no archive has its words as
/// the agent's own [D92]. `on` carries it from item to item.
pub fn summary(item: &Value, on: &mut bool) -> bool {
    if item["kind"] == "input" && item["control"].is_null() {
        *on = item["origin"] == "summary";
    }
    let was = *on;
    *on &= item["kind"] != "turn_end";
    was
}

/// A fork's inherited copy as entries and Brigadier's own lines, by line; none for any other session.
pub fn inherited(dir: &Path) -> Vec<Entry> {
    let text = std::fs::read_to_string(dir.join("inherited.jsonl")).unwrap_or_default();
    let (mut all, mut on, mut cards) = (vec![], false, Cards::default());
    for (n, l) in text.lines().enumerate() {
        let Ok(item) = serde_json::from_str::<Value>(l) else {
            continue;
        };
        cards.saw(&item);
        if !summary(&item, &mut on) {
            let e = found(&item, format!("i{n}")).map(|e| pasted(dir, e));
            all.extend(e.map(|e| cards.on(&item, e)));
        }
    }
    all
}

/// The whole archive with Brigadier's own lines, oldest first: the inherited copy, then what still stands of its own log.
pub fn read(dir: &Path) -> io::Result<Vec<Entry>> {
    let (mut all, mut on, mut cards) = (vec![], false, Cards::default());
    each(dir, |item, at| {
        cards.saw(item);
        if !summary(item, &mut on) {
            all.extend(found(item, at).map(|e| cards.on(item, pasted(dir, e))));
        }
    })?;
    Ok(all)
}

/// A question card's request id and its words: each question with its options, as `read` shows
/// them above the answer.
pub(crate) fn card(item: &Value) -> Option<(String, String)> {
    let id = item["id"].as_str().filter(|_| item["kind"] == "question")?;
    let asked: Vec<String> = (item["request"]["items"].as_array().into_iter().flatten())
        .map(|q| {
            let options: Vec<&str> = (q["options"].as_array().into_iter().flatten())
                .filter_map(|o| o["label"].as_str())
                .collect();
            let any = if q["multiSelect"] == true {
                ", any of them"
            } else {
                ""
            };
            let text = q["text"].as_str().unwrap_or("");
            format!("Asked: {text} Options: {}{any}", options.join(" | "))
        })
        .collect();
    // Capped as a tool's input is, so the answer under it always fits a read's page.
    Some((id.to_string(), capped(&asked.join("\n"))))
}

/// Cards asked so far, by request id; an answer takes its card's words.
#[derive(Default)]
struct Cards(std::collections::HashMap<String, String>);

impl Cards {
    fn saw(&mut self, item: &Value) {
        self.0.extend(card(item));
    }
    fn on(&self, item: &Value, mut e: Entry) -> Entry {
        if e.answer {
            let id = item["control"]["request"].as_str().unwrap_or("");
            e.asked = self.0.get(id).cloned().unwrap_or_default();
        }
        e
    }
}
