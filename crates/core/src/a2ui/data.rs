//! Ergonomic table and chart builders compiled into canonical A2UI v1.0 wire messages.

use super::compile::{catalog_id, err, parse_obj, surface_id};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::io;

/// The fields of `from` a widget takes as they are.
fn picked(from: &Value, keys: &[&str]) -> Map<String, Value> {
    keys.iter()
        .filter(|key| !from[**key].is_null())
        .map(|key| (key.to_string(), from[*key].clone()))
        .collect()
}

/// Compile `brigadier a2ui table <JSON>` into a canonical A2UI v1.0 `createSurface`.
pub fn table(raw: &str) -> io::Result<(Vec<Value>, Option<String>)> {
    let spec = parse_obj(raw, "table")?;
    let sid = surface_id(&spec, "table")?;
    let raw_rows = spec["rows"]
        .as_array()
        .ok_or_else(|| err("`table` needs a \"rows\" array."))?;
    // Every column sorts unless the spec names which.
    let all_sortable = spec["sortable"]
        .as_bool()
        .unwrap_or(spec["sortable"].is_null());
    let sortable_set: HashSet<String> = spec["sortable"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect();

    let mut columns: Vec<(String, String, bool)> = Vec::new();
    let mut looks = HashMap::new();
    if let Some(cols) = spec["columns"].as_array() {
        for (i, col) in cols.iter().enumerate() {
            match col {
                Value::String(label) => {
                    let key = format!("c{i}");
                    let sort = all_sortable || sortable_set.contains(label);
                    columns.push((key, label.clone(), sort));
                }
                Value::Object(obj) => {
                    let label = obj
                        .get("label")
                        .or_else(|| obj.get("key"))
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| err(format!("Column #{i} needs \"key\" or \"label\".")))?;
                    let key = obj
                        .get("key")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(label);
                    let sort = obj.get("sortable").and_then(Value::as_bool).unwrap_or(
                        all_sortable || sortable_set.contains(key) || sortable_set.contains(label),
                    );
                    looks.insert(key.to_string(), picked(col, &["width", "wide"]));
                    columns.push((key.into(), label.into(), sort));
                }
                _ => return Err(err(format!("Column #{i} must be a string or object."))),
            }
        }
    } else if let Some(first) = raw_rows.first().and_then(Value::as_object) {
        for key in first.keys() {
            let sort = all_sortable || sortable_set.contains(key);
            columns.push((key.clone(), key.clone(), sort));
        }
    }
    if columns.is_empty() {
        return Err(err("`table` needs at least one column."));
    }

    let mut rows = Vec::with_capacity(raw_rows.len());
    for (r_idx, row) in raw_rows.iter().enumerate() {
        let mut out = Map::new();
        match row {
            Value::Array(cells) => {
                for ((key, _, _), val) in columns.iter().zip(cells.iter()) {
                    out.insert(key.clone(), val.clone());
                }
            }
            Value::Object(obj) => {
                for (key, label, _) in &columns {
                    if let Some(v) = obj.get(key).or_else(|| obj.get(label)) {
                        out.insert(key.clone(), v.clone());
                    }
                }
            }
            _ => {
                return Err(err(format!(
                    "Row #{r_idx} must be an object or array of cell values."
                )));
            }
        }
        rows.push(Value::Object(out));
    }

    let col_json: Vec<Value> = columns
        .iter()
        .map(|(k, l, s)| {
            let mut col = looks.remove(k).unwrap_or_default();
            col.insert("key".into(), k.clone().into());
            col.insert("label".into(), l.clone().into());
            col.insert("sortable".into(), (*s).into());
            Value::Object(col)
        })
        .collect();
    let searchable = spec["searchable"].as_bool().unwrap_or(rows.len() >= 8);
    let title = spec["title"].as_str().unwrap_or("");
    let description = spec["description"].as_str().unwrap_or("");

    let mut table_node = json!({
        "id": if description.is_empty() { "root" } else { "table" },
        "component": "Table",
        "searchable": searchable,
        "columns": col_json,
        "rows": rows
    });
    if !title.is_empty() {
        table_node["title"] = title.into();
    }
    for (key, value) in picked(&spec, &["subtitle", "label", "expected"]) {
        table_node[key] = value;
    }
    // Sorted by a column's key or its label, as `sortable` names them.
    let sort = &spec["sort"];
    if let Some(by) = sort.as_str().or_else(|| sort["key"].as_str())
        && let Some((key, _, _)) = columns.iter().find(|(k, l, _)| k == by || l == by)
    {
        let direction = sort["direction"].as_str().unwrap_or("ascending");
        table_node["sort"] = json!({"key": key, "direction": direction});
    }
    let components = if description.is_empty() {
        vec![table_node]
    } else {
        vec![
            json!({"id": "root", "component": "Column", "children": ["desc", "table"]}),
            json!({"id": "desc", "component": "Text", "variant": "caption", "text": description}),
            table_node,
        ]
    };

    let fallback = spec["fallback"].as_str().map(String::from).or_else(|| {
        let head = if title.is_empty() { "Table" } else { title };
        Some(format!("{head} ({} rows)", raw_rows.len()))
    });
    let msg = json!({
        "version": "1.0",
        "createSurface": {
            "surfaceId": sid,
            "catalogId": catalog_id(),
            "components": components
        }
    });
    Ok((vec![msg], fallback))
}

/// Compile `brigadier a2ui chart <JSON>` into a canonical A2UI v1.0 `createSurface`.
pub fn chart(raw: &str) -> io::Result<(Vec<Value>, Option<String>)> {
    let spec = parse_obj(raw, "chart")?;
    let sid = surface_id(&spec, "chart")?;
    let kind_raw = spec["kind"]
        .as_str()
        .or_else(|| spec["type"].as_str())
        .unwrap_or_else(|| {
            if spec["values"].is_array() && !spec["data"].is_array() {
                "sparkline"
            } else {
                "bar"
            }
        });
    let component = match kind_raw.to_ascii_lowercase().as_str() {
        "bar" | "barchart" => "BarChart",
        "line" | "linechart" => "LineChart",
        "sparkline" | "spark" => "Sparkline",
        other => {
            return Err(err(format!(
                "Unknown chart kind \"{other}\". Use bar, line, or sparkline."
            )));
        }
    };
    let title = spec["title"].as_str().unwrap_or("");
    let stats = spec["stats"].as_array().filter(|a| !a.is_empty());

    let chart_id = if stats.is_some() { "chart" } else { "root" };
    let mut chart_node = Map::new();
    chart_node.insert("id".into(), chart_id.into());
    chart_node.insert("component".into(), component.into());

    if component == "Sparkline" {
        let values = spec["values"]
            .as_array()
            .filter(|a| !a.is_empty())
            .ok_or_else(|| err("Sparkline needs a non-empty \"values\" number array."))?;
        let label = spec["label"].as_str().unwrap_or(title);
        if !label.is_empty() {
            chart_node.insert("label".into(), label.into());
        }
        if !spec["value"].is_null() {
            chart_node.insert("value".into(), spec["value"].clone());
        }
        chart_node.insert("values".into(), Value::Array(values.clone()));
    } else {
        // Over its figures, the card says what both are.
        if stats.is_none() {
            chart_node.extend(picked(&spec, &["title", "subtitle"]));
        }
        chart_node.extend(picked(&spec, &["unit"]));
        let mut points = Vec::new();
        if let Some(data) = spec["data"].as_array() {
            for pt in data {
                if let Some(obj) = pt.as_object() {
                    let x = obj.get("x").or_else(|| obj.get("label")).cloned();
                    let y = obj.get("y").or_else(|| obj.get("value")).cloned();
                    if let (Some(x), Some(y)) = (x, y) {
                        let mut p = json!({"x": x, "y": y});
                        if let Some(s) = obj.get("series").and_then(Value::as_str) {
                            p["series"] = s.into();
                        }
                        if obj.get("highlight") == Some(&Value::Bool(true)) {
                            p["highlight"] = true.into();
                        }
                        points.push(p);
                    }
                }
            }
        } else if let Some(series_list) = spec["series"].as_array() {
            for s in series_list {
                let name = s["name"].as_str().unwrap_or("");
                for pt in s["data"].as_array().into_iter().flatten() {
                    let x = pt.get("x").or_else(|| pt.get("label")).cloned();
                    let y = pt.get("y").or_else(|| pt.get("value")).cloned();
                    if let (Some(x), Some(y)) = (x, y) {
                        let mut p = json!({"x": x, "y": y});
                        if !name.is_empty() {
                            p["series"] = name.into();
                        }
                        points.push(p);
                    }
                }
            }
        }
        if points.is_empty() {
            return Err(err(
                "`chart` needs a non-empty \"data\" array of {x, y, series?} points.",
            ));
        }
        chart_node.insert("data".into(), Value::Array(points));
    }

    let mut components = Vec::new();
    if let Some(stats) = stats {
        let mut stat_ids = Vec::new();
        for (i, st) in stats.iter().enumerate() {
            let sid_i = format!("s_{i}");
            let mut node = json!({
                "id": sid_i,
                "component": "Stat",
                "label": st["label"].as_str().unwrap_or(""),
                "value": st["value"]
            });
            for (key, value) in picked(st, &["delta", "trend", "tone"]) {
                node[key] = value;
            }
            stat_ids.push(Value::String(sid_i));
            components.push(node);
        }
        let mut root = json!({"id": "root", "component": "Card", "children": ["stats", "chart"]});
        for (key, value) in picked(&spec, &["title", "subtitle"]) {
            root[key] = value;
        }
        components.insert(0, root);
        components.insert(
            1,
            json!({"id": "stats", "component": "Grid", "children": stat_ids}),
        );
    }
    components.push(Value::Object(chart_node));

    let fallback = spec["fallback"].as_str().map(String::from).or_else(|| {
        let head = if title.is_empty() { component } else { title };
        Some(head.to_string())
    });
    let msg = json!({
        "version": "1.0",
        "createSurface": {
            "surfaceId": sid,
            "catalogId": catalog_id(),
            "components": components
        }
    });
    Ok((vec![msg], fallback))
}

pub(super) fn flatten_node(
    node: &Value,
    forced_id: Option<&str>,
    out: &mut Vec<Value>,
    counter: &mut usize,
    used: &mut HashSet<String>,
) -> io::Result<String> {
    let mut obj = node
        .as_object()
        .cloned()
        .ok_or_else(|| err("Each component node must be a JSON object."))?;
    let id = match forced_id {
        Some(fixed) => fixed.to_string(),
        None => match obj
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            Some(existing) => existing.to_string(),
            None => loop {
                *counter += 1;
                let candidate = format!("c{}", *counter);
                if !used.contains(&candidate) {
                    break candidate;
                }
            },
        },
    };
    used.insert(id.clone());
    obj.insert("id".into(), id.clone().into());

    // Normalize shorthand action objects `{name, context}` -> `{event: {name, context}}`.
    for key in ["onClick", "action", "onSubmit", "onAction"] {
        if let Some(act) = obj.get(key).and_then(Value::as_object)
            && act.get("event").is_none()
            && act.get("name").is_some()
        {
            let mut ev = Map::new();
            ev.insert("name".into(), act["name"].clone());
            ev.insert(
                "context".into(),
                act.get("context").cloned().unwrap_or_else(|| json!({})),
            );
            obj.insert(key.into(), json!({"event": Value::Object(ev)}));
        }
    }

    if let Some(children) = obj.get("children").and_then(Value::as_array).cloned() {
        let mut child_ids = Vec::with_capacity(children.len());
        for child in children {
            match child {
                Value::String(s) => child_ids.push(Value::String(s)),
                Value::Object(_) => {
                    let cid = flatten_node(&child, None, out, counter, used)?;
                    child_ids.push(Value::String(cid));
                }
                _ => {
                    return Err(err(
                        "Component \"children\" must be IDs or component objects.",
                    ));
                }
            }
        }
        obj.insert("children".into(), Value::Array(child_ids));
    }

    for list_key in ["tabs", "items"] {
        if let Some(entries) = obj.get(list_key).and_then(Value::as_array).cloned() {
            let mut updated = Vec::with_capacity(entries.len());
            for mut entry in entries {
                if let Some(eobj) = entry.as_object_mut()
                    && let Some(child) = eobj.get("child").filter(|c| c.is_object()).cloned()
                {
                    let cid = flatten_node(&child, None, out, counter, used)?;
                    eobj.insert("child".into(), cid.into());
                }
                updated.push(entry);
            }
            obj.insert(list_key.into(), Value::Array(updated));
        }
    }

    out.push(Value::Object(obj));
    Ok(id)
}

pub(super) fn flatten_root(root: &Value) -> io::Result<Vec<Value>> {
    let mut out = Vec::new();
    let mut counter = 0;
    let mut used = HashSet::new();
    flatten_node(root, Some("root"), &mut out, &mut counter, &mut used)?;
    if let Some(pos) = out.iter().position(|n| n["id"] == "root") {
        let root_node = out.remove(pos);
        out.insert(0, root_node);
    }
    Ok(out)
}
