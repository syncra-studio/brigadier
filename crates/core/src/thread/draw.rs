//! A drawing owns one row in the turn that started it: being drawn (`rev` 0), shown, or failed.
//! Later turns can show it again. While its agent writes it, the row has the page so far (`page`),
//! and once done the whole of it, till the next turn is over: an app that drew it live goes on in place.

use super::Thread;
use crate::draw::{self, block};
use serde_json::{Value, json};
use std::path::Path;
use std::{fs, io};

/// A file the fold leaves to write.
#[derive(Clone)]
pub(super) enum Kept {
    /// A picture looked at: the copy's id, the file.
    Picture(String, String),
    /// A drawing's page as it was written in the reply: its id, the revision, the page.
    Page(String, u64, String),
}

impl Kept {
    pub(super) fn write(self, session: &Path) -> io::Result<()> {
        let (id, rev, page) = match self {
            Kept::Picture(id, path) => {
                return crate::images::keep_seen(session, &id, Path::new(&path)).map(drop);
            }
            Kept::Page(id, rev, page) => (id, rev, page),
        };
        let file = draw::revision(session, &id, rev);
        // A log folded again: its agent may have changed its own file since.
        if fs::read(&file).is_ok_and(|was| was == page.as_bytes()) {
            return Ok(());
        }
        // The folder is its agent's to write: never through a link it put there.
        let own = draw::dir(&session.canonicalize()?).join(&id);
        if draw::dir(session).join(&id).canonicalize()? != own {
            return Err(io::Error::other("The drawing's folder is a link."));
        }
        crate::write_atomic(&draw::page(session, &id), page.as_bytes())?;
        crate::write_atomic(&file, page.as_bytes())
    }
}

/// What the user sent from it, or their skip.
pub(super) fn answered(answer: &mut Value, item: &Value) {
    let submitted = &item["parts"][draw::KEY];
    if submitted["skip"] != true {
        answer["kind"] = "answered".into();
    }
    answer["label"] = item["text"].clone();
    answer["values"] = (submitted["values"].as_array())
        .cloned()
        .unwrap_or_default()
        .into();
}

/// What the drawings shown among `rows` say in plain words: a reply copied or passed on has these for them.
pub(super) fn plain<'a>(rows: impl Iterator<Item = &'a Value>) -> Option<String> {
    let shown = rows.filter(|r| r["kind"] == "drawing" && r["rev"] != 0 && r["failed"].is_null());
    let said = |r: &Value| {
        block::plain(
            r["title"].as_str().unwrap_or(""),
            r["text"].as_str().unwrap_or(""),
        )
    };
    let all: Vec<String> = shown.map(said).collect();
    (!all.is_empty()).then(|| all.join("\n"))
}

impl Thread {
    /// The drawing `id`'s row, where this chat has it.
    pub fn drawing(&self, id: &str) -> Option<&Value> {
        self.items.get(*self.named.get(&draw::named(id))?)
    }

    pub(super) fn draw_note(&mut self, item: &Value) {
        let id = item["id"].as_str().unwrap_or("");
        let at = self.named.get(&draw::named(id)).copied();
        match (item["phase"].as_str(), at) {
            (Some("start"), None) if self.showing(item) && self.open.is_some() => {
                let mut row =
                    json!({"kind": "drawing", "drawing": id, "title": item["title"], "rev": 0});
                if item["ask"].is_string() {
                    row["ask"] = item["ask"].clone();
                }
                let at = self.kept_row(row);
                self.named.insert(draw::named(id), at);
            }
            // Its agent looks at it first; the user still sees it being drawn.
            (Some("held"), Some(at)) if self.showing(item) => {
                self.items[at]["held"] = json!({"rev": item["rev"], "text": item["text"]});
            }
            (Some("show"), Some(at)) if self.showing(item) => {
                let Some(row) = self.items[at].as_object_mut() else {
                    return;
                };
                row.remove("failed");
                row.remove("held");
                row.remove("page");
                row.insert("rev".into(), item["rev"].clone());
                match item["text"].is_string() {
                    true => row.insert("text".into(), item["text"].clone()),
                    false => row.remove("text"),
                };
                self.changed_items.insert(at);
            }
            (Some("failed"), Some(at)) if self.items[at]["rev"] == item["rev"] => {
                self.items[at]["failed"] = item["error"].clone();
                self.changed_items.insert(at);
            }
            _ => {}
        }
    }

    /// The page as its agent writes it, up to where it stands by itself, then the whole of it.
    pub(super) fn drawn(&mut self, item: &Value, ts: u64) {
        self.end_wait(ts);
        self.end_limit();
        let id = item["id"].as_str().unwrap_or("");
        let Some(&at) = self.named.get(&draw::named(id)) else {
            return;
        };
        let rev = self.items[at]["rev"].as_u64().unwrap_or(0);
        if self.items[at]["answer"].is_object() {
            return;
        }
        let Some(row) = self.items[at].as_object_mut() else {
            return;
        };
        if item["kind"] == "draw_delta" {
            // One shown before stays till its new page is done.
            if rev > 0 {
                return;
            }
            let was = row.get("page").and_then(Value::as_str);
            let was = was.filter(|_| item["at"] != 0).unwrap_or("");
            let page = was.to_string() + item["text"].as_str().unwrap_or("");
            row.insert("page".into(), page.into());
            row.remove("failed");
        } else if !item["error"].is_null() {
            row.remove("page");
            row.insert("failed".into(), item["error"].clone());
        } else {
            row.remove("failed");
            row.remove("held");
            match rev {
                0 => row.insert("page".into(), item["page"].clone()),
                _ => row.remove("page"),
            };
            row.insert("rev".into(), (rev + 1).into());
            row.insert("text".into(), item["shows"].clone());
            let page = item["page"].as_str().unwrap_or("").to_string();
            self.looks.push(Kept::Page(id.into(), rev + 1, page));
        }
        self.changed_items.insert(at);
    }

    /// Whether a drawing of the running turn is still to be shown.
    pub fn drawing_now(&self) -> bool {
        let mut rows = (self.named.iter()).filter(|(name, _)| name.starts_with("draw:"));
        self.open.is_some()
            && rows
                .any(|(_, at)| self.items[*at]["rev"] == 0 && self.items[*at]["failed"].is_null())
    }

    /// A turn ended: what it, or one it carried on, started to draw and never showed has failed, or
    /// shows as its agent last looked at it; a tool's page has failed.
    /// `from`: its first row.
    pub(super) fn undrawn(&mut self, from: usize) {
        let ours = |name: &str| name.starts_with("draw:") || name.starts_with("app:");
        let rows = (self.named.iter()).filter(|(name, _)| ours(name));
        let rows: Vec<usize> = rows.map(|(_, at)| *at).collect();
        for at in rows {
            if at < from && self.items[at]["page"].is_string() {
                self.items[at].as_object_mut().map(|row| row.remove("page"));
                self.changed_items.insert(at);
            }
            let row = &self.items[at];
            if row["rev"] == 0 && row["held"].is_object() {
                let held = self.items[at]["held"].take();
                self.items[at]["rev"] = held["rev"].clone();
                if held["text"].is_string() {
                    self.items[at]["text"] = held["text"].clone();
                }
                self.changed_items.insert(at);
                continue;
            }
            let undone = row["rev"] == 0 || row["kind"] == "app" && row["shown"] != true;
            if undone && row["failed"].is_null() {
                self.items[at]["failed"] = block::STOPPED.into();
                self.changed_items.insert(at);
            }
        }
    }
}
