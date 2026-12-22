//! A widget owns one row in the turn that created it. Later turns can update that row.

use super::Thread;
use crate::a2ui::{self, surface::Surface};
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

    pub fn a2ui_action(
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
        let event = &match component {
            Some("Button") => source
                .get("onClick")
                .filter(|value| !value.is_null())
                .unwrap_or(&source["action"]),
            Some("Form") => &source["onSubmit"],
            Some("Callout") => &source["onAction"],
            _ => return Err(unavailable()),
        }["event"];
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
        // A Recover's word on a widget action: taken, its edits are the widget's; sent again inside
        // another input, they wait on that one's delivery.
        if item["event"] == "confirmed" {
            let cid = item["cid"].as_str().unwrap_or("");
            if (self.claims.get(cid)).is_some_and(|(at, _)| self.items[*at]["kind"] == "a2ui") {
                match item["as"].as_str() {
                    Some(to) => {
                        let claim = self.claims.remove(cid).unwrap();
                        self.claims.insert(to.into(), claim);
                    }
                    None if item["error"].is_null() => self.delivered(cid),
                    None => {}
                }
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

    /// A widget action edits its widget once delivered, so one cancelled from its agent's queue
    /// changes nothing.
    pub(super) fn a2ui_submission(&mut self, item: &Value) {
        let submitted = &item["parts"]["a2ui"];
        if item["origin"] == "user"
            && let Some(surface) = submitted["action"]["surfaceId"].as_str()
            && let Some(&at) = self.named.get(&format!("a2ui:{surface}"))
        {
            let cid = item["cid"].as_str().unwrap_or("").to_string();
            if item["ack"] == true {
                self.acking.insert(cid.clone());
            }
            self.claims.insert(cid, (at, submitted.clone()));
        }
    }

    /// Its edits are the widget's now, if they still fit it.
    pub(super) fn a2ui_delivered(&mut self, submitted: &Value) {
        if let Some(surface) = submitted["action"]["surfaceId"].as_str()
            && let Some(&at) = self.named.get(&format!("a2ui:{surface}"))
            && let Ok((updates, _)) = self.a2ui_action(surface, submitted)
            && !updates.is_empty()
        {
            self.a2ui_update(at, &updates);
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
