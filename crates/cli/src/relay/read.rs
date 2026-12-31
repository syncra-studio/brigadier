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
#[allow(clippy::too_many_arguments)]
pub(crate) fn read(
    data: &Path,
    id: &str,
    row: &Value,
    at: Option<&str>,
    last: u64,
    user: bool,
    steps: bool,
    cap: usize,
) -> Value {
    // A step's reference from a hand-off opens its whole output, from the log [D485].
    let dir = core::session_dir(data, id);
    if let Some((at, (tool, out))) = at.and_then(|at| Some((at, core::archive::output(&dir, at)?)))
    {
        let trimmed = out.trim_end();
        let cap_lim = cap.saturating_sub(512).max(1_024);
        let shown_out = if trimmed.len() <= cap_lim {
            trimmed.to_string()
        } else {
            let cut = trimmed.floor_char_boundary(cap_lim);
            format!(
                "{}…\n[cut: `brigadier read {id}#{at} --raw` writes it whole]",
                &trimmed[..cut]
            )
        };
        let text = format!("[{id}#{at} output of {tool}]\n{shown_out}\n");
        let list = vec![
            json!({"ref": format!("{id}#{at}"), "from": format!("output of {tool}"), "text": shown_out, "files": []}),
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
    // Filter out silent `NO_REPLY` agent entries unless it is the exact reference asked for.
    all.retain(|e| {
        at == Some(e.at.as_str()) || !(e.from == "agent" && core::fold::no_words(&e.text))
    });
    if let Some(at) = at {
        let Some(i) = all.iter().position(|e| e.at == at) else {
            return crate::agent::refuse(&format!(
                "{id} has no #{at}. `brigadier search` gives references."
            ));
        };
        let j = all.iter().rposition(|e| e.at == at).unwrap_or(i);
        let from = i.saturating_sub(last as usize);
        let to = (j + 1 + last as usize).min(all.len());
        let asked_slice = &all[i..=j];
        let before_slice = &all[from..i];
        let after_slice = &all[j + 1..to];

        // Asked record FIRST and WHOLE (never buried behind neighbouring tool output, never cut
        // from the start by `agent::cap`).
        let mut asked_text: String = asked_slice
            .iter()
            .map(|e| crate::agent::read::shown_entry(data, id, e, true))
            .collect();
        let asked_cap = cap.saturating_sub(1_024).max(1_024);
        if asked_text.len() > asked_cap {
            let cut = asked_text.floor_char_boundary(asked_cap);
            asked_text = format!(
                "{}…\n[cut: `brigadier read {id}#{at} --raw` writes it whole]\n\n",
                &asked_text[..cut]
            );
        }

        let mut text = asked_text;
        let has_ctx = !before_slice.is_empty() || !after_slice.is_empty();
        if has_ctx {
            let any_step = !steps
                && before_slice
                    .iter()
                    .chain(after_slice)
                    .any(|e| matches!(e.from, "tool" | "output" | "error"));
            let hint = if any_step {
                "; --steps for full tool steps"
            } else {
                ""
            };
            let hdr = format!("--- Context around {id}#{at} (oldest first{hint}) ---\n");
            let marker = format!("[... {id}#{at} shown above ...]\n\n");
            let room = cap.saturating_sub(text.len() + hdr.len() + marker.len() + 384);
            if room >= 200 {
                // Keep context closest to `#at` first, stopping each side at the first neighbour
                // that does not fit (never skipping over a big neighbour to leave a silent hole).
                let mut before_kept: Vec<String> = Vec::new();
                let mut after_kept: Vec<String> = Vec::new();
                let (mut before_stop, mut after_stop) = (None::<&str>, None::<&str>);
                let mut used = 0usize;
                let max_pairs = before_slice.len().max(after_slice.len());
                for k in 0..max_pairs {
                    if before_stop.is_none()
                        && let Some(e) = before_slice
                            .len()
                            .checked_sub(1 + k)
                            .and_then(|x| before_slice.get(x))
                    {
                        let s = crate::agent::read::shown_entry(data, id, e, steps);
                        if used + s.len() <= room {
                            used += s.len();
                            before_kept.push(s);
                        } else {
                            before_stop = Some(e.at.as_str());
                        }
                    }
                    if after_stop.is_none()
                        && let Some(e) = after_slice.get(k)
                    {
                        let s = crate::agent::read::shown_entry(data, id, e, steps);
                        if used + s.len() <= room {
                            used += s.len();
                            after_kept.push(s);
                        } else {
                            after_stop = Some(e.at.as_str());
                        }
                    }
                }
                before_kept.reverse();
                if !before_kept.is_empty()
                    || !after_kept.is_empty()
                    || before_stop.is_some()
                    || after_stop.is_some()
                {
                    text += &hdr;
                    if let Some(m) = before_stop {
                        let first_b = before_slice.first().map_or(m, |e| e.at.as_str());
                        text += &format!(
                            "(earlier context stopped at {id}#{m}; read with `brigadier read {id}#{first_b} --to {m}`)\n"
                        );
                    }
                    for s in before_kept {
                        text += &s;
                    }
                    text += &marker;
                    for s in after_kept {
                        text += &s;
                    }
                    if let Some(m) = after_stop {
                        let last_a = after_slice.last().map_or(m, |e| e.at.as_str());
                        text += &format!(
                            "(later context stopped at {id}#{m}; read with `brigadier read {id}#{m} --to {last_a}`)\n"
                        );
                    }
                }
            }
        }
        let shown = &all[from..to];
        let list: Vec<Value> = (shown.iter())
            .map(|e| json!({"ref": format!("{id}#{}", e.at), "from": sender(e), "ts": e.ts, "asked": e.asked, "text": e.text, "files": crate::agent::read::files(data, id, e)}))
            .collect();
        return opened(data, id, row, text, list, from);
    }

    let from = all.len().saturating_sub(last as usize);
    let shown = &all[from..];
    let mut text: String = (shown.iter())
        .map(|e| crate::agent::read::shown_entry(data, id, e, steps))
        .collect();
    if from > 0 {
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

/// Packs several `brigadier read` targets opened in order under one shared `cap` page limit,
/// printing one error line for any bad reference and continuing with the rest (failing only if
/// none opened), and naming any overflow references with the command that opens them.
pub(crate) fn pack_many(
    specs: &[String],
    flag_tail: &str,
    cap: usize,
    mut open_one: impl FnMut(&str, Option<&str>) -> Result<Value, Value>,
) -> Result<Value, Value> {
    let budget = cap.saturating_sub(384).max(1_024);
    let (mut out, mut items, mut remaining) = (String::new(), Vec::new(), Vec::new());
    let (mut ok_count, mut first_err) = (0usize, None::<Value>);
    for (idx, raw) in specs.iter().enumerate() {
        let (tid, tat) = match raw.split_once('#') {
            Some((t, a)) => (t, Some(a)),
            None => (raw.as_str(), None),
        };
        let (chunk_owned, item_val) = match open_one(tid, tat) {
            Ok(one) if one["ok"] == true => {
                ok_count += 1;
                let c = one["text"].as_str().unwrap_or("").trim_end().to_string();
                (c, one)
            }
            Ok(bad) | Err(bad) => {
                let msg = bad["error"]
                    .as_str()
                    .unwrap_or("could not open reference");
                if first_err.is_none() {
                    first_err = Some(bad.clone());
                }
                (
                    format!("[{raw}: {msg}]"),
                    json!({"ref": raw, "ok": false, "error": msg}),
                )
            }
        };
        let chunk = chunk_owned.as_str();
        let sep = if out.is_empty() { 0 } else { 2 };
        if idx > 0 && out.len() + sep + chunk.len() > budget {
            remaining.extend(specs[idx..].iter().cloned());
            break;
        }
        if sep > 0 {
            out += "\n\n";
        }
        if chunk.len() > budget {
            let cut = chunk.floor_char_boundary(budget);
            out += &format!("{}…\n", &chunk[..cut]);
        } else {
            out += chunk;
            out.push('\n');
        }
        items.push(item_val);
    }
    if ok_count == 0 {
        return Err(first_err.unwrap_or_else(|| {
            crate::agent::refuse("None of the requested references could be opened.")
        }));
    }
    if !remaining.is_empty() {
        out += &format!(
            "\n[did not fit; run `brigadier read {}{flag_tail}`]\n",
            remaining.join(" ")
        );
    }
    Ok(json!({"ok": true, "items": items, "remaining": remaining, "text": out}))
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
