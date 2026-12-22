use brigadier_core as core;
use serde_json::{Value, json};
use std::path::Path;

/// An archive entry's sender as `read` names it.
pub(crate) fn sender(e: &core::archive::Entry) -> String {
    match e.from {
        "worker" => format!("result from {}", e.who),
        "peer" => format!("message from {}", e.who),
        "tool" if e.who.is_empty() => "files changed".into(),
        "tool" => format!("tool {}", e.who),
        "summary" => format!("summary written by {}", e.who),
        "answer" => format!("answer given by {}, not the user", e.who),
        "decided" => "decided by Overnight, not the user".into(),
        "brigadier" if e.who.is_empty() => "Brigadier".into(),
        "brigadier" => format!("Brigadier on {}", e.who),
        f => f.into(),
    }
}

/// The session's archive, oldest first: a fork's inherited copy, then its own active branch [D103].
/// Without `steps`, only the messages: the user's, other senders', its agent's, and why a turn failed.
pub(crate) fn archive(data: &Path, id: &str, steps: bool) -> Vec<core::archive::Entry> {
    let dir = core::session_dir(data, id);
    let mut all = core::archive::read(&dir).unwrap_or_default();
    let mut failed = std::collections::HashSet::new();
    if !steps && all.iter().any(|e| e.from == "error") {
        let _ = core::archive::each(&dir, |i, at| {
            failed.extend((i["kind"] == "failed").then_some(at))
        });
    }
    let said = |e: &core::archive::Entry| matches!(e.from, "user" | "agent" | "worker" | "peer");
    all.retain(|e| steps || said(e) || (e.from == "error" && failed.contains(&e.at)));
    all
}

/// `row` is the session's own index row: its agent and project head what's read.
pub(crate) fn read(
    data: &Path,
    id: &str,
    row: &Value,
    at: Option<&str>,
    last: u64,
    user: bool,
) -> Value {
    // A step's reference from a hand-off opens its whole output, from the log [D485].
    let dir = core::session_dir(data, id);
    if let Some((at, (tool, out))) = at.and_then(|at| Some((at, core::archive::output(&dir, at)?)))
    {
        // The text is cut once, from its start, as any reply's; the JSON's copy here.
        let text = format!("[{id}#{at} output of {tool}]\n{}\n", out.trim_end());
        let out = crate::agent::cap(out.trim_end());
        let list = vec![
            json!({"ref": format!("{id}#{at}"), "from": format!("output of {tool}"), "text": out, "files": []}),
        ];
        return opened(data, id, row, text, list, 0);
    }
    let mut all = archive(data, id, at.is_some());
    // An answer's, in its place among the rest.
    if let Some(e) = at
        .filter(|at| all.iter().all(|e| e.at != *at))
        .and_then(|at| core::archive::answered(&dir, at))
    {
        // Log order: a fork's inherited lines, then its own frames.
        let key = |e: &core::archive::Entry| match e.at.strip_prefix('i') {
            Some(n) => (0, n.parse().unwrap_or(0u64)),
            None => (1, e.at.parse().unwrap_or(0)),
        };
        all.insert(all.partition_point(|x| key(x) < key(&e)), e);
    }
    if user {
        all.retain(|e| e.from == "user");
    }
    // Around a reference: `last` entries on each side of it.
    let (from, to) = match at {
        Some(at) => {
            let Some(i) = all.iter().position(|e| e.at == at) else {
                return crate::agent::refuse(&format!(
                    "{id} has no #{at}. `brigadier search` gives references."
                ));
            };
            let j = all.iter().rposition(|e| e.at == at).unwrap_or(i);
            (
                i.saturating_sub(last as usize),
                (j + 1 + last as usize).min(all.len()),
            )
        }
        None => (all.len().saturating_sub(last as usize), all.len()),
    };
    let shown = &all[from..to];
    let mut text: String = (shown.iter())
        .map(|e| crate::agent::read::shown(data, id, e))
        .collect();
    if from > 0 && at.is_none() {
        let flag = if user { " --user" } else { "" };
        let (want, most) = (last + from as u64, crate::agent::LAST_MOST);
        let n = want.min(most);
        let more = (n > last).then(|| format!("; brigadier read {id} --last {n}{flag}"));
        let older = (want > most).then_some("; `brigadier search` finds older ones");
        let (more, older) = (more.unwrap_or_default(), older.unwrap_or_default());
        text = format!("[{from} earlier{more}{older}]\n\n{text}");
    }
    let list: Vec<Value> = (shown.iter())
        .map(|e| json!({"ref": format!("{id}#{}", e.at), "from": sender(e), "ts": e.ts, "asked": e.asked, "text": e.text, "files": crate::agent::read::files(data, id, e)}))
        .collect();
    opened(data, id, row, text, list, from)
}

/// What `read` opened, under a line naming the session's agent and project.
pub(crate) fn opened(
    data: &Path,
    id: &str,
    row: &Value,
    text: String,
    list: Vec<Value>,
    from: usize,
) -> Value {
    let agent = row["backend"].as_str().unwrap_or("");
    let project = (row["project"].as_str())
        .and_then(|p| {
            core::projects::list(data)
                .ok()?
                .into_iter()
                .find(|x| x.id == p)
        })
        .map(|p| p.name);
    let place = project
        .as_ref()
        .map_or("no project".into(), |p| format!("project {p}"));
    let text = format!("[{id}: {agent}, {place}]\n\n{text}");
    json!({"ok": true, "agent": agent, "project": project, "messages": list, "earlier": from, "text": text})
}
