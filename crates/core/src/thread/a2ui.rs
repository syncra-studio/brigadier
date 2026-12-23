//! A widget owns one row in the turn that created it. Later turns can update that row.

use super::Thread;
use crate::a2ui::{self, answer, surface::Surface};
use serde_json::{Value, json};
use std::io;

/// The notes a widget row folds: its agent's widget messages, and a Recover's word on an action.
pub(super) fn noted(item: &Value) -> bool {
    matches!(item["event"].as_str(), Some("a2ui" | "confirmed"))
}

impl Thread {
    fn a2ui_row(&self, surface: &str) -> Option<&Value> {
        let at = self.named.get(&format!("a2ui:{surface}"))?;
        self.items.get(*at).filter(|row| row["kind"] == "a2ui")
    }

    pub fn a2ui_rows(&self) -> impl Iterator<Item = &Value> {
        self.named
            .iter()
            .filter(|(id, _)| id.starts_with("a2ui:"))
            .filter_map(|(_, at)| self.items.get(*at))
            .filter(|row| row["kind"] == "a2ui" && row["hidden"] != true)
    }

    pub fn a2ui_change<'a>(&self, messages: &'a [Value], allow_new: bool) -> io::Result<&'a str> {
        let surface = a2ui::messages(messages)?;
        let previous = self
            .a2ui_row(surface)
            .and_then(|row| row["messages"].as_array())
            .map_or(&[][..], Vec::as_slice);
        a2ui::change(previous, messages, allow_new)
    }

    pub fn a2ui_verify(&self, messages: &[Value]) -> io::Result<()> {
        let surface = a2ui::messages(messages)?;
        let previous = self
            .a2ui_row(surface)
            .and_then(|row| row["messages"].as_array())
            .map_or(&[][..], Vec::as_slice);
        a2ui::verify(previous, messages)
    }

    /// Whether `submitted` may still answer its widget: one answer each, and a skip only of a form.
    /// `retry_of` names the answer already recorded when its own message goes again.
    pub fn a2ui_answer(
        &self,
        surface: &str,
        submitted: &Value,
        retry_of: Option<&str>,
    ) -> io::Result<Option<String>> {
        let row = self
            .a2ui_row(surface)
            .filter(|row| row["hidden"] != true)
            .ok_or_else(|| io::Error::other("This widget is unavailable."))?;
        if row["answer"].is_object() {
            return match retry_of.is_some_and(|cid| row["answer"]["cid"] == cid) {
                true => Ok(None),
                false => Err(io::Error::other(a2ui::ANSWERED)),
            };
        }
        if submitted["skip"].is_object() {
            let messages = row["messages"].as_array().map_or(&[][..], Vec::as_slice);
            return match answer::has_form(messages) {
                true => Ok(None),
                false => Err(io::Error::other("This widget has no form to skip.")),
            };
        }
        self.a2ui_action(surface, submitted).map(|(_, label)| label)
    }

    /// What the agent reads of an answer: the widget's own words, then the values as data.
    pub fn a2ui_words(&self, surface: &str, submitted: &Value) -> io::Result<String> {
        let mut messages = self
            .a2ui_row(surface)
            .and_then(|row| row["messages"].as_array())
            .cloned()
            .unwrap_or_default();
        if submitted["action"].is_object() {
            messages.extend(self.a2ui_action(surface, submitted)?.0);
        }
        Ok(answer::words(surface, &messages, submitted))
    }

    fn a2ui_action(
        &self,
        surface: &str,
        submitted: &Value,
    ) -> io::Result<(Vec<Value>, Option<String>)> {
        a2ui::check_action(surface, submitted)?;
        let messages = self
            .a2ui_row(surface)
            .filter(|row| row["hidden"] != true)
            .and_then(|row| row["messages"].as_array())
            .ok_or_else(|| io::Error::other("This widget is unavailable."))?;
        let action = &submitted["action"];
        let unavailable = || io::Error::other("This action is no longer available on the widget.");
        let mut current = Surface::read(messages).ok_or_else(unavailable)?;
        let reachable = current.reachable().ok_or_else(unavailable)?;
        let source = reachable
            .iter()
            .copied()
            .find(|node| node["id"] == action["sourceComponentId"])
            .ok_or_else(unavailable)?;
        let component = source["component"].as_str();
        let event = answer::event(source).ok_or_else(unavailable)?;
        if event["name"] != action["name"] {
            return Err(unavailable());
        }
        if component == Some("Form")
            && source["required"].as_object().is_some_and(|required| {
                required.keys().any(|key| {
                    action["context"][key]
                        .as_str()
                        .is_none_or(|text| text.trim().is_empty())
                })
            })
        {
            return Err(io::Error::other(
                "Fill in the required fields before submitting.",
            ));
        }
        let edits = current.apply_submission(&reachable, &event["context"], &action["context"])?;
        // The edits can change the tree: the source must still show, and be enabled, after them.
        let shown = current.reachable().ok_or_else(unavailable)?;
        if !shown.iter().any(|node| node["id"] == source["id"])
            || current.value(&source["disabled"]) == true
            || (component == Some("Callout")
                && current
                    .value(&source["actionLabel"])
                    .as_str()
                    .is_none_or(str::is_empty))
        {
            return Err(unavailable());
        }
        let has_user_msg = action["userMessage"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty());
        let label = match component {
            Some("Button") => current.value(&source["label"]).as_str(),
            Some("Form") => current
                .value(&source["submitLabel"])
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| (!has_user_msg).then_some("Submit")),
            Some("Callout") => current.value(&source["actionLabel"]).as_str(),
            _ => None,
        }
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
        let updates: Vec<_> = edits.into_iter().map(|(path, value)| {
            json!({"version":"1.0","updateDataModel":{"surfaceId":surface,"path":path,"value":value}})
        }).collect();
        if !updates.is_empty() {
            a2ui::change(messages, &updates, false)?;
        }
        Ok((updates, label))
    }

    pub(super) fn a2ui_note(&mut self, item: &Value) {
        // A Recover's word on a widget's answer: its agent took it, or it went inside another input.
        if item["event"] == "confirmed" {
            let cid = item["cid"].as_str().unwrap_or("");
            if self.a2ui_claim(cid).is_some() && (item["as"].is_string() || item["error"].is_null())
            {
                self.delivered(cid);
            }
            return;
        }
        if !self
            .fold
            .turn
            .as_ref()
            .is_some_and(|turn| item["turn"] == turn.id.as_str() && !turn.held && !turn.stopping)
        {
            return;
        }
        let Some(messages) = item["messages"].as_array() else {
            return;
        };
        let Ok(surface) = self.a2ui_change(messages, true) else {
            return;
        };
        let id = format!("a2ui:{surface}");
        if let Some(&at) = self.named.get(&id) {
            self.a2ui_update(at, messages);
            if let Some(fallback) = item["fallback"].as_str() {
                self.items[at]["fallback"] = fallback.into();
            }
        } else if self.open.is_some() {
            let mut row = json!({"kind":"a2ui","surfaceId":surface,"messages":messages});
            if let Some(fallback) = item["fallback"].as_str() {
                row["fallback"] = fallback.into();
            }
            if let Some(delete) = messages
                .last()
                .filter(|last| last.get("deleteSurface").is_some())
            {
                row["messages"] = json!([delete]);
                row["hidden"] = true.into();
            }
            let at = self.kept_row(row);
            self.named.insert(id, at);
        }
    }

    /// The row an answer not yet delivered is on.
    fn a2ui_claim(&self, cid: &str) -> Option<usize> {
        let at = self.claims.get(cid)?.0;
        (self.items[at]["kind"] == "a2ui").then_some(at)
    }

    /// The user's answer is on its widget once logged, its edits with it, till its agent refuses it
    /// (`a2ui_withdraw`).
    pub(super) fn a2ui_submission(&mut self, item: &Value) {
        let submitted = &item["parts"]["a2ui"];
        let Some(&at) = a2ui::target(submitted)
            .filter(|_| item["origin"] == "user")
            .and_then(|surface| self.named.get(&format!("a2ui:{surface}")))
        else {
            return;
        };
        let cid = item["cid"].as_str().unwrap_or("").to_string();
        if item["ack"] == true {
            self.acking.insert(cid.clone());
        }
        // The same answer sent again takes the place of the one its agent never took.
        let old = (self.claims.iter()).find(|(_, (row, _))| *row == at);
        if let Some(old) = old.map(|(cid, _)| cid.clone()) {
            self.a2ui_withdraw(&old);
        }
        // Sent again, it keeps the id it was first answered under: the lock knows its retry by it.
        let first = item["retry_of"].as_str().unwrap_or(&cid);
        let mut answer =
            json!({"cid": first, "kind": "skipped", "at": item["ts"], "delivered": false});
        let from = self.items[at]["messages"].as_array().map_or(0, Vec::len);
        let mut edits = 0;
        if let Some(action) = submitted.get("action") {
            let surface = action["surfaceId"].as_str().unwrap_or("");
            let (updates, label) = self.a2ui_action(surface, submitted).unwrap_or_default();
            if !updates.is_empty() {
                self.a2ui_update(at, &updates);
            }
            edits = updates.len();
            answer["kind"] = "answered".into();
            answer["source"] = action["sourceComponentId"].clone();
            answer["label"] = label.map_or(item["text"].clone(), Value::from);
        }
        self.items[at]["answer"] = answer;
        self.changed_items.insert(at);
        let claim = json!({"from": from, "edits": edits});
        self.claims.insert(cid, (at, claim));
    }

    pub(super) fn a2ui_delivered(&mut self, at: usize) {
        self.items[at]["answer"]["delivered"] = true.into();
        self.changed_items.insert(at);
    }

    /// An answer its agent never took (refused, or stopped before it ran) leaves its widget open
    /// again, as it was.
    pub(super) fn a2ui_withdraw(&mut self, cid: &str) {
        let Some(at) = self.a2ui_claim(cid) else {
            return;
        };
        let claim = self.claims.remove(cid).map(|(_, c)| c).unwrap_or_default();
        let n = |k: &str| claim[k].as_u64().unwrap_or(0) as usize;
        let edits = n("from")..n("from") + n("edits");
        if let Some(row) = self.items[at].as_object_mut() {
            row.remove("answer");
            // A deleted widget keeps only its delete.
            if let Some(Value::Array(messages)) = row.get_mut("messages")
                && edits.end <= messages.len()
            {
                messages.drain(edits);
            }
        }
        self.changed_items.insert(at);
    }

    /// Takes back each answer the status fold says its agent never confirmed: refused, its agent
    /// gone before it read it, or a Recover that couldn't tell. One sent again inside another input
    /// (`as`) stays.
    pub(super) fn a2ui_refused(&mut self) {
        let refused = |cid: &&String| {
            (self.fold.replies.get(*cid))
                .is_some_and(|r| !r["error"].is_null() && !r["as"].is_string())
        };
        let gone: Vec<_> = self.claims.keys().filter(refused).cloned().collect();
        for cid in gone {
            self.a2ui_withdraw(&cid);
        }
    }

    fn a2ui_update(&mut self, at: usize, messages: &[Value]) {
        let Some(saved) = self.items[at]["messages"].as_array_mut() else {
            return;
        };
        let delete = (messages.last()).filter(|last| last.get("deleteSurface").is_some());
        match delete {
            Some(delete) => *saved = vec![delete.clone()],
            None => saved.extend_from_slice(messages),
        }
        if delete.is_some() {
            self.hide(at);
        }
        self.changed_items.insert(at);
    }
}
