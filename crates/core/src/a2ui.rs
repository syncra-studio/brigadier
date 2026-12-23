//! A2UI v1.0 wire validation before widget data crosses into a session or its renderer.

pub(crate) mod answer;
pub mod compile;
mod data;
pub(crate) mod surface;

use serde_json::Value;
use std::io;
use std::path::Path;
use std::sync::LazyLock;

pub const KEY: &str = "a2ui";
static CATALOG: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../app/shared/a2ui/catalog.json"))
        .expect("the bundled A2UI catalog is JSON")
});
const MAX_BYTES: usize = 120 * 1024;
const MAX_ACTION: usize = 8 * 1024;
const MAX_MESSAGES: usize = 128;
const MAX_COMPONENTS: usize = 128;
/// The most of one widget's `modelContent` its agent is told, and of all of a chat's.
const MODEL_BYTES: usize = 16 * 1024;
pub const MODEL_TOTAL: usize = 128 * 1024;

pub fn enabled(data: &Path) -> bool {
    std::fs::read(data.join("settings.json"))
        .ok()
        .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
        .is_none_or(|settings| settings[KEY] != "false")
}

pub fn catalog() -> &'static Value {
    &CATALOG
}

pub fn read(raw: &str) -> io::Result<Vec<Value>> {
    let value = parse(raw, MAX_BYTES)?;
    let batch = match value {
        Value::Array(messages) => messages,
        message => vec![message],
    };
    messages(&batch)?;
    Ok(batch)
}

fn parse(raw: &str, limit: usize) -> io::Result<Value> {
    require(raw.len() <= limit, "The widget data is too large.")?;
    Ok(serde_json::from_str(raw)?)
}

fn require(valid: bool, message: &str) -> io::Result<()> {
    if valid {
        Ok(())
    } else {
        Err(io::Error::other(message.to_owned()))
    }
}

fn id(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|s| !s.trim().is_empty() && s.len() <= 160 && !s.chars().any(char::is_control))
}

fn safe(value: &Value, depth: usize) -> bool {
    depth <= 32
        && match value {
            Value::Array(items) => items.iter().all(|v| safe(v, depth + 1)),
            Value::Object(fields) => fields.iter().all(|(key, value)| {
                !matches!(key.as_str(), "__proto__" | "prototype" | "constructor")
                    && safe(value, depth + 1)
            }),
            _ => true,
        }
}

fn fields(value: &Value, allowed: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|fields| fields.keys().all(|key| allowed.contains(&key.as_str())))
}

fn suggest_component(name: &str) -> Option<&'static str> {
    let lower = name.to_ascii_lowercase();
    let alias = match lower.as_str() {
        "input" | "textinput" | "field" => Some("TextField"),
        "multiline" => Some("TextArea"),
        "checkbox" | "check" => Some("CheckBox"),
        "toggle" => Some("Switch"),
        "dropdown" | "picker" | "combobox" => Some("Select"),
        "date" | "time" | "datetime" | "datepicker" | "timepicker" | "calendar" => {
            Some("DateTimeInput")
        }
        "number" | "numberfield" => Some("TextField"),
        "radio" => Some("RadioGroup"),
        "segmented" | "segment" => Some("SegmentedControl"),
        "range" => Some("Slider"),
        "heading" | "header" => Some("Title"),
        "vstack" | "stack" => Some("Column"),
        "hstack" => Some("Row"),
        "chart" | "bar" => Some("BarChart"),
        "line" => Some("LineChart"),
        "spark" => Some("Sparkline"),
        "kv" | "keyvalue" | "list" => Some("KeyValueList"),
        "metric" | "kpi" => Some("Stat"),
        "banner" | "notice" => Some("Callout"),
        "hr" | "separator" => Some("Divider"),
        _ => None,
    };
    if alias.is_some() {
        return alias;
    }
    let map = CATALOG["components"].as_object()?;
    for key in map.keys() {
        if key.eq_ignore_ascii_case(name) {
            return Some(key.as_str());
        }
    }
    None
}

fn check_fields(kind: &str, idx: usize, value: &Value, allowed: &[&str]) -> io::Result<()> {
    let obj = value.as_object().ok_or_else(|| {
        io::Error::other(format!(
            "Invalid A2UI: message {idx} ({kind}) must be an object."
        ))
    })?;
    for key in obj.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(io::Error::other(format!(
                "Invalid A2UI: message {idx} ({kind}) has unexpected field \"{key}\". Allowed: {}.",
                allowed.join(", ")
            )));
        }
    }
    Ok(())
}

fn check_components(idx: usize, value: &Value) -> io::Result<()> {
    let items = value.as_array().ok_or_else(|| {
        io::Error::other(format!(
            "Invalid A2UI: message {idx} \"components\" must be an array."
        ))
    })?;
    if items.len() > MAX_COMPONENTS {
        return Err(io::Error::other(format!(
            "Invalid A2UI: message {idx} has too many components ({} > {MAX_COMPONENTS}).",
            items.len()
        )));
    }
    let mut ids = std::collections::HashSet::new();
    for (ci, component) in items.iter().enumerate() {
        if !id(&component["id"]) {
            return Err(io::Error::other(format!(
                "Invalid A2UI: message {idx}, component #{ci} needs a non-empty string \"id\"."
            )));
        }
        let cid = component["id"].as_str().unwrap_or("");
        if !ids.insert(cid) {
            return Err(io::Error::other(format!(
                "Invalid A2UI: message {idx} has duplicate component id \"{cid}\"."
            )));
        }
        let name = component["component"].as_str().unwrap_or("");
        if CATALOG["components"].get(name).is_none() {
            let hint = suggest_component(name)
                .map(|s| format!(" Did you mean \"{s}\"?"))
                .unwrap_or_else(|| " Run `brigadier a2ui help` for valid components.".into());
            return Err(io::Error::other(format!(
                "Invalid A2UI: component \"{cid}\" has unknown type \"{name}\".{hint}"
            )));
        }
        if component
            .get("@catalogId")
            .is_some_and(|catalog| catalog != &CATALOG["catalogId"])
        {
            return Err(io::Error::other(format!(
                "Invalid A2UI: component \"{cid}\" @catalogId must be {}.",
                CATALOG["catalogId"]
            )));
        }
    }
    Ok(())
}

/// The four surface operations retained in the thread's durable history.
pub(crate) fn operation(message: &Value) -> Option<(&str, &Value)> {
    let fields = message.as_object()?;
    if fields.len() != 2 || message["version"] != "1.0" {
        return None;
    }
    fields
        .iter()
        .find(|(key, _)| key.as_str() != "version")
        .map(|(key, value)| (key.as_str(), value))
}

pub(crate) fn path(path: &str) -> bool {
    path.len() <= 2048
        && (path.is_empty() || path.starts_with('/'))
        && path.split('/').count() <= 33
        && path
            .split('/')
            .all(|part| !matches!(part, "__proto__" | "prototype" | "constructor"))
}

/// Every message in a batch applies to the same surface.
pub(crate) fn messages(batch: &[Value]) -> io::Result<&str> {
    require(
        !batch.is_empty() && batch.len() <= MAX_MESSAGES,
        "Give one or more A2UI 1.0 messages.",
    )?;
    require(
        batch.iter().map(|v| v.to_string().len()).sum::<usize>() <= MAX_BYTES,
        "The widget data is too large.",
    )?;
    let surface = operation(&batch[0])
        .map(|(_, body)| &body["surfaceId"])
        .filter(|surface| id(surface))
        .ok_or_else(|| io::Error::other("A2UI messages need a surfaceId."))?;
    for (idx, message) in batch.iter().enumerate() {
        let Some((kind, body)) = operation(message) else {
            return Err(io::Error::other(format!(
                "Invalid A2UI: message {idx} needs {{\"version\":\"1.0\", \"<op>\": {{...}}}} with one operation."
            )));
        };
        if &body["surfaceId"] != surface {
            return Err(io::Error::other(format!(
                "Invalid A2UI: message {idx} ({kind}) must share surfaceId {surface}."
            )));
        }
        if !safe(body, 0) {
            return Err(io::Error::other(format!(
                "Invalid A2UI: message {idx} ({kind}) has too-deep nesting or a disallowed key."
            )));
        }
        match kind {
            "createSurface" => {
                check_fields(
                    kind,
                    idx,
                    body,
                    &[
                        "surfaceId",
                        "catalogId",
                        "components",
                        "dataModel",
                        "sendDataModel",
                        "metadata",
                    ],
                )?;
                if body["catalogId"] != CATALOG["catalogId"] {
                    return Err(io::Error::other(format!(
                        "Invalid A2UI: message {idx} (createSurface) catalogId must be {}.",
                        CATALOG["catalogId"]
                    )));
                }
                if let Some(c) = body.get("components") {
                    check_components(idx, c)?;
                }
                require(
                    body.get("dataModel").is_none_or(Value::is_object),
                    "Invalid A2UI: createSurface dataModel must be an object.",
                )?;
                require(
                    body.get("sendDataModel").is_none_or(Value::is_boolean),
                    "Invalid A2UI: createSurface sendDataModel must be a boolean.",
                )?;
                require(
                    body.get("metadata").is_none_or(Value::is_object),
                    "Invalid A2UI: createSurface metadata must be an object.",
                )?;
            }
            "updateComponents" => {
                check_fields(kind, idx, body, &["surfaceId", "components"])?;
                check_components(idx, &body["components"])?;
            }
            "updateDataModel" => {
                check_fields(kind, idx, body, &["surfaceId", "path", "value"])?;
                require(
                    body.get("path")
                        .is_none_or(|path| path.as_str().is_some_and(self::path)),
                    "Invalid A2UI: updateDataModel path must start with '/'.",
                )?;
                require(
                    body.get("value").is_some(),
                    "Invalid A2UI: updateDataModel requires \"value\".",
                )?;
            }
            "deleteSurface" => {
                check_fields(kind, idx, body, &["surfaceId"])?;
            }
            _ => {
                return Err(io::Error::other(format!(
                    "Invalid A2UI: message {idx} has unknown operation \"{kind}\". Use createSurface, updateComponents, updateDataModel, or deleteSurface."
                )));
            }
        }
    }
    Ok(surface.as_str().unwrap())
}

/// Strict post-fold validation for agent writes so broken trees or unbound controls fail fast.
pub fn verify(previous: &[Value], batch: &[Value]) -> io::Result<()> {
    if batch
        .last()
        .is_some_and(|last| last.get("deleteSurface").is_some())
    {
        return Ok(());
    }
    let has_components = previous
        .iter()
        .chain(batch)
        .any(|m| operation(m).is_some_and(|(_, body)| body.get("components").is_some()));
    if !has_components {
        return Ok(());
    }
    let all: Vec<Value> = previous.iter().chain(batch).cloned().collect();
    let Some(surface) = surface::Surface::read(&all) else {
        return Err(io::Error::other(
            "Invalid A2UI: widget surface could not be read.",
        ));
    };
    surface.validate()
}

pub(crate) fn change<'a>(
    previous: &[Value],
    batch: &'a [Value],
    allow_new: bool,
) -> io::Result<&'a str> {
    let surface = messages(batch)?;
    let mut open = previous
        .last()
        .is_some_and(|last| last.get("deleteSurface").is_none());
    let mut created = !previous.is_empty();
    for message in batch {
        match operation(message).unwrap().0 {
            "createSurface" => {
                require(allow_new, "A2UI is off. You can update existing widgets.")?;
                require(
                    !created,
                    "This widget ID is already in use. Send an update or choose a new ID.",
                )?;
                created = true;
                open = true;
            }
            "deleteSurface" => {
                require(open, "This widget is unavailable.")?;
                open = false;
            }
            _ => require(open, "This widget is unavailable.")?,
        }
    }
    // A terminal delete keeps only its tombstone, even after the live widget filled its budget.
    if !open {
        return Ok(surface);
    }
    require(
        previous.len() + batch.len() <= MAX_MESSAGES
            && previous
                .iter()
                .chain(batch)
                .map(|v| v.to_string().len())
                .sum::<usize>()
                <= MAX_BYTES,
        "This widget has reached its update limit.",
    )?;
    Ok(surface)
}

/// A widget's `modelContent`, what its agent is told of it: its data model less the UI-only
/// `privateContent`, as compact JSON with its surface; None once deleted, empty or over 16 KiB.
pub fn model_content(messages: &[Value]) -> Option<(String, String)> {
    let surface = messages.first().and_then(operation)?.1["surfaceId"].as_str()?;
    let mut model = surface::Surface::read(messages)?.model;
    model.as_object_mut()?.remove("privateContent");
    let json = model.to_string();
    (json != "{}" && json.len() <= MODEL_BYTES).then(|| (surface.to_string(), json))
}

/// Why a widget with an answer takes no other.
pub const ANSWERED: &str = "This was already answered.";

/// The widget an answer in a message's `parts.a2ui` is for: an action's, or a skip's.
pub fn target(submitted: &Value) -> Option<&str> {
    submitted["action"]["surfaceId"]
        .as_str()
        .or(submitted["skip"]["surfaceId"].as_str())
}

/// What a skipped form's message carries, as an action's envelope does.
pub fn skip(surface: &str) -> Value {
    serde_json::json!({"version": "1.0", "skip": {"surfaceId": surface}})
}

/// A canonical action envelope with the event’s resolved context.
pub fn action(surface: &str, raw: &str) -> io::Result<Value> {
    let value = parse(raw, MAX_ACTION)?;
    check_action(surface, &value)?;
    Ok(value)
}

pub(crate) fn check_action(surface: &str, value: &Value) -> io::Result<()> {
    let action = &value["action"];
    require(
        value.to_string().len() <= MAX_ACTION
            && fields(value, &["version", "action"])
            && value["version"] == "1.0"
            && fields(
                action,
                &[
                    "surfaceId",
                    "sourceComponentId",
                    "name",
                    "timestamp",
                    "context",
                    "userMessage",
                ],
            )
            && id(&action["surfaceId"])
            && action["surfaceId"] == surface
            && id(&action["sourceComponentId"])
            && id(&action["name"])
            && action["timestamp"]
                .as_str()
                .is_some_and(|v| v.len() <= 40 && v.contains('T') && v.ends_with('Z'))
            && action["context"].is_object()
            && action
                .get("userMessage")
                .is_none_or(|s| s.as_str().is_some_and(|s| s.len() <= 512))
            && safe(value, 0),
        "Invalid A2UI action.",
    )
}
