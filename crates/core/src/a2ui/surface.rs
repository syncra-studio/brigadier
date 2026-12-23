//! The current widget and its reachable controls, as the clients render them.

use super::{answer, operation, path};
use serde_json::Value;
use std::collections::HashMap;
use std::io;

pub(crate) struct Surface<'a> {
    pub(crate) model: Value,
    nodes: HashMap<&'a str, &'a Value>,
}

pub(super) fn binding(value: &Value) -> Option<&str> {
    value["@path"].as_str().filter(|p| path(p))
}

impl<'a> Surface<'a> {
    pub fn read(messages: &'a [Value]) -> Option<Self> {
        let mut surface = Self {
            model: Value::Null,
            nodes: HashMap::new(),
        };
        for (kind, body) in messages.iter().filter_map(operation) {
            match kind {
                "createSurface" => {
                    surface.model = body
                        .get("dataModel")
                        .cloned()
                        .unwrap_or_else(|| Value::Object(Default::default()));
                }
                "updateDataModel" => {
                    let raw = body["path"].as_str().unwrap_or("");
                    write(&mut surface.model, &parts(raw), &body["value"]);
                }
                "deleteSurface" => return None,
                _ => {}
            }
            for node in body["components"].as_array().into_iter().flatten() {
                surface.nodes.insert(node["id"].as_str()?, node);
            }
        }
        Some(surface)
    }

    pub fn value<'v>(&'v self, property: &'v Value) -> &'v Value {
        resolve(&self.model, property)
    }

    pub fn reachable(&self) -> Option<Vec<&'a Value>> {
        let mut nodes = Vec::new();
        self.visit("root", &mut Vec::new(), &mut nodes)
            .then_some(nodes)
    }

    /// Strict validation with actionable fix hints for newly authored widgets.
    pub fn validate(&self) -> io::Result<()> {
        let mut reached = Vec::new();
        self.check_visit("root", &mut Vec::new(), &mut reached)?;
        for node in &reached {
            let id = node["id"].as_str().unwrap_or("");
            let kind = node["component"].as_str().unwrap_or("");
            let disabled = self.value(&node["disabled"]) == true;
            answer::check_formats(self, node)?;
            match kind {
                "TextField" | "TextArea" | "CheckBox" | "Switch" | "Select" | "RadioGroup"
                | "SegmentedControl" | "Slider" | "DateTimeInput"
                    if !disabled =>
                {
                    if binding(&node["value"]).is_none_or(|p| p.len() <= 1) {
                        return Err(io::Error::other(format!(
                            "{kind} \"{id}\" needs value: {{\"@path\":\"/{id}\"}} to be editable (literal values render locked)."
                        )));
                    }
                    if matches!(kind, "Select" | "RadioGroup" | "SegmentedControl") {
                        let has_opt = entries(self.value(&node["options"]))
                            .any(|o| o["value"].as_str().is_some_and(|s| !s.is_empty()));
                        if !has_opt {
                            return Err(io::Error::other(format!(
                                "{kind} \"{id}\" needs at least one option with a non-empty \"value\"."
                            )));
                        }
                    }
                }
                "Button" => {
                    let act = node
                        .get("onClick")
                        .filter(|v| !v.is_null())
                        .unwrap_or(&node["action"]);
                    if act["event"]["name"]
                        .as_str()
                        .is_none_or(|s| s.trim().is_empty())
                    {
                        return Err(io::Error::other(format!(
                            "Button \"{id}\" needs onClick: {{\"event\":{{\"name\":\"...\",\"context\":{{}}}}}}."
                        )));
                    }
                }
                "Form" => {
                    let ev = &node["onSubmit"]["event"];
                    if ev["name"].as_str().is_none_or(|s| s.trim().is_empty()) {
                        return Err(io::Error::other(format!(
                            "Form \"{id}\" needs onSubmit: {{\"event\":{{\"name\":\"...\",\"context\":{{...}}}}}}."
                        )));
                    }
                    if let Some(req) = node["required"].as_object() {
                        for key in req.keys() {
                            if ev["context"].get(key).is_none() {
                                return Err(io::Error::other(format!(
                                    "Form \"{id}\" lists required field \"{key}\" that is missing from onSubmit.event.context."
                                )));
                            }
                        }
                    }
                }
                "Callout" => {
                    let has_label = self
                        .value(&node["actionLabel"])
                        .as_str()
                        .is_some_and(|s| !s.is_empty());
                    if has_label
                        && node["onAction"]["event"]["name"]
                            .as_str()
                            .is_none_or(|s| s.trim().is_empty())
                    {
                        return Err(io::Error::other(format!(
                            "Callout \"{id}\" has actionLabel but is missing onAction.event.name."
                        )));
                    }
                }
                "Table" => {
                    let has_col = entries(self.value(&node["columns"])).any(|c| {
                        c["key"].as_str().is_some_and(|s| !s.is_empty())
                            && c["label"].as_str().is_some_and(|s| !s.is_empty())
                    });
                    if !has_col {
                        return Err(io::Error::other(format!(
                            "Table \"{id}\" needs at least one column with \"key\" and \"label\"."
                        )));
                    }
                }
                "BarChart" | "LineChart" => {
                    let has_pt = entries(self.value(&node["data"])).any(|pt| {
                        let x_ok = pt["x"].is_string() || pt["x"].is_number();
                        let y_ok = pt["y"].as_f64().is_some_and(f64::is_finite);
                        x_ok && y_ok
                    });
                    if !has_pt {
                        return Err(io::Error::other(format!(
                            "{kind} \"{id}\" needs at least one {{\"x\":...,\"y\":number}} data point."
                        )));
                    }
                }
                "Sparkline" => {
                    let has_val = entries(self.value(&node["values"]))
                        .any(|v| v.as_f64().is_some_and(f64::is_finite));
                    if !has_val {
                        return Err(io::Error::other(format!(
                            "Sparkline \"{id}\" needs at least one numeric value in \"values\"."
                        )));
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn check_visit(
        &self,
        id: &str,
        parents: &mut Vec<&'a str>,
        reached: &mut Vec<&'a Value>,
    ) -> io::Result<()> {
        let Some((&id, &node)) = self.nodes.get_key_value(id) else {
            return Err(io::Error::other(if parents.is_empty() {
                "Missing a root component with id \"root\".".to_string()
            } else {
                format!(
                    "Component \"{}\" references missing child \"{id}\".",
                    parents.last().unwrap()
                )
            }));
        };
        if parents.contains(&id) {
            return Err(io::Error::other(format!(
                "Component cycle detected at \"{id}\"."
            )));
        }
        if parents.len() >= 24 {
            return Err(io::Error::other("Widget tree is deeper than 24 levels."));
        }
        if reached.len() >= 256 {
            return Err(io::Error::other(
                "Widget tree has more than 256 rendered nodes.",
            ));
        }
        if node["component"] == "Form"
            && parents
                .iter()
                .any(|parent| self.nodes[parent]["component"] == "Form")
        {
            return Err(io::Error::other(format!(
                "Form \"{id}\" cannot be nested inside another Form."
            )));
        }
        reached.push(node);
        parents.push(id);
        match node["component"].as_str() {
            Some("Column" | "Row" | "Grid" | "Card" | "Section" | "Form") => {
                for child in entries(self.value(&node["children"])).filter_map(Value::as_str) {
                    self.check_visit(child, parents, reached)?;
                }
            }
            Some(kind @ ("Accordion" | "Tabs")) => {
                let key = if kind == "Accordion" { "items" } else { "tabs" };
                for child in entries(self.value(&node[key]))
                    .take(128)
                    .filter_map(|entry| entry["child"].as_str())
                    .filter(|child| !child.is_empty())
                {
                    self.check_visit(child, parents, reached)?;
                }
            }
            _ => {}
        }
        parents.pop();
        Ok(())
    }

    fn visit(&self, id: &str, parents: &mut Vec<&'a str>, reached: &mut Vec<&'a Value>) -> bool {
        let Some((&id, &node)) = self.nodes.get_key_value(id) else {
            return false;
        };
        if parents.len() >= 24 || parents.contains(&id) || reached.len() >= 256 {
            return false;
        }
        if node["component"] == "Form"
            && parents
                .iter()
                .any(|parent| self.nodes[parent]["component"] == "Form")
        {
            return false;
        }
        reached.push(node);
        parents.push(id);
        let valid = match node["component"].as_str() {
            Some("Column" | "Row" | "Grid" | "Card" | "Section" | "Form") => {
                entries(self.value(&node["children"]))
                    .filter_map(Value::as_str)
                    .all(|child| self.visit(child, parents, reached))
            }
            Some(kind @ ("Accordion" | "Tabs")) => {
                let key = if kind == "Accordion" { "items" } else { "tabs" };
                entries(self.value(&node[key]))
                    .take(128)
                    .filter_map(|entry| entry["child"].as_str())
                    .filter(|child| !child.is_empty())
                    .all(|child| self.visit(child, parents, reached))
            }
            _ => true,
        };
        parents.pop();
        valid
    }

    /// Rebuild submitted context from the model and only the typed, reachable control edits.
    /// A parent binding may carry edited descendants and unchanged read-only siblings.
    pub fn apply_submission<'v>(
        &mut self,
        nodes: &[&'a Value],
        expected: &Value,
        submitted: &'v Value,
    ) -> io::Result<Vec<(&'a str, &'v Value)>> {
        let mut model = self.model.clone();
        let mut edits = Vec::new();
        let mut context = Vec::new();
        let mut changes = Vec::new();
        let mut checks = Vec::new();
        for (key, value) in submitted.as_object().into_iter().flatten() {
            let property = expected.get(key).ok_or_else(|| {
                io::Error::other("The widget action has an unexpected context field.")
            })?;
            context.push((property, value));
            let Some(prefix) = binding(property).map(parts) else {
                continue;
            };
            for node in nodes {
                let Some(at) = binding(&node["value"]).filter(|p| p.len() > 1) else {
                    continue;
                };
                let path = parts(at);
                let Some(relative) = path.strip_prefix(prefix.as_slice()) else {
                    continue;
                };
                let Some(proposed) = lookup(value, relative) else {
                    continue;
                };
                let changed = !same(self.value(&node["value"]), proposed);
                if !(changed || relative.is_empty()) || valid(&model, node, proposed).is_none() {
                    continue;
                }
                checks.push((node, proposed));
                if changed {
                    changes.push((at, node));
                }
                if changed && !edits.iter().any(|(path, _)| *path == at) {
                    write(&mut model, &path, proposed);
                    edits.push((at, proposed));
                }
            }
        }
        // As in the apps, a bound limit or option list reads the model with every edit made.
        if checks
            .into_iter()
            .any(|(node, value)| valid(&model, node, value) != Some(true))
        {
            return Err(io::Error::other(
                "The widget action has an invalid field value.",
            ));
        }
        // The apps resolve `disabled` live: an edit goes through a control enabled before any
        // edit, or one that edits already let in enable. One that only enables itself never does.
        let mut allowed: Vec<&str> = vec![];
        loop {
            let mut before = self.model.clone();
            for (at, value) in edits.iter().filter(|(at, _)| allowed.contains(at)) {
                write(&mut before, &parts(at), value);
            }
            let known = allowed.len();
            for (at, node) in &changes {
                if !allowed.contains(at) && resolve(&before, &node["disabled"]) != true {
                    allowed.push(at);
                }
            }
            if allowed.len() == known {
                break;
            }
        }
        if changes.iter().any(|(at, _)| !allowed.contains(at)) {
            return Err(io::Error::other(
                "The widget action has an invalid field value.",
            ));
        }
        if context
            .into_iter()
            .any(|(property, value)| !same(resolve(&model, property), value))
        {
            return Err(io::Error::other("A fixed widget action value changed."));
        }
        self.model = model;
        Ok(edits)
    }
}

/// Whether `value` suits control `node` on `model`; None for a node that isn't a control.
fn valid(model: &Value, node: &Value, value: &Value) -> Option<bool> {
    let bound = |key: &str| resolve(model, &node[key]);
    Some(match node["component"].as_str()? {
        "TextField" if node["variant"] == "number" => value.as_str().is_some_and(answer::number),
        "TextField" | "TextArea" => value.is_string(),
        "DateTimeInput" => value.as_str().is_some_and(|text| {
            let limit = |key: &str| bound(key).as_str().filter(|limit| !limit.is_empty());
            text.is_empty()
                || answer::moment(node, text)
                    && limit("min").is_none_or(|min| text >= min)
                    && limit("max").is_none_or(|max| text <= max)
        }),
        "CheckBox" | "Switch" => value.is_boolean(),
        "Slider" => value.as_f64().is_some_and(|value| {
            let min = bound("min").as_f64().unwrap_or(0.0);
            let max = bound("max").as_f64().unwrap_or(100.0);
            (min..=max).contains(&value)
        }),
        "Select" | "RadioGroup" | "SegmentedControl" => value.as_str().is_some_and(|choice| {
            !choice.is_empty()
                && entries(bound("options"))
                    .take(128)
                    .any(|option| option["value"] == choice)
        }),
        _ => return None,
    })
}

fn resolve<'a>(model: &'a Value, property: &'a Value) -> &'a Value {
    match binding(property) {
        Some("/" | "") => model,
        Some(path) => model.pointer(path).unwrap_or(&Value::Null),
        None => property,
    }
}

fn lookup<'a>(mut value: &'a Value, parts: &[String]) -> Option<&'a Value> {
    for key in parts {
        value = if let Some(items) = value.as_array() {
            let at = key.parse::<usize>().ok()?;
            if at.to_string() != *key {
                return None;
            }
            items.get(at)?
        } else {
            value.get(key)?
        };
    }
    Some(value)
}

/// JavaScript sends one number representation, including inside objects and arrays: 42 and 42.0
/// are the same, but integers compare exactly, past where a float can tell them apart.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => match (whole(a), whole(b)) {
            (None, None) => a.as_f64() == b.as_f64(),
            (a, b) => a == b,
        },
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(key, a)| b.get(key).is_some_and(|b| same(a, b)))
        }
        _ => a == b,
    }
}

fn whole(n: &serde_json::Number) -> Option<i128> {
    n.as_i64()
        .map(i128::from)
        .or(n.as_u64().map(i128::from))
        .or_else(|| {
            n.as_f64()
                .filter(|f| f.fract() == 0.0 && f.abs() < 2f64.powi(64))
                .map(|f| f as i128)
        })
}

pub(super) fn entries(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

pub(super) fn parts(path: &str) -> Vec<String> {
    if path.is_empty() || path == "/" {
        return vec![];
    }
    path[1..]
        .split('/')
        .map(|key| key.replace("~1", "/").replace("~0", "~"))
        .collect()
}

fn write(model: &mut Value, keys: &[String], value: &Value) {
    let Some((key, keys)) = keys.split_first() else {
        *model = value.clone();
        return;
    };
    if let Some(items) = model.as_array_mut() {
        let Ok(at) = key.parse::<usize>() else { return };
        if at > items.len() || at.to_string() != *key {
            return;
        }
        if keys.is_empty() && value.is_null() {
            if at < items.len() {
                items.remove(at);
            }
        } else if at == items.len() {
            let mut item = Value::Null;
            write(&mut item, keys, value);
            items.push(item);
        } else {
            write(&mut items[at], keys, value);
        }
    } else {
        if !model.is_object() {
            *model = Value::Object(Default::default());
        }
        let fields = model.as_object_mut().unwrap();
        if keys.is_empty() && value.is_null() {
            fields.remove(key);
        } else {
            write(
                fields.entry(key.clone()).or_insert(Value::Null),
                keys,
                value,
            );
        }
    }
}
