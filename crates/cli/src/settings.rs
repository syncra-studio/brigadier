//! `settings [KEY VALUE]`: the app's settings, each value and its default Rust's [D71, D2004]. They
//! live in `settings.json`; Keep awake stays in its own `awake` file, which the daemon reads each
//! pass [D88, D2016]. `settings files` reads the user's own rules files, each agent's. `settings agent NAME on|off` turns an agent on or off, kept as the list
//! of those off [D2079]; `settings agent-path NAME PATH` runs it from another CLI once that one
//! proves to be it, `settings model NAME ID on|off` hides a model from pickers [D2082], and
//! `settings star NAME ID on|off` stars one in the model picker, kept as `models_starred`.

use brigadier_core::{self as core, adapters};
use brigadier_frames::system;
use serde_json::{Map, Value, json};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Changes to settings.json one at a time, across threads and processes (per-agent checks run in
/// several at once); held until dropped.
pub(super) fn one(data: &Path) -> io::Result<fs::File> {
    core::projects::lock(data, "settings.lock")
}

const SWITCH: &[&str] = &["true", "false"];
const SWITCH_OFF: &[&str] = &["false", "true"];

/// Each setting: its key, its choices and its default, the first.
const KEYS: [(&str, &[&str]); 40] = [
    // The level a new session starts on where its project is trusted [D187].
    ("default_level", &["auto", "ask", "full"]),
    // When a finished session sends a notice [D200, D2022].
    ("notify_finished", &["background", "always", "never"]),
    ("notify_needs_you", SWITCH),
    // A sound with each notice [D2012, D2020].
    ("sound", SWITCH),
    ("sim_openh264", SWITCH),
    // Windows' H.264: a tenth of PNG's data and less processor in all, with an off switch (D91, D93).
    ("sim_h264", SWITCH),
    // ✕ on a device tab asks Keep running or Shut down, till Don't ask again keeps a pick (owner, 2026-12-06).
    ("sim_close", &["ask", "keep", "shutdown"]),
    // Which: one of macOS's own alert sounds, Funk first (the owner's pick), or the file the user chose, kept in
    // ~/Library/Sounds as "Brigadier notice.caf" (app/main/notices.ts); none of them ships.
    (
        "notice_sound",
        &[
            "Funk",
            "Basso",
            "Blow",
            "Bottle",
            "Frog",
            "Glass",
            "Hero",
            "Morse",
            "Ping",
            "Pop",
            "Purr",
            "Sosumi",
            "Submarine",
            "Tink",
            "file",
        ],
    ),
    // What the last notice did: none sent yet, shown, or refused by macOS [D2024].
    ("notices", &["unasked", "sent", "blocked"]),
    // No `depth`: only the lead starts workers, so a saved one is read past and ignored.
    // What every agent starts with, read at each launch, on unless turned off [D26]: the user's
    // rules files, the project's, the commit style, its CLI's own memory (workers never) [D33,
    // D2049], the user's hooks and plugins [D43].
    ("global_rules", SWITCH),
    ("project_rules", SWITCH),
    // Brigadier's text on how to write to the user; off, each agent writes its own way.
    ("reply_style", SWITCH),
    ("commit_rules", SWITCH),
    // Each CLI's own memory is off until the user turns it on; workers never use it.
    ("memory", SWITCH_OFF),
    ("user_hooks", SWITCH),
    // Agents may use the connectors of the user's agent accounts; off until the user turns it on.
    // Read by `adapters::account_connectors`, which carries over the switch before it.
    ("account_connectors", SWITCH_OFF),
    // Where a web link and a local dev URL open: Brigadier's browser or the default one [D507].
    ("web_links_in", &["brigadier", "system"]),
    ("local_links_in", &["brigadier", "system"]),
    // Where agents browse: Brigadier's browser, its rules held on every path, or the default one.
    ("agent_browser", &["brigadier", "system"]),
    // Minutes before idle agent-opened browser tabs auto-close ("0" = never); 15 unless set.
    ("agent_tab_cleanup_mins", &["15", "0", "5", "30", "60"]),
    // Agents may use the apps on this Mac; off until the user turns it on [D911, D912].
    ("computer_use", SWITCH_OFF),
    // An agent cursor shows where computer use acts; on unless turned off [D956].
    (crate::computer::CURSOR, SWITCH),
    // The thread's column: centred at the reading width, or the pane's full width; and its messages in
    // bubbles on both sides, or stacked in one column, the user's still in bubbles [D914, D915].
    ("thread_width", &["centered", "full"]),
    ("message_layout", &["bubbles", "stacked"]),
    (core::answer::SETTING, SWITCH),
    // The sidebar shows a Pull requests folder by itself while chats there have open ones.
    ("live_pr_folders", SWITCH),
    // Keeping awake holds with the lid closed too, off until turned on [D333].
    ("awake_lid", SWITCH_OFF),
    // Settings › Git, the old app's: how commit messages and PRs are written, Brigadier's and the
    // agents' own, and AI co-author lines left out, on unless turned off (core's writer reads them).
    ("commit_style", STYLES),
    ("pr_style", STYLES),
    ("omit_ai_coauthors", SWITCH),
    // Settings › Brigadier Vault: on, set up once, how long a reveal stays unlocked, what agents may
    // fill (30-day site grants, ask each time, nothing), the user's own autofill, and whether
    // Apple Passwords was connected (tasks pause until the user unlocks it) (owner, 2026-12-10).
    ("vault_enabled", SWITCH),
    ("vault_setup_done", SWITCH_OFF),
    ("vault_auto_lock", &["1w", "15m", "1h", "1d", "never"]),
    ("vault_agent_access", &["grants", "always-ask", "off"]),
    ("vault_autofill", SWITCH),
    ("vault_auto_submit", SWITCH_OFF),
    ("vault_allow_insecure", SWITCH_OFF),
    ("apple_passwords_mode", &["off", "pause-to-unlock"]),
    // Opt into pre-release beta builds alongside stable updates; off until turned on.
    ("beta_updates", SWITCH_OFF),
    // The one ask for a star on GitHub was shown: never again (`star`).
    ("star_asked", SWITCH_OFF),
];

const STYLES: &[&str] = &["repository", "conventional", "custom"];

/// The free texts, each with its default: the rules the user wrote for every agent (core's standing
/// reads them), and Settings › Git's Custom instructions and prefix of new branches, a project's own
/// winning (core's names read it).
const TEXTS: [(&str, &str); 4] = [
    ("rules_text", ""),
    ("commit_instructions", ""),
    ("pr_instructions", ""),
    ("branch_prefix", core::worktrees::names::PREFIX),
];

/// A setting's choices, as `settings KEY VALUE` takes them; none for a key it doesn't know.
pub fn choices(key: &str) -> Option<&'static [&'static str]> {
    KEYS.iter().find(|(k, _)| *k == key).map(|(_, c)| *c)
}

/// Every setting, read or Rust's default for one unset or unknown.
pub fn read(data: &Path) -> Value {
    filled(data, saved(data).unwrap_or_default())
}

/// `settings.json` as it's kept.
fn saved(data: &Path) -> io::Result<Value> {
    core::library::saved(&data.join("settings.json"))
}

fn filled(data: &Path, saved: Value) -> Value {
    let mut all: Map<String, Value> = KEYS
        .iter()
        .map(|(key, choices)| {
            let picked = choices
                .iter()
                .find(|c| saved[key].as_str() == Some(c))
                .unwrap_or(&choices[0]);
            let value = match choices.contains(&"true") {
                true => json!(*picked == "true"),
                false => json!(picked),
            };
            (key.to_string(), value)
        })
        .collect();
    for (key, default) in TEXTS {
        all.insert(key.into(), saved[key].as_str().unwrap_or(default).into());
    }
    all.insert("awake".into(), core::awake_mode(data).into());
    let connectors = adapters::account_connectors(data);
    all.insert("account_connectors".into(), connectors.into());
    for key in [
        "agents_off",
        "models_off",
        "models_hid",
        "models_starred",
        "older_seen",
    ] {
        let off = saved[key].as_array().cloned().unwrap_or_default();
        all.insert(key.into(), off.into());
    }
    let paths = saved["agent_paths"]
        .as_object()
        .cloned()
        .unwrap_or_default();
    all.insert("agent_paths".into(), paths.into());
    Value::Object(all)
}

/// `models_off` on an already-loaded `settings.json`.
pub fn models_off_in(saved: &Value, agent: &str) -> Vec<String> {
    let all = saved["models_off"].as_array().cloned().unwrap_or_default();
    let mine = all
        .iter()
        .filter_map(|m| m.as_str()?.strip_prefix(agent)?.strip_prefix('/'));
    mine.map(String::from).collect()
}

/// The ids of an agent's models hidden from new sessions' pickers, kept as `<agent>/<id>` [D2082].
pub fn models_off(data: &Path, agent: &str) -> Vec<String> {
    models_off_in(&read(data), agent)
}

/// Whether `path` is agent `a`'s CLI: a program whose `--version` answers and names it, in the
/// old app's words when it isn't [D2082].
fn check_path(a: &dyn adapters::Adapter, path: &Path) -> io::Result<()> {
    let shown = path.display();
    let refuse = |why: String| Err(io::Error::other(why));
    if !path.is_absolute() {
        return refuse("Choose the file by its full path.".into());
    }
    let Ok(meta) = fs::metadata(path) else {
        return refuse(format!("{shown} doesn't exist."));
    };
    if !meta.is_file() {
        return refuse(format!("{shown} is a folder, not a program."));
    }
    #[cfg(windows)]
    let runs = (path.extension()).is_some_and(|e| {
        let e = format!(".{}", e.to_string_lossy().to_ascii_lowercase());
        brigadier_frames::procs::pathext().contains(&e)
    });
    #[cfg(unix)]
    let runs = std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o111 != 0;
    if !runs {
        return refuse(format!("{shown} isn't a program that can run."));
    }
    let out = adapters::probe(path, &system::home_path(""), &[], &["--version"], 10)
        .map_err(|e| io::Error::other(format!("{shown} didn't run: {e}")))?;
    let first = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .unwrap_or("")
        .to_lowercase();
    // Its version line or its file name, less Windows' `.exe`, names it ("2.1.0 (Claude Code)",
    // "codex-cli 0.9", opencode).
    let bin = a.bin().0;
    let named = first.contains(bin) || path.file_stem().is_some_and(|n| n == bin);
    match out.status.success() && named && first.contains(|c: char| c.is_ascii_digit()) {
        true => Ok(()),
        false => refuse(format!("{shown} isn't {}.", a.label())),
    }
}

/// An agent's older models (`<id>`s its check marks legacy) start hidden, each once, as the old
/// app's did: the first check that lists one adds it to `models_off` and to `older_seen`, and the
/// user's choice stands from then on. One a job, the images choice or Write with holds stays on.
pub fn older_off(data: &Path, agent: &str, ids: &[&str]) -> io::Result<()> {
    let _one = one(data)?;
    // The agent's check only shows its models, so a failed read never stops it: nothing is saved.
    let Ok(saved) = saved(data) else {
        return Ok(());
    };
    let mut saved = filled(data, saved);
    saved.as_object_mut().map(|o| o.remove("awake"));
    let seen = saved["older_seen"].as_array().cloned().unwrap_or_default();
    let picked = crate::routing::picked(data, agent);
    let new: Vec<Value> = (ids.iter().filter(|id| !picked.iter().any(|p| p == *id)))
        .map(|id| json!(format!("{agent}/{id}")))
        .filter(|m| !seen.contains(m))
        .collect();
    if new.is_empty() {
        return Ok(());
    }
    for key in ["older_seen", "models_off"] {
        let list = saved[key].as_array_mut().unwrap();
        list.retain(|m| !new.contains(m));
        list.extend(new.iter().cloned());
    }
    save(data, saved)
}

/// Whether an agent is on: one turned off is left out of new sessions, onboarding and switching,
/// while its sessions keep working and Settings › Providers still shows it [D2079].
pub fn enabled(data: &Path, agent: &str) -> bool {
    !read(data)["agents_off"]
        .as_array()
        .is_some_and(|off| off.iter().any(|a| a == agent))
}

/// One setting's value as Rust reads it: the stored choice, else its default.
pub fn get(data: &Path, key: &str) -> String {
    match &read(data)[key] {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// `awake [off|work|always]`: the keep-awake mode alone, as the sidebar's bulb sets it [D88];
/// `awake lid`, `awake lid-setup` and `awake lid-seen AT`, with the lid closed too [D333].
pub fn awake(data: &Path, args: &[String]) -> io::Result<Value> {
    let mode = args.get(1);
    match mode.map(String::as_str) {
        Some("lid") => return core::lid::status(data),
        Some("lid-setup") => return core::lid::set_up(data),
        Some("lid-seen") => return core::lid::seen(data, args.get(2)),
        _ => {}
    }
    if let Some(mode) = mode {
        run(data, &["settings".into(), "awake".into(), mode.clone()])?;
    }
    Ok(json!({"ok": true, "awake": core::awake_mode(data)}))
}

/// The user's own rules files that are there, each once, with the agents that read it.
fn files(data: &Path) -> Value {
    let home = system::home_path("");
    let mut found: Vec<(PathBuf, Value)> = vec![];
    for a in crate::setup::available() {
        for path in a.user_rules().iter().filter(|_| enabled(data, a.name())) {
            let real = path.canonicalize().unwrap_or_else(|_| path.clone());
            if let Some((_, file)) = found.iter_mut().find(|(p, _)| *p == real) {
                let agents = file["agents"].as_array_mut().unwrap();
                if !agents.contains(&json!(a.name())) {
                    agents.push(json!(a.name()));
                }
                continue;
            }
            let text = fs::read_to_string(path).unwrap_or_default();
            if text.trim().is_empty() {
                continue;
            }
            let shown = (path.strip_prefix(&home)).map_or(path.clone(), |p| Path::new("~").join(p));
            let file = json!({"agents": [a.name()], "path": shown, "text": text.trim()});
            found.push((real, file));
        }
    }
    let files: Vec<Value> = found.into_iter().map(|(_, file)| file).collect();
    json!({"ok": true, "files": files})
}

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    if args.len() == 2 && args[1] == "files" {
        return Ok(files(data));
    }
    let _one = one(data)?;
    let mut saved = match args.get(1).map(String::as_str) {
        // Neither saves `settings.json`.
        None | Some("awake") => read(data),
        _ => filled(data, saved(data)?),
    };
    saved.as_object_mut().map(|o| o.remove("awake"));
    match args {
        [_] => {}
        [_, key, value] if key == "awake" => {
            if !core::AWAKE_MODES.contains(&value.as_str()) {
                return Err(io::Error::other(format!("awake can't be {value:?}")));
            }
            core::write_atomic(&data.join("awake"), value.as_bytes())?;
        }
        // Settings › General's one Chat layout row: both thread keys in one save, so they never land apart.
        [_, key, mode] if key == "chat-layout" => {
            let width = match mode.as_str() {
                "bubbles" => "centered",
                "stacked" => "full",
                _ => return Err(io::Error::other(format!("chat-layout can't be {mode:?}"))),
            };
            saved["thread_width"] = width.into();
            saved["message_layout"] = mode.as_str().into();
            save(data, saved)?;
        }
        [_, key, value] if TEXTS.iter().any(|(k, _)| k == key) => {
            if key == "branch_prefix" {
                core::worktrees::names::check_prefix(value)?;
            }
            saved[key.as_str()] = value.as_str().into();
            save(data, saved)?;
        }
        [_, key, value] => {
            let Some((_, choices)) = KEYS.iter().find(|(k, _)| k == key) else {
                return Err(io::Error::other(format!("no setting {key:?}")));
            };
            if !choices.contains(&value.as_str()) {
                return Err(io::Error::other(format!("{key} can't be {value:?}")));
            }
            saved[key.as_str()] = value.as_str().into();
            // Computer use's switch never lands between a launch's check of it and its open.
            let start = (key == crate::computer::SETTING).then(crate::computer::start_guard);
            save(data, saved)?;
            drop(start);
            if key == crate::computer::CURSOR {
                crate::computer::cursor_switched(data);
            }
            if key == crate::computer::SETTING && value == "false" {
                crate::computer::turned_off(data);
            }
        }
        [_, key, name, on] if key == "agent" && adapters::get(name).is_some() => {
            if on != "on" && on != "off" {
                return Err(io::Error::other(format!("{name} is on or off, not {on:?}")));
            }
            let list = saved["agents_off"].as_array_mut().unwrap();
            list.retain(|a| a != name.as_str());
            if on == "off" {
                list.push(name.as_str().into());
            }
            save(data, saved)?;
        }
        [_, key, name, path] if key == "agent-path" && adapters::get(name).is_some() => {
            check_path(adapters::get(name).unwrap(), Path::new(path))?;
            saved["agent_paths"][name.as_str()] = path.as_str().into();
            save(data, saved)?;
        }
        [_, key, name, id, on]
            if (key == "model" || key == "star") && adapters::get(name).is_some() =>
        {
            let model = format!("{name}/{id}");
            // A hidden model is listed while off, a starred one while on.
            let (key, listed) = match key.as_str() {
                "model" => ("models_off", "off"),
                _ => ("models_starred", "on"),
            };
            if on != "on" && on != "off" {
                return Err(io::Error::other(format!(
                    "{model} is on or off, not {on:?}"
                )));
            }
            let list = saved[key].as_array_mut().unwrap();
            list.retain(|m| *m != model);
            if on == listed {
                list.push(model.as_str().into());
            }
            // The ones the user turned off, so an older one stays out of the picker's fold.
            if key == "models_off" {
                let hid = saved["models_hid"].as_array_mut().unwrap();
                hid.retain(|m| *m != model);
                if on == "off" {
                    hid.push(model.into());
                }
            }
            save(data, saved)?;
        }
        _ => {
            return Err(io::Error::other(
                "usage: brigadier settings [KEY VALUE | files | agent NAME on|off | agent-path NAME PATH | model NAME ID on|off | star NAME ID on|off]",
            ));
        }
    }
    let mut all = read(data);
    all["ok"] = true.into();
    Ok(all)
}

/// Turns switch `key` on; whether this call did it, so of two at once only one did.
pub(crate) fn once(data: &Path, key: &str) -> io::Result<bool> {
    let _one = one(data)?;
    let mut saved = filled(data, saved(data)?);
    if saved[key] == true {
        return Ok(false);
    }
    saved.as_object_mut().map(|o| o.remove("awake"));
    saved[key] = true.into();
    save(data, saved)?;
    Ok(true)
}

fn save(data: &Path, mut saved: Value) -> io::Result<()> {
    // Switches are kept as the words they're set with, so one read rule covers every key.
    for (k, _) in KEYS.iter().filter(|(_, c)| c.contains(&"true")) {
        if let Some(on) = saved[*k].as_bool() {
            saved[*k] = on.to_string().into();
        }
    }
    fs::create_dir_all(data)?;
    core::write_atomic(&data.join("settings.json"), saved.to_string().as_bytes())
}
