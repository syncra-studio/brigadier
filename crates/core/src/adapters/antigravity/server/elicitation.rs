//! ACP form elicitation (`elicitation/create`, mode `form`): agy's `ask_question` as a native
//! question card, and the card's answers back as the form's content. agy sends each question as
//! field `qN` (keys in lexical order, so q10 before q2) with a write-in text field `qN_other`.

use super::{State, emit, write_rpc};
use brigadier_frames::system::s;
use serde_json::{Map, Value, json};

/// Shows a form as a question card, or declines one Brigadier can't ask.
pub(super) fn create(st: &mut State, rid: Value, p: &Value) {
    let Some((items, fields)) = (p["mode"] == "form")
        .then(|| parse(&p["requestedSchema"], s(p, &["message"])))
        .flatten()
    else {
        respond(st, rid, json!({"action": "decline"}));
        return;
    };
    super::updates::flush_buffers(st);
    st.pending_ask = None;
    // The same round as its `ask_question` card already up: this card replaces it.
    if let Some(card) = st.ask_card.take() {
        emit("brigadier.resolved", json!({"id": card}));
    }
    st.asked = false;
    let id = format!(
        "{}-{}",
        st.nonce,
        rid.as_str().map_or_else(|| rid.to_string(), String::from)
    );
    let cli = json!({"elicitation": true, "rid": rid, "fields": fields});
    emit(
        "brigadier.question",
        json!({"id": id, "items": items, "cli": cli}),
    );
    st.elicit = Some((rid, id));
}

/// A pending form dropped on Stop: agy hears it cancelled and its card closes.
pub(super) fn cancel(st: &mut State) {
    if let Some((rid, id)) = st.elicit.take() {
        respond(st, rid, json!({"action": "cancel"}));
        emit("brigadier.resolved", json!({"id": id}));
    }
}

fn respond(st: &mut State, rid: Value, result: Value) {
    let _ = write_rpc(st, json!({"jsonrpc": "2.0", "id": rid, "result": result}));
}

/// The card's items and, beside each, how its answer goes back: `{id, kind, values, labels,
/// other}`. None for a field Brigadier can't ask.
fn parse(schema: &Value, message: &str) -> Option<(Vec<Value>, Vec<Value>)> {
    let props = schema["properties"].as_object()?;
    let mut fields: Vec<(&String, &Value, &'static str, Options)> = vec![];
    for (id, f) in props {
        let (kind, options) = field(f)?;
        fields.push((id, f, kind, options));
    }
    let is_text = |id: &str| fields.iter().any(|(i, _, k, _)| *i == id && *k == "text");
    let companion = |id: &str| {
        [
            format!("{id}_other"),
            format!("{id}__other"),
            format!("{id}_custom"),
        ]
        .into_iter()
        .find(|c| is_text(c))
    };
    let folded: Vec<String> = (fields.iter())
        .filter(|(_, _, k, _)| matches!(*k, "choice" | "multi"))
        .filter_map(|(id, ..)| companion(id))
        .collect();
    let mut visible: Vec<_> = (fields.iter())
        .filter(|(id, ..)| !folded.contains(id))
        .collect();
    if visible.iter().all(|(id, ..)| qnum(id).is_some()) {
        visible.sort_by_key(|(id, ..)| qnum(id));
    }
    let (mut items, mut out) = (vec![], vec![]);
    for (id, f, kind, options) in visible {
        let mut recommended = Value::Null;
        let shown: Vec<Value> = (options.iter().enumerate())
            .map(|(i, (label, _))| {
                let bare = strip_recommended(label);
                if bare.is_some() {
                    recommended = i.into();
                }
                json!({"label": bare.unwrap_or(label), "description": ""})
            })
            .collect();
        let text = [s(f, &["description"]), s(f, &["title"]), message]
            .into_iter()
            .map(str::trim)
            .find(|t| !t.is_empty())
            .unwrap_or("Question");
        items.push(json!({"text": text, "options": shown, "recommended": recommended, "multiSelect": *kind == "multi"}));
        let values: Vec<Value> = options.iter().map(|(_, v)| v.clone().into()).collect();
        let other = matches!(*kind, "choice" | "multi")
            .then(|| companion(id))
            .flatten();
        out.push(json!({"id": id, "kind": kind, "values": values, "labels": shown.iter().map(|o| o["label"].clone()).collect::<Vec<_>>(), "other": other}));
    }
    (!items.is_empty()).then_some((items, out))
}

/// A field's options as (label, value).
type Options = Vec<(String, String)>;

/// A field's kind and its options.
fn field(f: &Value) -> Option<(&'static str, Options)> {
    let titled = |entries: &Value| -> Option<Options> {
        (entries.as_array()?.iter())
            .map(|e| {
                let value = e["const"].as_str()?;
                let label = e["title"].as_str().filter(|t| !t.trim().is_empty());
                Some((label.unwrap_or(value).trim().into(), value.into()))
            })
            .collect()
    };
    let plain = |entries: &Value| -> Option<Options> {
        (entries.as_array()?.iter())
            .map(|e| e.as_str().map(|v| (v.trim().into(), v.into())))
            .collect()
    };
    match s(f, &["type"]) {
        "string" if f["oneOf"].is_array() => Some(("choice", titled(&f["oneOf"])?)),
        "string" if f["enum"].is_array() => Some(("choice", plain(&f["enum"])?)),
        "string" => Some(("text", vec![])),
        "array" => {
            let items = &f["items"];
            let options = match items["enum"].is_array() {
                true => plain(&items["enum"])?,
                false => titled(&items["anyOf"])?,
            };
            (!options.is_empty()).then_some(("multi", options))
        }
        "boolean" => Some((
            "boolean",
            vec![("Yes".into(), "true".into()), ("No".into(), "false".into())],
        )),
        "number" => Some(("number", vec![])),
        "integer" => Some(("integer", vec![])),
        _ => None,
    }
}

fn qnum(id: &str) -> Option<u32> {
    id.strip_prefix('q')?.parse().ok()
}

/// A label without its "(Recommended)" mark, where it has one.
fn strip_recommended(label: &str) -> Option<&str> {
    const MARK: &str = "(recommended)";
    let lower = label.to_ascii_lowercase();
    if lower.starts_with(MARK) {
        return Some(label[MARK.len()..].trim());
    }
    lower
        .ends_with(MARK)
        .then(|| label[..label.len() - MARK.len()].trim())
}

/// The form's answer from the card's: each field typed as its schema says, write-ins to its
/// `_other` field, unanswered optional fields left out.
pub(in super::super) fn content(cli: &Value, msg: &Value) -> Value {
    let fields = cli["fields"].as_array().cloned().unwrap_or_default();
    let given: Vec<Option<String>> = match msg["reply"].as_str() {
        Some(reply) => vec![Some(reply.into())],
        None => (msg["answers"].as_array().into_iter().flatten())
            .map(|a| a.as_str().map(String::from))
            .collect(),
    };
    let mut out = Map::new();
    for (f, a) in fields
        .iter()
        .zip(given.into_iter().chain(std::iter::repeat(None)))
    {
        let Some(a) = a.filter(|a| !a.trim().is_empty()) else {
            continue;
        };
        let id = s(f, &["id"]).to_string();
        let value = |label: &str| -> Option<Value> {
            let labels = f["labels"].as_array()?;
            let at = labels
                .iter()
                .position(|l| l.as_str() == Some(label.trim()))?;
            f["values"].get(at).cloned()
        };
        let other = f["other"].as_str().map(String::from);
        match s(f, &["kind"]) {
            "choice" => match (value(&a), other) {
                (Some(v), _) => drop(out.insert(id, v)),
                (None, Some(o)) => drop(out.insert(o, a.into())),
                (None, None) => drop(out.insert(id, a.into())),
            },
            "multi" => {
                // The card joins labels with ", ", which a label may hold too: the longest label
                // that starts what's left is the next pick, else up to the next ", " is a write-in.
                let labels: Vec<&str> = (f["labels"].as_array().into_iter().flatten())
                    .filter_map(Value::as_str)
                    .filter(|l| !l.is_empty())
                    .collect();
                let (mut picked, mut extra, mut rest) = (vec![], vec![], a.trim());
                while !rest.is_empty() {
                    let label = (labels.iter().copied())
                        .filter(|l| {
                            rest.strip_prefix(l)
                                .is_some_and(|t| t.is_empty() || t.starts_with(", "))
                        })
                        .max_by_key(|l| l.len());
                    let (part, tail) = match label {
                        Some(l) => (l, &rest[l.len()..]),
                        None => rest.split_once(", ").unwrap_or((rest, "")),
                    };
                    match label.and_then(value) {
                        Some(v) => picked.push(v),
                        None => extra.push(part),
                    }
                    rest = tail.strip_prefix(", ").unwrap_or(tail);
                }
                // With no field of its own, a write-in is one more pick, never in place of them.
                match other.filter(|_| !extra.is_empty()) {
                    Some(o) => drop(out.insert(o, extra.join("\n").into())),
                    None => picked.extend(extra.into_iter().map(Value::from)),
                }
                if !picked.is_empty() {
                    out.insert(id, picked.into());
                }
            }
            "boolean" => {
                let yes = matches!(a.trim().to_ascii_lowercase().as_str(), "yes" | "true");
                out.insert(id, yes.into());
            }
            "number" | "integer" => {
                if let Ok(n) = a.trim().parse::<f64>() {
                    let n = match s(f, &["kind"]) == "integer" {
                        true => json!(n.round() as i64),
                        false => json!(n),
                    };
                    out.insert(id, n);
                }
            }
            _ => drop(out.insert(id, a.into())),
        }
    }
    json!({"action": "accept", "content": out})
}
