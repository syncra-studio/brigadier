//! The widgets of old chats. No agent makes them now: each is one row of markdown, at the place it
//! was made, read from what its chat logged. Whatever can't be read is left out, never an error.

use super::Thread;
use crate::draw;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

/// One widget as logged: its messages, the user's answer among them, and its words for no widget.
#[derive(Default, Clone, Serialize, Deserialize)]
pub(super) struct Old {
    messages: Vec<Value>,
    fallback: Option<String>,
}

impl Thread {
    pub(super) fn a2ui_note(&mut self, item: &Value) {
        if !self.showing(item) {
            return;
        }
        let messages = item["messages"].as_array().cloned().unwrap_or_default();
        let ops = messages.iter().filter_map(Value::as_object);
        let id = (ops.flat_map(|m| m.values())).find_map(|op| op["surfaceId"].as_str());
        let name = id.map(|id| format!("a2ui:{id}"));
        let known = name.as_ref().and_then(|name| self.named.get(name));
        let at = match known {
            Some(&at) => at,
            None if self.open.is_some() => {
                let at = self.kept_row(json!({"kind": "a2ui", "text": ""}));
                self.named.extend(name.map(|name| (name, at)));
                at
            }
            None => return,
        };
        let old = self.old.entry(at).or_default();
        old.messages.extend(messages);
        if let Some(fallback) = item["fallback"].as_str() {
            old.fallback = Some(fallback.into());
        }
        self.a2ui_text(at);
    }

    /// The user's answer, in the order it came: a later update still changes what it left.
    pub(super) fn a2ui_answered(&mut self, at: usize, item: &Value) {
        let answer =
            json!({"answer": item["parts"]["a2ui"], "label": item["text"], "cid": item["cid"]});
        self.old.entry(at).or_default().messages.push(answer);
        self.a2ui_text(at);
    }

    pub(super) fn a2ui_undo(&mut self, at: usize, cid: &str) {
        let old = self.old.entry(at).or_default();
        old.messages
            .retain(|m| m["answer"].is_null() || m["cid"] != cid);
        self.a2ui_text(at);
    }

    fn a2ui_text(&mut self, at: usize) {
        match self.old.get(&at).and_then(Old::text) {
            Some(text) => self.items[at]["text"] = text.into(),
            None => self.hide(at),
        }
        self.changed_items.insert(at);
    }
}

impl Old {
    /// Its row's markdown; none once it was deleted.
    fn text(&self) -> Option<String> {
        let (mut widget, mut said) = (Widget::default(), None);
        for m in &self.messages {
            if m.get("deleteSurface").is_some() {
                return None;
            }
            let (new, update) = (&m["createSurface"], &m["updateComponents"]);
            if new.is_object() {
                widget.model = new["dataModel"].clone();
            }
            let nodes = [&new["components"], &update["components"]];
            for node in nodes.into_iter().filter_map(Value::as_array).flatten() {
                if let Some(id) = node["id"].as_str() {
                    widget.nodes.insert(id, node);
                }
            }
            if let Some(data) = m.get("updateDataModel").filter(|d| d.is_object()) {
                let path = data["path"].as_str().unwrap_or("");
                widget.set(path, &data["value"]);
            }
            if m["answer"].is_object() {
                said = Some(widget.answered(&m["answer"], &m["label"]));
            }
        }
        let mut blocks = widget.page().blocks;
        if blocks.is_empty() {
            let title = || widget.nodes.values().find_map(|n| widget.title(n));
            let fallback = self.fallback.as_deref().map(paragraphs);
            blocks = (fallback.filter(|f| !f.is_empty()))
                .or_else(|| title().map(|t| vec![format!("**{t}**")]))
                .unwrap_or_else(|| vec!["A widget was here.".into()]);
        }
        blocks.extend(said);
        Some(blocks.join("\n\n"))
    }
}

#[derive(Default)]
struct Widget<'a> {
    model: Value,
    nodes: BTreeMap<&'a str, &'a Value>,
}

/// What was read so far: its blocks, each field's path, label and value, and the parts seen.
#[derive(Default)]
struct Page<'a> {
    blocks: Vec<String>,
    fields: Vec<(Vec<String>, String, String)>,
    seen: HashSet<&'a str>,
}

impl Page<'_> {
    fn title(&mut self, title: Option<String>) {
        let title = title.map(|t| format!("**{t}**"));
        // A card and the form in it often have the same one.
        if title.is_some() && self.blocks.last() != title.as_ref() {
            self.blocks.extend(title);
        }
    }

    fn item(&mut self, words: &str) {
        match self.blocks.last_mut().filter(|b| b.starts_with("- ")) {
            Some(list) => *list += &format!("\n- {words}"),
            None => self.blocks.push(format!("- {words}")),
        }
    }

    fn table(&mut self, head: Vec<String>, rows: Vec<Vec<String>>) {
        let line = |cells: &Vec<String>| format!("| {} |", cells.join(" | "));
        let mut lines = vec![line(&head), line(&vec!["---".into(); head.len()])];
        lines.extend(rows.iter().map(line));
        self.blocks.push(lines.join("\n"));
    }
}

impl<'a> Widget<'a> {
    /// A property's value: itself, or what the data holds where it points.
    fn value<'v>(&'v self, property: &'v Value) -> &'v Value {
        match property["@path"].as_str() {
            Some("" | "/") => &self.model,
            Some(path) => self.model.pointer(path).unwrap_or(&Value::Null),
            None => property,
        }
    }

    fn list<'v>(&'v self, property: &'v Value) -> impl Iterator<Item = &'v Value> {
        let all = self.value(property).as_array().into_iter().flatten();
        all.filter(|v| !v.is_null())
    }

    /// A property's words, on one line and safe in markdown; none when it has none.
    fn words(&self, property: &Value) -> Option<String> {
        let text = match self.value(property) {
            Value::String(text) => plain(text),
            Value::Bool(on) => if *on { "Yes" } else { "No" }.into(),
            // 2.0 reads as 2, as it did.
            Value::Number(n) => plain(&match n.as_f64().filter(|_| n.is_f64()) {
                Some(n) => n.to_string(),
                None => n.to_string(),
            }),
            _ => return None,
        };
        (!text.is_empty()).then_some(text)
    }

    fn title(&self, node: &Value) -> Option<String> {
        let own = self.words(&node["title"]);
        own.or_else(|| match node["component"].as_str() {
            Some("Form" | "Tabs" | "Sparkline") => self.words(&node["label"]),
            Some("Title") => self.words(&node["text"]),
            _ => None,
        })
    }

    fn set(&mut self, path: &str, value: &Value) {
        if let Some(keys) = keys(path) {
            write(&mut self.model, &keys, value);
        }
    }

    /// Puts what the user sent in the widget, and says it in a line.
    fn answered(&mut self, answer: &Value, label: &Value) -> String {
        let action = &answer["action"];
        if !action.is_object() {
            return "Skipped".into();
        }
        let id = action["sourceComponentId"].as_str().unwrap_or("");
        let source = self.nodes.get(id).copied().unwrap_or(&Value::Null);
        let bound =
            ["onClick", "action", "onSubmit", "onAction"].map(|e| &source[e]["event"]["context"]);
        let mut sent = vec![];
        for (key, value) in action["context"].as_object().into_iter().flatten() {
            if let Some(path) = bound.iter().find_map(|b| b[key]["@path"].as_str()) {
                self.set(path, value);
                sent.extend(keys(path));
            }
        }
        let mut said: Vec<String> = (self.page().fields.into_iter())
            .filter(|(at, ..)| sent.iter().any(|path| at.starts_with(path)))
            .map(|(_, label, value)| format!("{label} {value}"))
            .collect();
        if said.is_empty() || source["component"] != "Form" {
            said.splice(0..0, self.words(label));
        }
        format!("Answered: {}", said.join(", "))
    }

    fn page(&self) -> Page<'a> {
        let mut page = Page::default();
        self.node("root", &mut page);
        page
    }

    fn node(&self, id: &str, page: &mut Page<'a>) {
        let Some((&id, &node)) = self.nodes.get_key_value(id) else {
            return;
        };
        // Each part once, so neither a loop nor a great depth is ever followed.
        if page.seen.len() >= 256 || !page.seen.insert(id) {
            return;
        }
        let words = |key: &str| self.words(&node[key]);
        let kind = node["component"].as_str().unwrap_or("");
        page.title(self.title(node));
        page.blocks.extend(words("subtitle"));
        match kind {
            "Text" => {
                let text = self.value(&node["text"]).as_str().unwrap_or("");
                match matches!(node["variant"].as_str(), Some("h1" | "h2" | "h3")) {
                    true => page.title(words("text")),
                    false => page.blocks.extend(paragraphs(text)),
                }
            }
            "Badge" | "Kbd" => page.blocks.extend(words("text")),
            "Link" => page.blocks.extend(self.link(&node["text"], &node["href"])),
            "Alert" => page.blocks.extend(words("message")),
            "Callout" => page.blocks.extend(words("text")),
            "EmptyState" => page.blocks.extend(words("description")),
            "Image" => page
                .blocks
                .extend(words("caption").or_else(|| words("description"))),
            "Stat" => {
                let delta = words("delta").map_or(String::new(), |d| format!(" ({d})"));
                page.item(&(field(words("label"), words("value")) + &delta));
            }
            "Progress" => {
                let done = words("value").map(|v| v + "%");
                page.item(&field(words("label"), done));
            }
            "KeyValueList" => {
                for fact in self.list(&node["items"]) {
                    page.item(&field(
                        self.words(&fact["label"]),
                        self.words(&fact["value"]),
                    ));
                }
            }
            "Timeline" => {
                for step in self.list(&node["items"]) {
                    let step = ["title", "time", "description"].map(|k| self.words(&step[k]));
                    page.item(&step.into_iter().flatten().collect::<Vec<_>>().join(" · "));
                }
            }
            "Tabs" | "Accordion" => {
                let key = if kind == "Tabs" { "tabs" } else { "items" };
                for part in self.list(&node[key]) {
                    page.title(self.words(&part["title"]));
                    let text = self.value(&part["text"]).as_str().unwrap_or("");
                    page.blocks.extend(paragraphs(text));
                    self.node(part["child"].as_str().unwrap_or(""), page);
                }
            }
            "Table" => self.table(node, page),
            "BarChart" | "LineChart" => self.chart(node, page),
            "Sparkline" => {
                page.blocks.extend(words("value"));
                let points = self.list(&node["values"]).filter_map(|v| self.words(v));
                page.table(vec!["Value".into()], points.map(|v| vec![v]).collect());
            }
            "TextField" | "TextArea" | "DateTimeInput" | "CheckBox" | "Switch" | "Select"
            | "RadioGroup" | "SegmentedControl" | "Slider" => {
                let chosen = self.value(&node["value"]);
                let option = self
                    .list(&node["options"])
                    .find(|o| o["value"] == *chosen && !chosen.is_null())
                    .and_then(|o| self.words(&o["label"]));
                let off = matches!(kind, "CheckBox" | "Switch").then(|| "No".to_string());
                let mut value = option.or_else(|| self.words(chosen)).or(off);
                if let (Some(value), Some(unit)) = (value.as_mut(), words("unit")) {
                    *value += &format!(" {unit}");
                }
                page.item(&field(words("label"), value.clone()));
                let path = node["value"]["@path"].as_str().and_then(keys);
                if let Some(path) = path {
                    let label = words("label").unwrap_or_default();
                    let value = value.unwrap_or_else(|| "–".into());
                    page.fields.push((path, label, value));
                }
            }
            _ => {}
        }
        for child in self.list(&node["children"]).filter_map(Value::as_str) {
            self.node(child, page);
        }
    }

    fn link(&self, text: &Value, href: &Value) -> Option<String> {
        let url = self.value(href).as_str().unwrap_or("");
        let text = self.words(text).or_else(|| self.words(href))?;
        let host = url
            .strip_prefix("https://")
            .and_then(|u| u.split(['/', '?', '#']).next());
        if host.is_none_or(|host| host.is_empty() || host.contains(['@', '\\'])) {
            return Some(text);
        }
        let mut safe = String::new();
        for c in url.chars() {
            match c {
                '&' => safe += "\\&",
                c if c.is_whitespace() || c.is_control() || "<>()\\|`".contains(c) => {
                    let bytes = c.to_string().into_bytes();
                    safe.extend(bytes.iter().map(|b| format!("%{b:02X}")));
                }
                c => safe.push(c),
            }
        }
        Some(format!("[{text}]({safe})"))
    }

    fn table(&self, node: &Value, page: &mut Page) {
        let columns: Vec<&Value> = self.list(&node["columns"]).collect();
        if columns.is_empty() {
            return;
        }
        let head = columns
            .iter()
            .map(|c| self.words(&c["label"]).unwrap_or_default());
        let cell = |cell: &Value| {
            let cell = self.value(cell);
            if !cell.is_object() {
                return self.words(cell).unwrap_or_default();
            }
            let text = if cell["text"].is_null() {
                &cell["value"]
            } else {
                &cell["text"]
            };
            let text = self.link(text, &cell["href"]);
            let both = [text, self.words(&cell["detail"])];
            both.into_iter().flatten().collect::<Vec<_>>().join(" · ")
        };
        let rows = self.list(&node["rows"]).map(|row| {
            let cells = columns
                .iter()
                .map(|c| cell(&row[c["key"].as_str().unwrap_or("")]));
            cells.collect()
        });
        page.table(head.collect(), rows.collect());
    }

    fn chart(&self, node: &Value, page: &mut Page) {
        let points: Vec<&Value> = self.list(&node["data"]).collect();
        let series = points.iter().any(|p| !p["series"].is_null());
        let unit = self.words(&node["unit"]).unwrap_or_else(|| "Value".into());
        let mut head = vec![String::new(), unit];
        if series {
            head.insert(1, "Series".into());
        }
        let keys = if series {
            &["x", "series", "y"][..]
        } else {
            &["x", "y"]
        };
        let rows = points.iter().map(|p| {
            let cells = keys.iter().map(|k| self.words(&p[*k]).unwrap_or_default());
            cells.collect()
        });
        page.table(head, rows.collect());
    }
}

fn field(label: Option<String>, value: Option<String>) -> String {
    let value = value.unwrap_or_else(|| "–".into());
    label.map_or(value.clone(), |label| format!("{label}: {value}"))
}

/// `text` on one line, nothing in it markdown.
fn plain(text: &str) -> String {
    let text = draw::line(text, usize::MAX);
    let number = text.trim_start_matches(|c: char| c.is_ascii_digit());
    // What opens a list or an underline: a sign, or a number's dot.
    let opens = match number.starts_with(['.', ')']) && number.len() < text.len() {
        true => Some(text.len() - number.len()),
        false => text.starts_with(['-', '+', '=']).then_some(0),
    };
    let digit = |at: &usize| text[at + 1..].starts_with(|c: char| c.is_ascii_digit());
    let opens = opens.filter(|at| !digit(at));
    let mut out = String::new();
    for (at, c) in text.char_indices() {
        if Some(at) == opens || "\\`*_[]<>|~#$&".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn paragraphs(text: &str) -> Vec<String> {
    let lines = text.lines().map(plain);
    lines.filter(|line| !line.is_empty()).collect()
}

/// A data path's keys; none for one no widget could have.
fn keys(path: &str) -> Option<Vec<String>> {
    let Some(path) = path.strip_prefix('/').filter(|p| !p.is_empty()) else {
        return matches!(path, "" | "/").then(Vec::new);
    };
    let keys = path.split('/');
    let keys: Vec<_> = keys
        .map(|k| k.replace("~1", "/").replace("~0", "~"))
        .collect();
    (keys.len() <= 32).then_some(keys)
}

fn write(model: &mut Value, keys: &[String], value: &Value) {
    let Some((key, rest)) = keys.split_first() else {
        *model = value.clone();
        return;
    };
    let gone = rest.is_empty() && value.is_null();
    if let Value::Array(items) = model {
        match key.parse::<usize>() {
            Ok(at) if at < items.len() && gone => drop(items.remove(at)),
            Ok(at) if at < items.len() => write(&mut items[at], rest, value),
            Ok(at) if at == items.len() && !gone => {
                items.push(Value::Null);
                write(&mut items[at], rest, value);
            }
            _ => {}
        }
        return;
    }
    if !model.is_object() {
        *model = json!({});
    }
    write(&mut model[key.as_str()], rest, value);
}
