//! The thread's open: started or resumed with the session's setup, then its skills listed.

use super::{Shared, State, call, reply, say};
use crate::adapters::{codex::archive, codex::rules, files};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::thread;

/// Before instructions given again to a thread that started on others.
const CHANGED: &str = "Your instructions have changed. These replace the ones this chat started with and any given since:\n\n";

/// A failed open ends the helper with the first message's refusal: no turn runs on a setup that
/// didn't take [D222].
pub(super) fn open(state: &Shared, c: &Value) -> Result<(), String> {
    // Nor on one without the main login's rules: one of them may forbid what it would run.
    // Of a rule file it can't read, Codex only warns, before it answers anything after `initialize`,
    // and then follows none (codex-rs exec_policy.rs `load_exec_policy_with_warning`).
    let main = Path::new(c["main"].as_str().unwrap_or(""));
    let warned = std::mem::take(&mut state.lock().unwrap().warned);
    let unruled = warned.iter().find_map(|p| {
        let file = rules::shared(Path::new(p["path"].as_str()?), main)?;
        let why = p["details"].as_str().unwrap_or("");
        Some(format!(
            "Codex can't read {file}, so it would follow none of your command rules. Fix that file, then send again. {why}"
        ))
    });
    let unshared = c["rules"].as_str().map(|e| {
        format!("Codex couldn't bring your main login's command rules to this account: {e}")
    });
    if let Some(e) = unshared.or(unruled) {
        reply(c["id"].as_str().unwrap_or(""), Some(e.clone()));
        return Err(e);
    }
    let mut o = c["open"].clone();
    {
        let mut st = state.lock().unwrap();
        st.cwd = o["cwd"].as_str().unwrap_or("").into();
        st.grants = c["grants"].as_array().cloned().unwrap_or_default();
    }
    let resumed = o["threadId"].as_str().map(String::from);
    let memory = o["config"]["memories.generate_memories"] == true;
    let method = if let Some(id) = &resumed {
        archive::hold(id, memory);
        "thread/resume"
    } else {
        "thread/start"
    };
    if let Err(e) = hooks(state, &mut o) {
        eprintln!("Codex's own hooks stay as its settings have them: {e}");
    }
    let told = o["developerInstructions"].as_str().map(String::from);
    let mut opened = call(state, method, o.clone());
    if let (Err(e), Some(id)) = (&opened, &resumed)
        && archive::hidden(e)
        && back(state, id)
    {
        opened = call(state, method, o);
    }
    match opened {
        Ok(r) => {
            let thread = r["thread"]["id"].clone();
            state.lock().unwrap().thread = thread.as_str().unwrap_or("").into();
            if resumed.is_none() {
                archive::hold(thread.as_str().unwrap_or(""), memory);
            }
            // A resume keeps the thread's stored memory mode whatever its config says (codex-rs
            // `ThreadMetadataSync::for_resume`), so the switch is set on it too [D469].
            if method == "thread/resume" {
                let mode = if memory { "enabled" } else { "disabled" };
                let set = json!({"threadId": thread, "mode": mode});
                if let Err(e) = call(state, "thread/memoryMode/set", set) {
                    eprintln!("Codex kept this thread's memory mode: {e}");
                }
                // It keeps its first instructions too, in its history: changed ones are added there,
                // so its cached prefix holds.
                let path = r["thread"]["path"].as_str().unwrap_or("");
                if let Some(told) = told.filter(|t| !holds(Path::new(path), t)) {
                    let item = json!({"type": "message", "role": "developer", "content": [{"type": "input_text", "text": format!("{CHANGED}{told}")}]});
                    let add = json!({"threadId": thread, "items": [item]});
                    if let Err(e) = call(state, "thread/inject_items", add) {
                        eprintln!("Codex kept this thread's old instructions: {e}");
                    }
                }
            }
            // Its result names the model it runs (`ran.real`).
            say(
                json!({"method": "thread/started", "params": {"thread": {"id": thread, "model": r["model"]}}}),
            );
            skills(state);
            Ok(())
        }
        Err(e) => {
            reply(c["id"].as_str().unwrap_or(""), Some(e.clone()));
            Err(format!("Codex refused {method}: {e}"))
        }
    }
}

/// Whether the archived thread `id` is back: by this server, or for an added account, whose server
/// has a database of its own, by the main setup's.
fn back(state: &Shared, id: &str) -> bool {
    let var = |k| std::env::var_os(k).filter(|v| !v.is_empty());
    let home = var("CODEX_SQLITE_HOME").or_else(|| var("CODEX_HOME"));
    let own = !home.is_some_and(|h| files::added(Path::new(&h)))
        && call(state, "thread/unarchive", json!({"threadId": id})).is_ok();
    own || archive::restore(id)
        .inspect_err(|e| eprintln!("Codex didn't bring thread {id} back: {e}"))
        .is_ok()
}

/// A notice of the server's setup, no thread's: whether it's one.
pub(super) fn heard(state: &Shared, st: &mut State, method: &str, p: &Value) -> bool {
    match method {
        "skills/changed" => skills(state),
        "configWarning" => st.warned.push(p.clone()),
        _ => return false,
    }
    true
}

/// Whether the last instructions in the thread's record at `path` are `told`. Its own compaction
/// starts the record's history anew, with the instructions the thread had then. A record that can't
/// be read counts as holding them: else each resume would add them again.
fn holds(path: &Path, told: &str) -> bool {
    let Ok(file) = std::fs::File::open(path) else {
        return true;
    };
    let mut held = false;
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        if !line.contains("\"developer\"") && !line.contains("\"compacted\"") {
            continue;
        }
        let v: Value = serde_json::from_str(&line).unwrap_or_default();
        let p = &v["payload"];
        let compacted = v["type"] == "compacted";
        held &= !compacted;
        let items = match compacted {
            true => p["replacement_history"].as_array().map_or(&[][..], |a| a),
            false => std::slice::from_ref(p),
        };
        for item in items.iter().filter(|i| i["role"] == "developer") {
            for part in item["content"].as_array().into_iter().flatten() {
                let text = part["text"].as_str().unwrap_or("");
                match text.strip_prefix(CHANGED) {
                    Some(text) => held = text == told,
                    None => held |= text == told,
                }
            }
        }
    }
    held
}

/// The user's own hooks in the thread `o` opens: each off by its key with "Your hooks and plugins"
/// off. On, one the user trusts in the main setup is trusted by the path this home has it at:
/// Codex keys it by that path (codex-rs `hook_key`), and skips one it finds no trust for.
fn hooks(state: &Shared, o: &mut Value) -> Result<(), String> {
    let mut set: Vec<(String, Value)> = vec![];
    if crate::adapters::user_hooks() {
        let config = call(state, "config/read", json!({"includeLayers": true}))?;
        let user = (config["layers"].as_array().into_iter().flatten())
            .find(|l| l["name"]["type"] == "user");
        let home = (user.and_then(|l| Path::new(l["name"]["file"].as_str()?).parent()))
            .ok_or("Codex didn't name its user config folder.")?;
        let known = user.and_then(|l| l["config"]["hooks"]["state"].as_object());
        for file in ["hooks.json", "config.toml"] {
            let here = home.join(file);
            let Ok(real) = here.canonicalize() else {
                continue;
            };
            for (key, trust) in known.into_iter().flatten() {
                let Some((at, rest)) = key.split_once(&format!("{file}:")) else {
                    continue;
                };
                let same = Path::new(at).join(file).canonicalize();
                let ours = format!("{}:{rest}", here.display());
                if same.is_ok_and(|p| p == real) && known.is_some_and(|k| !k.contains_key(&ours)) {
                    set.push((ours, trust.clone()));
                }
            }
        }
    } else {
        let listed = call(state, "hooks/list", json!({"cwds": [o["cwd"]]}))?;
        let all = (listed["data"].as_array().into_iter().flatten())
            .flat_map(|d| d["hooks"].as_array().into_iter().flatten());
        for hook in all.filter(|h| h["source"] == "user") {
            if let Some(key) = hook["key"].as_str() {
                set.push((key.into(), json!({"enabled": false})));
            }
        }
    }
    for (key, value) in set {
        o["config"]["hooks"]["state"][key] = value;
    }
    Ok(())
}

/// Its skills for the session's folder, listed again whenever it says they changed [D2009].
pub(super) fn skills(state: &Shared) {
    let state = state.clone();
    thread::spawn(move || {
        let cwd = state.lock().unwrap().cwd.clone();
        match call(&state, "skills/list", json!({"cwds": [cwd]})) {
            Ok(r) => say(json!({"type": "brigadier.skills", "data": r})),
            Err(e) => eprintln!("Codex listed no skills: {e}"),
        }
    });
}
