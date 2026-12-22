//! What `brigadier spaces` and `spaces show` print: the records read once, with each chat as the
//! daemon lists it.

use super::super::{refuse, str_of};
use super::space_id;
use brigadier_core::projects::Project;
use brigadier_core::spaces::{Folder, Live, Saved};
use serde_json::{Value, json};

/// The records read once, with the chats as the daemon lists them.
pub(super) struct View<'a> {
    saved: &'a Saved,
    list: &'a [Project],
    /// Unarchived chats, each marked with its space and folder.
    chats: Vec<Value>,
    me: Option<Value>,
}

impl<'a> View<'a> {
    pub(super) fn new(saved: &'a Saved, list: &'a [Project], rows: &[Value], me: &str) -> Self {
        let mark = |r: &Value| {
            let mut r = r.clone();
            saved.mark_row(&mut r);
            r
        };
        let me = rows.iter().find(|r| r["id"] == me).map(mark);
        // The sidebar's chats: workers and note chats aren't rows of their own there.
        let chats: Vec<Value> = (rows.iter())
            .filter(|r| r["archived"].is_null() || r["archived"] == false)
            .filter(|r| r["worker"].is_null() && r["noteChat"] != true)
            .map(mark)
            .collect();
        View {
            saved,
            list,
            chats,
            me,
        }
    }

    pub(super) fn space(&self, word: &str) -> Result<String, Value> {
        space_id(self.saved, word)
    }

    pub(super) fn project(&self, word: &str) -> Result<String, Value> {
        if let Some(p) = self.list.iter().find(|p| p.id == word) {
            return Ok(p.id.clone());
        }
        let named: Vec<_> = (self.list.iter())
            .filter(|p| p.name.eq_ignore_ascii_case(word))
            .collect();
        match named.as_slice() {
            [one] => Ok(one.id.clone()),
            [] => Err(refuse(&format!("No project {word:?}."))),
            _ => Err(refuse(&format!(
                "More than one project is named {word:?}: name it by id."
            ))),
        }
    }

    fn name(&self, space: &str) -> String {
        let s = self.saved.spaces.iter().find(|s| s.id == space);
        s.map_or(space.into(), |s| s.name.clone())
    }

    /// Where this session sits: its space, project and folder.
    pub(super) fn here(&self) -> Value {
        let Some(r) = &self.me else {
            return Value::Null;
        };
        json!({"space": r["space"], "project": r["project"], "folder": r["within"]})
    }

    fn here_line(&self) -> String {
        let h = self.here();
        let Some(space) = h["space"].as_str() else {
            return "This session isn't in Brigadier's list yet.\n".into();
        };
        let mut line = format!("You're in space {} ({space})", self.name(space));
        if let Some(p) = (h["project"].as_str()).and_then(|p| self.list.iter().find(|x| x.id == p))
        {
            line += &format!(", project {} ({})", p.name, p.id);
        }
        if let Some(f) = h["folder"].as_str().and_then(|f| self.saved.folder(f)) {
            line += &format!(", folder {} ({})", f.name, f.id);
        }
        line + ".\n"
    }

    /// The chats in `space` that `keep` takes.
    fn chats(&self, space: &str, keep: impl Fn(&Value) -> bool) -> Vec<Value> {
        (self.chats.iter())
            .filter(|r| r["space"] == space && keep(r))
            .map(|r| json!({"id": r["id"], "title": r["title"], "state": r["state"], "project": r["project"]}))
            .collect()
    }

    /// The chats in `space` and `project` (None: loose), outside folders.
    fn outside(&self, space: &str, project: Option<&str>) -> Vec<Value> {
        self.chats(space, |r| {
            r["project"].as_str() == project && r["within"].is_null()
        })
    }

    fn folder_json(&self, f: &Folder) -> Value {
        let live = match &f.live {
            None => Value::Null,
            Some(Live::Pulls) => "pulls".into(),
            Some(Live::Runs { schedule }) => format!("runs of {schedule}").into(),
        };
        let chats = self.chats(&f.space, |r| r["within"].as_str() == Some(&f.id));
        json!({"id": f.id, "name": f.name, "project": f.project, "parent": f.parent, "open": f.open,
            "pinned": f.pinned.is_some(), "live": live, "chats": chats})
    }

    /// One space whole: its look, projects with their chats, folders, loose chats.
    fn space_json(&self, id: &str) -> Value {
        let s = self.saved.spaces.iter().find(|s| s.id == id);
        let s = s.expect("a space checked by id");
        let projects: Vec<Value> = (self.list.iter())
            .filter(|p| self.saved.of_project(&p.id) == id)
            .map(|p| json!({"id": p.id, "name": p.name, "path": p.folder,
                "folded": self.saved.folded.contains(&p.id), "chats": self.outside(id, Some(&p.id))}))
            .collect();
        let folders: Vec<Value> = (self.saved.folders.iter())
            .filter(|f| f.space == id)
            .map(|f| self.folder_json(f))
            .collect();
        json!({"id": s.id, "name": s.name, "icon": s.icon, "colour": s.colour, "intensity": s.intensity,
            "folded": s.folded, "current": self.here()["space"] == id, "projects": projects,
            "folders": folders, "chats": self.outside(id, None)})
    }

    pub(super) fn list(&self) -> Value {
        let all: Vec<Value> = (self.saved.spaces.iter())
            .map(|s| self.space_json(&s.id))
            .collect();
        let mut text = self.here_line();
        let every = self.saved.inbox();
        text += &format!(
            "{} (all){} · {}: every space's projects and chats together\n",
            every.name,
            icon(&json!(every)),
            if self.saved.all_off { "off" } else { "on" }
        );
        text += &format!("{} space(s), in order:\n", all.len());
        for s in &all {
            let mark = if s["current"] == true { "* " } else { "  " };
            text += &format!(
                "{mark}{} ({}){}\n",
                str_of(s, "name"),
                str_of(s, "id"),
                icon(s)
            );
            for p in s["projects"].as_array().into_iter().flatten() {
                let folded = if p["folded"] == true {
                    " · folded"
                } else {
                    ""
                };
                let n = p["chats"].as_array().map_or(0, Vec::len);
                text += &format!(
                    "    project {} ({}) {}{folded}\n",
                    str_of(p, "name"),
                    str_of(p, "id"),
                    str_of(p, "path")
                );
                text += &format!("      {n} chat(s) outside folders\n");
            }
            for f in s["folders"].as_array().into_iter().flatten() {
                text += &format!("    {}\n", self.folder_line(f));
            }
            let loose = s["chats"].as_array().cloned().unwrap_or_default();
            text += &format!("    {} loose chat(s) outside folders\n", loose.len());
            for c in &loose {
                text += &format!("      {}\n", chat_line(c));
            }
        }
        text += "`brigadier spaces show <space>` has one space's whole tree.\n";
        json!({"ok": true, "here": self.here(), "all": self.saved.inbox_sent(), "spaces": all, "text": text})
    }

    fn folder_line(&self, f: &Value) -> String {
        let mut line = format!("folder {} ({})", str_of(f, "name"), str_of(f, "id"));
        if let Some(l) = f["live"].as_str() {
            line += &format!(" · live: {l}");
        }
        if let Some(p) = f["project"].as_str() {
            line += &format!(" · in project {p}");
        }
        if let Some(p) = f["parent"].as_str() {
            line += &format!(" · inside {p}");
        }
        if f["pinned"] == true {
            line += " · pinned";
        }
        if f["open"] == false {
            line += " · closed";
        }
        line + &format!(" · {} chat(s)", f["chats"].as_array().map_or(0, Vec::len))
    }

    pub(super) fn show(&self, id: &str) -> Result<Value, Value> {
        let s = self.space_json(id);
        let current = if s["current"] == true {
            " · you're here"
        } else {
            ""
        };
        let mut text = format!(
            "Space {} ({}){}{current}\n",
            str_of(&s, "name"),
            str_of(&s, "id"),
            icon(&s)
        );
        let folders = s["folders"].as_array().cloned().unwrap_or_default();
        text += &self.tree(&folders, None, 1);
        for p in s["projects"].as_array().into_iter().flatten() {
            let folded = if p["folded"] == true {
                " · folded"
            } else {
                ""
            };
            text += &format!(
                "  project {} ({}) {}{folded}\n",
                str_of(p, "name"),
                str_of(p, "id"),
                str_of(p, "path")
            );
            for c in p["chats"].as_array().into_iter().flatten() {
                text += &format!("    {}\n", chat_line(c));
            }
        }
        text += "  loose chats (no project)\n";
        for c in s["chats"].as_array().into_iter().flatten() {
            text += &format!("    {}\n", chat_line(c));
        }
        Ok(json!({"ok": true, "here": self.here(), "space": s, "text": text}))
    }

    /// The folders under `parent`, each with its chats, nested.
    fn tree(&self, folders: &[Value], parent: Option<&str>, depth: usize) -> String {
        let pad = "  ".repeat(depth);
        let mut text = String::new();
        for f in (folders.iter()).filter(|f| f["parent"].as_str() == parent) {
            text += &format!("{pad}{}\n", self.folder_line(f));
            text += &self.tree(folders, f["id"].as_str(), depth + 1);
            for c in f["chats"].as_array().into_iter().flatten() {
                text += &format!("{pad}  {}\n", chat_line(c));
            }
        }
        text
    }
}

fn icon(s: &Value) -> String {
    s["icon"]
        .as_str()
        .map_or(String::new(), |i| format!(" {i}"))
}

fn chat_line(c: &Value) -> String {
    let title = c["title"]
        .as_str()
        .filter(|t| !t.is_empty())
        .unwrap_or("Untitled");
    format!("{}  {title} · {}", str_of(c, "id"), str_of(c, "state"))
}
