//! A drawing's page as its agent writes it in its reply, in a fenced block marked with the drawing's
//! id: taken out of the reply's words here, piece by piece, so nothing past this reads it as a reply.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// What an undone drawing's row says of its end.
pub const STOPPED: &str = "Its agent stopped before it was done.";
const MOST_SHOWS: usize = 1024;

/// The reply being written, and the drawings started so far: with none, every word passes as it is.
#[derive(Default, Serialize, Deserialize, Clone)]
pub struct Blocks {
    started: Vec<Started>,
    /// The words of this message since the last block, and its last line while that may open one.
    words: String,
    line: String,
    /// How many of its parts, words and blocks, are out already: its whole text gives only the rest.
    done: usize,
    open: Option<Open>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Started {
    id: String,
    title: String,
    ask: bool,
}

#[derive(Serialize, Deserialize, Clone)]
struct Open {
    id: String,
    ticks: usize,
    page: String,
    /// How much of the page is out: always up to where it stands by itself.
    sent: usize,
    /// The user stopped it: what still comes is dropped.
    over: bool,
}

enum Part {
    Words(String),
    Page {
        id: String,
        page: String,
        closed: bool,
    },
}

impl Blocks {
    /// A `draw` note: only a drawing started here has a block.
    pub fn noted(&mut self, note: &Value) {
        if note["event"] == "draw"
            && note["phase"] == "start"
            && let Some(id) = note["id"].as_str()
        {
            self.started.push(Started {
                id: id.into(),
                title: note["title"].as_str().unwrap_or("").into(),
                ask: note["ask"].is_string(),
            });
        }
    }

    /// The words of a reply as they come.
    pub fn delta(&mut self, text: String) -> Vec<Value> {
        if self.started.is_empty() {
            return vec![words("text_delta", &text)];
        }
        let mut out = vec![];
        for piece in text.split_inclusive('\n') {
            match &mut self.open {
                Some(_) => self.drawn(piece, &mut out),
                None => self.said(piece, &mut out),
            }
        }
        out
    }

    fn said(&mut self, piece: &str, out: &mut Vec<Value>) {
        let fresh = !self.line.is_empty() || self.words.is_empty() || self.words.ends_with('\n');
        self.line += piece;
        // Only a line that may still open a block waits for its end.
        if fresh && !self.line.ends_with('\n') && may_fence(&self.line) {
            return;
        }
        let line = std::mem::take(&mut self.line);
        if fresh && let Some((ticks, id)) = self.opens(&line) {
            let said = std::mem::take(&mut self.words);
            if !said.trim().is_empty() {
                out.push(words("text", said.trim_end()));
                self.done += 1;
            }
            self.open = Some(Open {
                id,
                ticks,
                page: String::new(),
                sent: 0,
                over: false,
            });
            return;
        }
        // The empty lines after a block are no words.
        let line = match self.words.is_empty() && self.done > 0 {
            true => line.trim_start(),
            false => &line,
        };
        if !line.is_empty() {
            self.words += line;
            match out.last_mut() {
                Some(last) if last["kind"] == "text_delta" => {
                    last["text"] = (last["text"].as_str().unwrap_or("").to_string() + line).into();
                }
                _ => out.push(words("text_delta", line)),
            }
        }
    }

    fn drawn(&mut self, piece: &str, out: &mut Vec<Value>) {
        let Some(open) = &mut self.open else {
            return;
        };
        open.page += piece;
        let from = (open
            .page
            .strip_suffix('\n')
            .unwrap_or(&open.page)
            .rfind('\n'))
        .map_or(0, |at| at + 1);
        let line = &open.page[from..];
        if line.ends_with('\n')
            && fence(line).is_some_and(|(n, rest)| n >= open.ticks && rest.is_empty())
        {
            open.page.truncate(from);
            self.close(true, out);
        // It began again: its agent's connection broke, and it writes the message anew.
        } else if line.ends_with('\n')
            && (line.find("```")).is_some_and(|at| marks(&line[at..], &open.id))
        {
            (open.page, open.sent) = (String::new(), 0);
        } else if !open.over && !may_fence(line) {
            let to = stands(&open.page, open.sent);
            if to > open.sent {
                out.push(json!({"kind": "draw_delta", "id": open.id, "at": open.sent, "text": open.page[open.sent..to]}));
                open.sent = to;
            }
        }
    }

    fn close(&mut self, closed: bool, out: &mut Vec<Value>) {
        if let Some(open) = self.open.take() {
            self.done += 1;
            if !open.over {
                out.push(self.page(&open.id, open.page, closed));
            }
        }
    }

    /// A message's whole text: what its pieces haven't given yet, all of it when none came.
    pub fn whole(&mut self, text: String, commentary: bool) -> Vec<Value> {
        let was = Blocks {
            started: std::mem::take(&mut self.started),
            ..std::mem::take(self)
        };
        self.started = was.started.clone();
        let item = |text: &str| {
            let mut item = words("text", text);
            if commentary {
                item["commentary"] = true.into();
            }
            item
        };
        let parts = match self.started.is_empty() {
            true => vec![],
            false => self.parts(&text),
        };
        if was.done == 0
            && was.open.is_none()
            && !parts.iter().any(|p| matches!(p, Part::Page { .. }))
        {
            return vec![item(&text)];
        }
        let mut done = was.done;
        if let Some(open) = was.open {
            // Its whole text came without the block its pieces began.
            if !open.over && parts.len() <= done {
                return vec![self.page(&open.id, open.page, false)];
            }
            done += usize::from(open.over);
        }
        let left = parts.into_iter().skip(done);
        left.map(|part| match part {
            Part::Words(said) => item(&said),
            Part::Page { id, page, closed } => self.page(&id, page, closed),
        })
        .collect()
    }

    /// The user stopped it: a block still open ends with what it has.
    pub fn stopped(&mut self) -> Vec<Value> {
        let cut = self.open.as_mut().filter(|o| !o.over).map(|open| {
            open.over = true;
            (open.id.clone(), open.page.clone())
        });
        cut.map(|(id, page)| self.page(&id, page, false))
            .into_iter()
            .collect()
    }

    /// The turn, or its agent, ended, or it starts its message anew: what was under way is over.
    pub fn ended(&mut self) -> Vec<Value> {
        let mut out = vec![];
        self.close(false, &mut out);
        if !self.line.is_empty() {
            out.push(words("text_delta", &self.line));
        }
        *self = Blocks {
            started: std::mem::take(&mut self.started),
            ..Blocks::default()
        };
        out
    }

    fn opens(&self, line: &str) -> Option<(usize, String)> {
        let (ticks, _) = fence(line)?;
        let its = self.started.iter().rev().find(|s| marks(line, &s.id))?;
        Some((ticks, its.id.clone()))
    }

    fn parts(&self, text: &str) -> Vec<Part> {
        let (mut parts, mut said) = (vec![], String::new());
        let mut open: Option<(usize, String, String)> = None;
        for line in text.split_inclusive('\n') {
            match &mut open {
                Some((ticks, id, page)) => {
                    if fence(line).is_some_and(|(n, rest)| n >= *ticks && rest.is_empty()) {
                        let (id, page) = (std::mem::take(id), std::mem::take(page));
                        parts.push(Part::Page {
                            id,
                            page,
                            closed: true,
                        });
                        open = None;
                    } else {
                        *page += line;
                    }
                }
                None => match self.opens(line) {
                    Some((ticks, id)) => {
                        say(&mut said, &mut parts);
                        open = Some((ticks, id, String::new()));
                    }
                    None => said += line,
                },
            }
        }
        match open {
            Some((_, id, page)) => parts.push(Part::Page {
                id,
                page,
                closed: false,
            }),
            None => say(&mut said, &mut parts),
        }
        parts
    }

    /// A page as it ended: whole and checked, what stands of one cut short, or why it can't show.
    fn page(&self, id: &str, page: String, closed: bool) -> Value {
        let its = self.started.iter().find(|s| s.id == id);
        let (title, ask) = its.map_or(("", false), |s| (s.title.as_str(), s.ask));
        // Its end may have come without the line's own.
        let (page, closed) = match page.trim_end().rsplit_once('\n') {
            Some((all, end)) if !closed && fence(end).is_some_and(|(_, rest)| rest.is_empty()) => {
                (all.to_string(), true)
            }
            _ => (page, closed),
        };
        let whole = page.trim_end().trim_end_matches('`').trim_end();
        let cut = !closed && !(stands(whole, 0) == whole.len() && ends(whole));
        let page = match (closed, cut) {
            (true, _) => page,
            (_, false) => whole.to_string(),
            (_, true) => page[..stands(&page, 0)].to_string(),
        };
        let shows = shows(&page);
        let error = match cut && (ask || !alone(&page, &shows)) {
            true => Some(STOPPED.to_string()),
            false => super::check(&page).err().map(|e| e.to_string()),
        };
        let mut item = json!({"kind": "draw_page", "id": id, "page": page, "ask": ask, "shows": shows, "error": error,
            "text": plain(title, &shows)});
        if error.is_some() {
            let name = super::line(title, MOST_SHOWS);
            item["text"] = format!("[Drawing \"{name}\", which didn't work]").into();
        }
        item
    }
}

/// What stands for a drawing wherever it can't be drawn.
pub fn plain(title: &str, shows: &str) -> String {
    format!("[Drawing \"{}\": {shows}]", super::line(title, MOST_SHOWS))
}

fn words(kind: &str, text: &str) -> Value {
    json!({"kind": kind, "text": text})
}

fn say(said: &mut String, parts: &mut Vec<Part>) {
    let words = std::mem::take(said);
    if !words.trim().is_empty() {
        // As its pieces gave it: the first words keep their start, the last their end.
        let words = match parts.is_empty() {
            true => words.as_str(),
            false => words.trim_start(),
        };
        parts.push(Part::Words(words.trim_end().into()));
    }
}

/// A line's fence: how many backticks, and what follows them.
fn fence(line: &str) -> Option<(usize, &str)> {
    let line = line.trim();
    let rest = line.trim_start_matches('`');
    let ticks = line.len() - rest.len();
    (ticks >= 3).then_some((ticks, rest.trim()))
}

fn may_fence(line: &str) -> bool {
    let line = line.trim_start();
    line.starts_with("```") || line.bytes().all(|b| b == b'`')
}

/// Whether `line` opens the block of the drawing `id`: "drawing d1", as its agent is told.
fn marks(line: &str, id: &str) -> bool {
    fence(line).is_some_and(|(_, info)| info.split_whitespace().eq(["drawing", id]))
}

/// How far `page` stands by itself, from `at`, where it already does: never into a tag, a comment,
/// an entity, or a style, script or field whose end hasn't come.
fn stands(page: &str, mut at: usize) -> usize {
    while let Some(open) = page[at..].find('<') {
        match tag_end(&page[at + open..]) {
            Some(end) => at += open + end,
            None => return at + open,
        }
    }
    at + text_end(&page[at..])
}

/// The text without an entity still being written at its end.
fn text_end(text: &str) -> usize {
    match text.rfind('&') {
        Some(at) if text.len() - at < 12 && !text[at..].contains([';', ' ', '\n']) => at,
        _ => text.len(),
    }
}

/// Where the tag `rest` starts with ends, with all that a style, a script or a field holds.
fn tag_end(rest: &str) -> Option<usize> {
    let b = rest.as_bytes();
    let next = *b.get(1)?;
    if "<!--".starts_with(&rest[..rest.floor_char_boundary(4)]) {
        return rest.find("-->").map(|at| at + 3);
    }
    if !next.is_ascii_alphabetic() && !matches!(next, b'/' | b'!' | b'?') {
        return Some(1);
    }
    let mut quote = 0;
    let mut end = 1;
    loop {
        match *b.get(end)? {
            c if quote != 0 => quote = if c == quote { 0 } else { quote },
            c @ (b'"' | b'\'') if b[..end].trim_ascii_end().ends_with(b"=") => quote = c,
            b'>' => break,
            _ => {}
        }
        end += 1;
    }
    end += 1;
    let raw = ["style", "script", "textarea", "title"]
        .into_iter()
        .find(|name| {
            let at = b.get(1..=name.len());
            at.is_some_and(|n| n.eq_ignore_ascii_case(name.as_bytes()))
                && !b[name.len() + 1].is_ascii_alphanumeric()
        });
    let Some(name) = raw.filter(|_| b[end - 2] != b'/') else {
        return Some(end);
    };
    loop {
        end += rest[end..].find("</")? + 2;
        if b.get(end..end + name.len())?
            .eq_ignore_ascii_case(name.as_bytes())
        {
            return rest[end..].find('>').map(|at| end + at + 1);
        }
    }
}

/// Whether a page its agent never closed is written to its end, by the order it's written in.
fn ends(page: &str) -> bool {
    page.to_ascii_lowercase().ends_with("</script>")
}

/// Whether what is there of a page cut short can be shown: something to see, and nothing to press or
/// to fill that the script it never got would have answered or drawn.
fn alone(page: &str, shows: &str) -> bool {
    let low = page.to_ascii_lowercase();
    let any = |tags: &[&str]| tags.iter().any(|tag| low.contains(tag));
    let blank = low.split("<svg").skip(1).any(|svg| {
        let inner = svg
            .split_once("</svg")
            .and_then(|(svg, _)| svg.split_once('>'));
        inner.is_some_and(|(_, inner)| inner.trim().is_empty())
    });
    let marks = [
        "<path", "<rect", "<circle", "<ellipse", "<line ", "<poly", "<image", "<use",
    ];
    !blank
        && (!shows.is_empty() || any(&["data-chart"]) || any(&marks))
        && !any(&["<button", "<input", "<select", "<textarea", "<canvas"])
}

/// The words a page shows, on one line: they stand for it wherever it can't be drawn.
fn shows(page: &str) -> String {
    let (mut out, mut at) = (String::new(), 0);
    while let Some(open) = page[at..].find('<') {
        out += &page[at..at + open];
        let rest = &page[at + open..];
        let end = tag_end(rest).unwrap_or(rest.len());
        out.push(if end == 1 { '<' } else { ' ' });
        at += open + end;
    }
    out += &page[at..];
    for (entity, is) in [
        ("&nbsp;", " "),
        ("&lt;", "<"),
        ("&gt;", ">"),
        ("&quot;", "\""),
        ("&#39;", "'"),
        ("&amp;", "&"),
    ] {
        out = out.replace(entity, is);
    }
    super::line(&out, MOST_SHOWS)
}
