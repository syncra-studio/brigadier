//! Arc's sidebar, one `StorableSidebar.json` for all its profiles: favourites, and each space's pinned
//! and open tabs in the user's own folders.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use super::add;
use crate::sqlite::io_error;
use crate::{Error, OpenTab, Profile, Readout};

pub(super) fn read(profile: &Profile) -> Result<Readout<OpenTab>, Error> {
    // <Arc>/User Data/<profile>
    let base = profile.dir.ancestors().nth(2).unwrap_or(&profile.dir);
    let path = base.join("StorableSidebar.json");
    let bytes = std::fs::read(&path).map_err(|err| io_error(&path, err))?;
    let json: Value = serde_json::from_slice(&bytes)
        .map_err(|err| Error::Format(format!("Arc's sidebar: {err}")))?;
    // Beside it can be one that only holds settings, and an empty one with spaces of its own.
    let sidebar = json["sidebar"]["containers"]
        .as_array()
        .and_then(|all| {
            all.iter()
                .filter(|it| it["spaces"].is_array())
                .max_by_key(|it| it["items"].as_array().map(Vec::len))
        })
        .ok_or_else(|| Error::Format("Arc's sidebar has no spaces".to_owned()))?;
    let list = |key: &str| sidebar[key].as_array().map_or(&[][..], Vec::as_slice);

    let dir_name = profile.dir.file_name().and_then(|name| name.to_str());
    let ours = |of: &Value| {
        let custom = of["custom"]["_0"]["directoryBasename"].as_str();
        custom.map_or(of["default"] == true && dir_name == Some("Default"), |it| {
            dir_name == Some(it)
        })
    };
    // Lists of a key then what belongs to it.
    let pairs = |all: &[Value]| -> Vec<(Value, Value)> {
        all.windows(2)
            .map(|two| (two[0].clone(), two[1].clone()))
            .collect()
    };

    let items: HashMap<&str, &Value> = list("items")
        .iter()
        .filter_map(|item| Some((item["id"].as_str()?, item)))
        .collect();
    let mut inside: HashMap<&str, Vec<&str>> = HashMap::new();
    for item in list("items") {
        if let (Some(id), Some(parent)) = (item["id"].as_str(), item["parentID"].as_str()) {
            inside.entry(parent).or_default().push(id);
        }
    }
    // The parent has the order.
    for (parent, children) in &mut inside {
        let order = items
            .get(parent)
            .and_then(|item| item["childrenIds"].as_array());
        children.sort_by_key(|id| {
            order
                .and_then(|order| order.iter().position(|it| it == id))
                .unwrap_or(usize::MAX)
        });
    }

    // Favourites first, then each space's pinned and open ones: container, space, whether pinned.
    let mut roots: Vec<(String, &str, bool)> = Vec::new();
    for (of, id) in pairs(list("topAppsContainerIDs")) {
        if let Some(id) = id.as_str().filter(|_| ours(&of)) {
            roots.push((id.to_owned(), "", true));
        }
    }
    for space in list("spaces")
        .iter()
        .filter(|space| ours(&space["profile"]))
    {
        let name = space["title"].as_str().unwrap_or_default();
        let ids = space["containerIDs"]
            .as_array()
            .map_or(&[][..], Vec::as_slice);
        for (kind, id) in pairs(ids) {
            if let (Some(kind @ ("pinned" | "unpinned")), Some(id)) = (kind.as_str(), id.as_str()) {
                roots.push((id.to_owned(), name, kind == "pinned"));
            }
        }
    }

    let mut out = Readout::default();
    let mut seen = HashSet::new();
    for (root, space, pinned) in &roots {
        // Each item still to look at, last first, with the folders it is in.
        let mut next: Vec<(&str, Vec<&str>)> = vec![(root, vec![space])];
        while let Some((id, path)) = next.pop() {
            if !seen.insert(id.to_owned()) {
                continue;
            }
            let item = items.get(id).copied().unwrap_or(&Value::Null);
            let title = item["title"].as_str().unwrap_or_default();
            let tab = &item["data"]["tab"];
            if tab.is_object() {
                let text = |key: &str| tab[key].as_str().unwrap_or_default();
                let named = if title.is_empty() {
                    text("savedTitle")
                } else {
                    title
                };
                // One in a folder keeps to it: the folder says what it is for.
                add(
                    &mut out,
                    named,
                    text("savedURL"),
                    &path,
                    *pinned && path.len() == 1,
                );
            }
            let mut within = path;
            if !tab.is_object() && !title.is_empty() {
                within.push(title);
            }
            let children = inside.get(id).into_iter().flatten().rev();
            next.extend(children.map(|child| (*child, within.clone())));
        }
    }
    Ok(out)
}
