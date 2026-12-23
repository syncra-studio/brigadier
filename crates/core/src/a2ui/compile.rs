//! Ergonomic widget builders (`form`, `table`, `chart`, nested `show`, `update`) that compile
//! deterministically into canonical A2UI v1.0 wire messages.

pub use super::data::{chart, table};
use super::data::{flatten_node, flatten_root};
use super::{CATALOG, id as valid_id, read};
use serde_json::{Map, Value, json};
use std::collections::HashSet;
use std::io;

pub(super) fn err(msg: impl Into<String>) -> io::Error {
    io::Error::other(msg.into())
}

pub(super) fn catalog_id() -> &'static str {
    CATALOG["catalogId"].as_str().unwrap_or_default()
}

pub(super) fn surface_id(spec: &Value, prefix: &str) -> io::Result<String> {
    let given = spec["id"].as_str().or_else(|| spec["surfaceId"].as_str());
    match given {
        Some(s) => {
            if !valid_id(&Value::String(s.to_string())) {
                return Err(err(
                    "surface id must be a non-empty string up to 160 chars.",
                ));
            }
            Ok(s.to_string())
        }
        None => {
            let short: String = crate::adapters::uuid().chars().take(8).collect();
            Ok(format!("{prefix}-{short}"))
        }
    }
}

fn pointer_escape(key: &str) -> String {
    key.replace('~', "~0").replace('/', "~1")
}

fn field_path(name: &str) -> String {
    format!("/{}", pointer_escape(name))
}

pub(super) fn parse_obj(raw: &str, what: &str) -> io::Result<Value> {
    let v: Value =
        serde_json::from_str(raw).map_err(|e| err(format!("Invalid {what} JSON: {e}")))?;
    if !v.is_object() {
        return Err(err(format!(
            "`brigadier a2ui {what}` expects a JSON object."
        )));
    }
    Ok(v)
}

fn scalar_str(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn normalize_options(value: &Value, field: &str) -> io::Result<Vec<Value>> {
    let items = value.as_array().filter(|a| !a.is_empty()).ok_or_else(|| {
        err(format!(
            "Field \"{field}\" needs a non-empty \"options\" array."
        ))
    })?;
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        match item {
            Value::String(s) if !s.trim().is_empty() => out.push(json!({"label": s, "value": s})),
            Value::Number(n) => out.push(json!({"label": n.to_string(), "value": n.to_string()})),
            Value::Object(obj) => {
                let val = obj.get("value").and_then(scalar_str).ok_or_else(|| {
                    err(format!(
                        "Field \"{field}\" option needs a non-empty \"value\"."
                    ))
                })?;
                let label = obj
                    .get("label")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&val);
                out.push(json!({"label": label, "value": val}));
            }
            _ => {
                return Err(err(format!(
                    "Field \"{field}\" options must be strings or {{\"label\",\"value\"}} objects."
                )));
            }
        }
    }
    Ok(out)
}

/// Compile `brigadier a2ui form <JSON>` into a single canonical A2UI v1.0 `createSurface`.
pub fn form(raw: &str) -> io::Result<(Vec<Value>, Option<String>)> {
    let spec = parse_obj(raw, "form")?;
    let sid = surface_id(&spec, "form")?;
    let fields = spec["fields"]
        .as_array()
        .filter(|a| !a.is_empty())
        .ok_or_else(|| err("`form` needs a non-empty \"fields\" array."))?;
    let title = spec["title"].as_str().unwrap_or("");
    let description = spec["description"].as_str().unwrap_or("");
    let submit = spec["submit"]
        .as_str()
        .or_else(|| spec["submitLabel"].as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("Submit");
    let action = spec["action"]
        .as_str()
        .or_else(|| spec["event"].as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("submit");

    let mut components = Vec::new();
    let mut form_children = Vec::new();
    let mut model = Map::new();
    let mut context = Map::new();
    let mut required = Map::new();
    let mut seen = HashSet::new();
    let mut labels = Vec::new();

    for (idx, field) in fields.iter().enumerate() {
        let obj = field
            .as_object()
            .ok_or_else(|| err(format!("Field #{idx} must be a JSON object.")))?;
        let name = obj
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty() && !s.contains('/'))
            .ok_or_else(|| {
                err(format!(
                    "Field #{idx} needs a non-empty \"name\" without '/'."
                ))
            })?;
        if !seen.insert(name.to_string()) {
            return Err(err(format!("Duplicate field name \"{name}\".")));
        }
        let kind_raw = obj
            .get("type")
            .or_else(|| obj.get("component"))
            .or_else(|| obj.get("kind"))
            .and_then(Value::as_str)
            .unwrap_or("text");
        let kind = kind_raw.to_ascii_lowercase();
        let component = match kind.as_str() {
            "text" | "textfield" | "input" | "string" => "TextField",
            "textarea" | "multiline" => "TextArea",
            "select" | "dropdown" => "Select",
            "radio" | "radiogroup" => "RadioGroup",
            "segmented" | "segmentedcontrol" => "SegmentedControl",
            "checkbox" | "check" => "CheckBox",
            "switch" | "toggle" | "bool" | "boolean" => "Switch",
            "slider" | "range" => "Slider",
            "number" if obj.contains_key("min") && obj.contains_key("max") => "Slider",
            "number" => "TextField",
            "time" | "date" | "datetime" | "datetimeinput" => "DateTimeInput",
            other => {
                return Err(err(format!(
                    "Field \"{name}\": unknown type \"{other}\". Use text, textarea, select, radio, segmented, checkbox, switch, slider, number, time, date, or datetime."
                )));
            }
        };
        let label = obj
            .get("label")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(name);
        labels.push(label.to_string());
        let path = field_path(name);
        let id = format!("f_{idx}");
        let mut node = Map::new();
        node.insert("id".into(), id.clone().into());
        node.insert("component".into(), component.into());
        node.insert("label".into(), label.into());
        node.insert("value".into(), json!({"@path": path}));
        if obj.get("disabled") == Some(&Value::Bool(true)) {
            node.insert("disabled".into(), true.into());
        }

        let initial = obj.get("value").or_else(|| obj.get("default"));
        match component {
            "TextField" | "TextArea" => {
                if let Some(ph) = obj.get("placeholder").and_then(Value::as_str) {
                    node.insert("placeholder".into(), ph.into());
                }
                if kind == "number" {
                    node.insert("variant".into(), "number".into());
                }
                let val = match initial {
                    Some(Value::Number(n)) if kind == "number" => n.to_string(),
                    other => other.and_then(Value::as_str).unwrap_or("").into(),
                };
                model.insert(name.into(), val.into());
            }
            "DateTimeInput" => {
                for (key, other) in [("enableDate", "time"), ("enableTime", "date")] {
                    if kind != other {
                        node.insert(key.into(), true.into());
                    }
                }
                for key in ["min", "max"] {
                    if let Some(limit) = obj.get(key).filter(|v| !v.is_null()) {
                        node.insert(key.into(), limit.clone());
                    }
                }
                let val = initial.filter(|v| !v.is_null()).cloned();
                model.insert(name.into(), val.unwrap_or_else(|| "".into()));
            }
            "CheckBox" | "Switch" => {
                let val = initial.and_then(Value::as_bool).unwrap_or(false);
                model.insert(name.into(), val.into());
            }
            "Slider" => {
                let min = obj.get("min").and_then(Value::as_f64).unwrap_or(0.0);
                let max = obj.get("max").and_then(Value::as_f64).unwrap_or(100.0);
                if min >= max {
                    return Err(err(format!(
                        "Slider \"{name}\" needs min ({min}) < max ({max})."
                    )));
                }
                node.insert("min".into(), json!(min));
                node.insert("max".into(), json!(max));
                if let Some(step) = obj.get("step").and_then(Value::as_f64).filter(|s| *s > 0.0) {
                    node.insert("step".into(), json!(step));
                }
                if let Some(unit) = obj.get("unit").and_then(Value::as_str) {
                    node.insert("unit".into(), unit.into());
                }
                let val = initial
                    .and_then(Value::as_f64)
                    .unwrap_or(min)
                    .clamp(min, max);
                model.insert(name.into(), json!(val));
            }
            "Select" | "RadioGroup" | "SegmentedControl" => {
                let opts = normalize_options(&field["options"], name)?;
                let default = opts[0]["value"].as_str().unwrap_or("");
                let chosen = initial
                    .and_then(|v| match v {
                        Value::String(s) => Some(s.clone()),
                        Value::Number(n) => Some(n.to_string()),
                        _ => None,
                    })
                    .filter(|s| opts.iter().any(|o| o["value"] == s.as_str()))
                    .unwrap_or_else(|| default.to_string());
                node.insert("options".into(), Value::Array(opts));
                model.insert(name.into(), chosen.into());
            }
            _ => {}
        }

        if matches!(
            component,
            "TextField"
                | "TextArea"
                | "DateTimeInput"
                | "Select"
                | "RadioGroup"
                | "SegmentedControl"
        ) {
            match obj.get("required") {
                Some(Value::Bool(true)) => {
                    required.insert(name.into(), format!("{label} is required.").into());
                }
                Some(Value::String(msg)) if !msg.trim().is_empty() => {
                    required.insert(name.into(), msg.clone().into());
                }
                _ => {}
            }
        }

        context.insert(name.into(), json!({"@path": path}));
        form_children.push(Value::String(id));
        components.push(Value::Object(node));
    }

    let mut form_node = json!({
        "id": "form",
        "component": "Form",
        "submitLabel": submit,
        "children": form_children,
        "onSubmit": {"event": {"name": action, "context": context}}
    });
    if !title.is_empty() {
        form_node["label"] = title.into();
    }
    if !required.is_empty() {
        form_node["required"] = Value::Object(required);
    }

    let mut card_children = Vec::new();
    if !description.is_empty() {
        components.push(json!({
            "id": "desc",
            "component": "Text",
            "variant": "caption",
            "text": description
        }));
        card_children.push(Value::String("desc".into()));
    }
    card_children.push(Value::String("form".into()));
    components.push(form_node);

    let mut root = json!({"id": "root", "component": "Card", "children": card_children});
    if !title.is_empty() {
        root["title"] = title.into();
    }
    components.insert(0, root);

    let fallback = spec["fallback"].as_str().map(String::from).or_else(|| {
        let head = if title.is_empty() { "Form" } else { title };
        Some(format!("{head}: {}", labels.join(", ")))
    });
    let msg = json!({
        "version": "1.0",
        "createSurface": {
            "surfaceId": sid,
            "catalogId": catalog_id(),
            "components": components,
            "dataModel": Value::Object(model)
        }
    });
    Ok((vec![msg], fallback))
}

fn data_updates(sid: &str, data: &Value) -> io::Result<Vec<Value>> {
    let obj = data
        .as_object()
        .ok_or_else(|| err("\"data\" must be a JSON object."))?;
    Ok(obj
        .iter()
        .map(|(k, v)| {
            json!({
                "version": "1.0",
                "updateDataModel": {
                    "surfaceId": sid,
                    "path": field_path(k),
                    "value": v
                }
            })
        })
        .collect())
}

/// Compile `brigadier a2ui show <JSON>`: accepts raw A2UI v1.0 wire messages OR a shorthand
/// nested component tree (`{id?, data?, root: {component, ...}}` or `{component, ...}`).
pub fn show(raw: &str) -> io::Result<(Vec<Value>, Option<String>)> {
    let value: Value =
        serde_json::from_str(raw).map_err(|e| err(format!("Invalid widget JSON: {e}")))?;
    let is_wire = match &value {
        Value::Array(_) => true,
        Value::Object(o) => o.get("version") == Some(&Value::String("1.0".into())),
        _ => false,
    };
    if is_wire {
        return Ok((read(raw)?, None));
    }
    let obj = value
        .as_object()
        .ok_or_else(|| err("Give an A2UI 1.0 message/array or a widget JSON object."))?;
    let sid = surface_id(&value, "w")?;
    let owned_root;
    let root = if let Some(r) = obj.get("root") {
        r
    } else if obj.get("component").is_some() {
        let mut cleaned = obj.clone();
        for wrapper in ["data", "dataModel", "fallback", "surfaceId"] {
            cleaned.remove(wrapper);
        }
        owned_root = Value::Object(cleaned);
        &owned_root
    } else {
        return Err(err(
            "Give A2UI 1.0 JSON or a shorthand object with \"root\" or \"component\".",
        ));
    };
    let mut create = json!({
        "surfaceId": sid,
        "catalogId": catalog_id(),
        "components": flatten_root(root)?
    });
    if let Some(data) = obj.get("data").or_else(|| obj.get("dataModel")) {
        if !data.is_object() {
            return Err(err("\"data\" must be a JSON object."));
        }
        create["dataModel"] = data.clone();
    }
    let fallback = obj
        .get("fallback")
        .and_then(Value::as_str)
        .map(String::from);
    Ok((
        vec![json!({"version": "1.0", "createSurface": create})],
        fallback,
    ))
}

/// Compile `brigadier a2ui update <surfaceId> <JSON>` into canonical A2UI v1.0 update messages.
pub fn update(sid: &str, raw: &str) -> io::Result<(Vec<Value>, Option<String>)> {
    if !valid_id(&Value::String(sid.to_string())) {
        return Err(err("Invalid surfaceId."));
    }
    let spec = parse_obj(raw, "update")?;
    if spec["delete"] == Value::Bool(true) {
        return Ok((
            vec![json!({"version": "1.0", "deleteSurface": {"surfaceId": sid}})],
            None,
        ));
    }
    let mut batch = Vec::new();
    if let Some(root) = spec.get("root") {
        batch.push(json!({"version": "1.0", "updateComponents": {"surfaceId": sid, "components": flatten_root(root)?}}));
    } else if let Some(list) = spec.get("components").and_then(Value::as_array) {
        let (mut out, mut counter, mut used) = (Vec::new(), 0, HashSet::new());
        for item in list {
            flatten_node(item, None, &mut out, &mut counter, &mut used)?;
        }
        batch.push(
            json!({"version": "1.0", "updateComponents": {"surfaceId": sid, "components": out}}),
        );
    }
    if let Some(data) = spec.get("data").or_else(|| spec.get("dataModel")) {
        batch.extend(data_updates(sid, data)?);
    } else if spec.get("path").is_some() && spec.get("value").is_some() {
        batch.push(json!({"version": "1.0", "updateDataModel": {"surfaceId": sid, "path": spec["path"], "value": spec["value"]}}));
    }
    if batch.is_empty() {
        return Err(err(
            "`update` needs \"root\", \"components\", \"data\", {\"path\",\"value\"}, or {\"delete\":true}.",
        ));
    }
    Ok((batch, spec["fallback"].as_str().map(String::from)))
}
