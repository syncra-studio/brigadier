//! Who waits for the agent's answer as its conversation is compacted.

use super::super::{Past, open};
use super::recovery::{body, cut, from_lead};
use crate::Spec;
use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::path::Path;

/// How many are shown, the rest by id.
const SHOWN: usize = 8;

/// Who still waits for the agent's answer, each with its line: its workers' requests, then other
/// sessions' `--wait` messages.
pub(super) fn list(spec: &Spec, p: &Past, lead: Option<&str>) -> Vec<(String, String)> {
    let results = open::results(&spec.dir);
    let mut all = vec![];
    for r in open::records(&spec.dir) {
        let wid = r["wid"].as_str().unwrap_or("");
        let asks: Vec<&Value> = (results.iter().map(|(_, x)| x))
            .filter(|x| x["wid"] == wid && x["how"] == "asks")
            .collect();
        let dir = spec.dir.with_file_name(wid);
        let Some(f) = (!asks.is_empty())
            .then(|| crate::fold(&dir, true).ok())
            .flatten()
        else {
            continue;
        };
        let f = f.fold;
        let open = f.turn.iter().flat_map(|t| &t.asks).chain(&f.kept);
        for (id, q) in open.filter(|(_, q)| q["to"] == "parent") {
            let Some(text) =
                (asks.iter().find(|x| x["turn"] == id.as_str())).and_then(|x| x["text"].as_str())
            else {
                continue;
            };
            // Its last part says how to answer, as `how` does.
            let text = text.rsplit_once("\n\n").map_or(text, |(t, _)| t);
            let send = format!("`brigadier send {wid}#{id}");
            let how = match (q["items"].is_array(), q["action"] == "plan") {
                (true, _) => format!("{send} \"<your answer>\"`"),
                (_, true) => format!("{send} --allow` or {send} \"<what to change>\"`"),
                _ => format!("{send} --allow` or {send} --deny \"<reason>\"`"),
            };
            let how = format!("It goes on once you answer: {how}");
            all.push((wid.to_string(), how, text.to_string()));
        }
    }
    let sent = replies(&spec.dir);
    for e in (p.entries.iter()).filter(|e| e.from == "peer" && !from_lead(e, lead)) {
        // The id its envelope gives; its sender's wait is there until it's answered or over.
        let head = e.text.split("]\n\n").next().unwrap_or("");
        let mid = head
            .split_once(" --reply ")
            .and_then(|(_, m)| m.split(' ').next());
        let Some(mid) = mid.filter(|m| crate::check_id(m).is_ok() && !sent.contains(*m)) else {
            continue;
        };
        let wait = spec.dir.with_file_name(&e.who).join("peers/waits");
        if wait.join(format!("{mid}.json")).exists() {
            let how = format!(
                "It waits for this reply alone: `brigadier send {} --reply {mid} \"<your answer>\"`",
                e.who
            );
            let text = format!("Session {} asks (#{}): {}", e.who, e.at, body(spec, e));
            all.push((e.who.clone(), how, text));
        }
    }
    let most = (1_600 / all.len().max(1)).clamp(80, 300);
    (all.into_iter())
        .map(|(who, how, text)| (who, format!("- {} {how}\n", cut(&text, most))))
        .collect()
}

/// The messages the agent answered already: one to a stopped session is held till that one's next
/// turn, and its wait stays open till then.
fn replies(dir: &Path) -> HashSet<String> {
    let outs = fs::read_dir(dir.join("peers/out")).into_iter().flatten();
    outs.flatten()
        .filter_map(|e| serde_json::from_slice::<Value>(&fs::read(e.path()).ok()?).ok())
        .filter_map(|o| o["re"].as_str().map(String::from))
        .collect()
}

/// Those waiting, as the note shows them; nothing when none does.
pub(super) fn section(waiting: &[(String, String)]) -> String {
    if waiting.is_empty() {
        return String::new();
    }
    let mut out = format!("\n## Waiting for your answer now ({})\n", waiting.len());
    out.extend(waiting.iter().take(SHOWN).map(|w| w.1.as_str()));
    if waiting.len() > SHOWN {
        let more: Vec<&str> = waiting[SHOWN..].iter().map(|w| w.0.as_str()).collect();
        out += &format!(
            "- and from {}: `brigadier read <id>` shows each\n",
            cut(&more.join(", "), 300)
        );
    }
    out
}
