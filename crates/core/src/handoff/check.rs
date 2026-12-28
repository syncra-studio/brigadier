//! The checked summaries old logs hold, from before 0.2.0, as a fork copies them.

use serde_json::Value;
use std::collections::HashMap;

/// A fork's copy, `refs` each item's reference in its source and its count under it there: each
/// summary note's references become the copy's own `i<line>`, a fork's of a fork's too, a cite's
/// the very item it cites in a frame of several; one past the fork point is none [rev 3 §3].
pub fn copied(items: &mut [Value], refs: Vec<(String, usize)>) {
    // Each item by its reference and its place under it in the source, as the summary's walk
    // counts them; and each reference's last line, where a range under it ends.
    let (mut line, mut last) = (HashMap::new(), HashMap::new());
    for (n, (r, nth)) in refs.iter().enumerate() {
        line.insert((r.as_str(), *nth), format!("i{n}"));
        last.insert(r.as_str(), format!("i{n}"));
    }
    let to = |v: &Value, nth: u64| {
        let r = v.as_str().and_then(|r| line.get(&(r, nth as usize)));
        r.cloned().into()
    };
    for item in items.iter_mut().filter(|i| i["event"] == "summary") {
        let end = item["to"].as_str().and_then(|r| last.get(r)).cloned();
        (item["from"], item["to"]) = (to(&item["from"], 0), end.into());
        for k in ["cites", "marks"] {
            (item[k].as_array_mut().into_iter().flatten())
                .filter(|c| !c["ref"].is_null())
                .for_each(|c| {
                    c["ref"] = to(&c["ref"], c["nth"].as_u64().unwrap_or(0));
                    c["nth"] = 0.into();
                });
        }
    }
}
