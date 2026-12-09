//! A2UI v1.0 wire validation before widget data crosses into a session or its renderer.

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

fn components(value: &Value) -> bool {
    value.as_array().is_some_and(|items| {
        let mut ids = std::collections::HashSet::new();
        items.len() <= MAX_COMPONENTS
            && items.iter().all(|component| {
                let name = component["component"].as_str().unwrap_or("");
                id(&component["id"])
                    && ids.insert(component["id"].as_str().unwrap_or(""))
                    && CATALOG["components"].get(name).is_some()
                    && component
                        .get("@catalogId")
                        .is_none_or(|catalog| catalog == &CATALOG["catalogId"])
            })
    })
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
    for message in batch {
        let valid = operation(message).is_some_and(|(kind, body)| {
            if &body["surfaceId"] != surface || !safe(body, 0) {
                return false;
            }
            match kind {
                "createSurface" => {
                    fields(
                        body,
                        &[
                            "surfaceId",
                            "catalogId",
                            "components",
                            "dataModel",
                            "sendDataModel",
                            "metadata",
                        ],
                    ) && body["catalogId"] == CATALOG["catalogId"]
                        && body.get("components").is_none_or(components)
                        && body.get("dataModel").is_none_or(Value::is_object)
                        && body.get("sendDataModel").is_none_or(Value::is_boolean)
                        && body.get("metadata").is_none_or(Value::is_object)
                }
                "updateComponents" => {
                    fields(body, &["surfaceId", "components"]) && components(&body["components"])
                }
                "updateDataModel" => {
                    fields(body, &["surfaceId", "path", "value"])
                        && body
                            .get("path")
                            .is_none_or(|path| path.as_str().is_some_and(self::path))
                        && body.get("value").is_some()
                }
                "deleteSurface" => fields(body, &["surfaceId"]),
                _ => false,
            }
        });
        require(valid, "Invalid A2UI 1.0 operation or Brigadier component.")?;
    }
    Ok(surface.as_str().unwrap())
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
