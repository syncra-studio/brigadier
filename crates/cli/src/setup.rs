//! Providers and onboarding [D43, D45]: each adapter's check, its install and sign-in in a real
//! terminal on a host (`setup-<agent>`, see `core::SETUP`), and the profile onboarding fills in.
//! Nothing here names a provider; each adapter says how it is found, installed and signed in.

use crate::{accounts, flag};
use brigadier_core::adapters::{self, Adapter, setup};
use brigadier_core::{self as core, SETUP, projects, repos};
use brigadier_frames::log;
use brigadier_frames::system;
use serde_json::{Value, json};
use std::io;
use std::path::{Path, PathBuf};
use std::thread;

mod branches;
mod catalogue;
pub(crate) use catalogue::{agents, agents_for, checked_lately};
mod forges;
mod kept;
mod profile;
mod set;
mod state;
mod terminal;
mod test_prompt;
use kept::{keep_check, last_check};
pub use state::{run_state, still_running};
pub use terminal::{close, in_terminal};
pub(crate) use terminal::{no_other_sign_in, release_ended, start};
use terminal::{send_code, setup_state};

fn agent(name: &str) -> io::Result<&'static dyn Adapter> {
    adapters::get(name)
        .filter(|a| a.install().is_some() || a.sign_in().is_some() || a.accounts().is_some())
        .ok_or_else(|| io::Error::other(format!("unknown agent {name}")))
}

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let home = system::home_path("");
    match args.first().map(String::as_str).unwrap_or("") {
        // `--cached` never probes: a saved check, or the adapter's static card [D30, D272].
        "agents" if args.get(1).is_some_and(|a| a == "test") => {
            test_prompt::test(data, agent(args.get(2).map_or("", String::as_str))?)
        }
        "agents" => {
            let cwd = flag(args, "--cwd").map_or(home, PathBuf::from);
            let names = match args.get(1).filter(|a| !a.starts_with("--")) {
                Some(name) => vec![agent(name)?],
                None => available(),
            };
            let cached = args.iter().any(|a| a == "--cached");
            let agents = agents(data, &cwd, names, cached)?;
            let writer = (!cached && flag(args, "--cwd").is_none())
                .then(|| profile::checked(data).ok())
                .flatten();
            Ok(json!({"ok": true, "agents": agents, "git_writer": writer}))
        }
        "setup" => {
            let a = agent(args.get(1).map_or("", String::as_str))?;
            // `--account <id>`: an added account's sign-in, the same run in its own home [D51].
            let account = flag(args, "--account")
                .map(|id| accounts::find(data, id))
                .transpose()?;
            if account.as_ref().is_some_and(|(b, _)| b.name() != a.name()) {
                return Err(io::Error::other("that account is another agent's"));
            }
            let account = account.map(|(_, id)| id);
            let id = match &account {
                Some(acc) => accounts::sign_in_id(a.name(), acc),
                None => format!("{SETUP}{}", a.name()),
            };
            let size = |name: &str| flag(args, name).and_then(|n| n.parse::<u16>().ok());
            match args.get(2).map(String::as_str) {
                Some("close") => {
                    close(data, &id)?;
                    let cancelled = args.iter().any(|a| a == "--cancel");
                    // Settled whichever screen closed it [D218, D221].
                    let note = match &account {
                        Some(acc) => crate::accounts::settle(data, a, acc, cancelled)?,
                        None => None,
                    };
                    // Gone: the screen keeps it gone over any reply asked before.
                    let removed = (account.as_ref())
                        .is_some_and(|acc| crate::accounts::find(data, acc).is_err());
                    Ok(json!({"ok": true, "note": note, "removed": removed}))
                }
                // `setup <agent> code <code>`: a code pasted from its sign-in's code page.
                Some("code") => send_code(data, a, &id, args.get(3).map_or("", String::as_str)),
                Some(action @ ("install" | "sign-in" | "update")) => {
                    if account
                        .as_deref()
                        .is_some_and(|id| core::account::external_home(data, id).is_some())
                    {
                        return Err(io::Error::other(
                            "Sign in to linked profiles from your terminal.",
                        ));
                    }
                    let size = (size("--cols"), size("--rows"));
                    // `sign-in --browser`: asked on this computer, so its browser can finish it.
                    let browser = action == "sign-in" && args.iter().any(|a| a == "--browser");
                    let action = if browser { "browser" } else { action };
                    start(data, a, &id, action, account.as_deref(), size)
                }
                _ => Err(io::Error::other(
                    "usage: brigadier setup <agent> install|sign-in|update|close|code <code> [--account <id>] [--browser]",
                )),
            }
        }
        "profile" => profile::profile(data, args),
        "forges" => {
            // An account signed in or added on the Git step: its repositories read now [D627].
            if args.len() == 1 {
                kept::warm(data);
            }
            forges::run(data, args)
        }
        "projects" => {
            // A folder picked with Add folder…: what adding it would add, after every guard;
            // nothing is written [D165].
            if let Some(path) = flag(args, "--check") {
                let repo = projects::check(data, path)?;
                let name = repo.file_name().map(|n| n.to_string_lossy().into_owned());
                return Ok(json!({"ok": true, "repo": repo, "name": name}));
            }
            // Each answers with the record, after the daemon has sent the change [D30, D40].
            let arg = |i: usize| args.get(i).map_or("", String::as_str);
            match arg(1) {
                "add" => {
                    let (id, name) = (flag(args, "--id"), flag(args, "--name"));
                    let project = projects::add(data, arg(2), id, name)?;
                    return Ok(json!({"ok": true, "project": project}));
                }
                "rename" => {
                    let name = Some(arg(3).to_string());
                    let change = projects::Change {
                        name,
                        ..Default::default()
                    };
                    let project = projects::set(data, arg(2), change)?;
                    return Ok(json!({"ok": true, "project": project}));
                }
                // Not through set: a pin leaves the CLIs' trust entries alone [D808]. --at: a drop's order, else the top.
                "pin" => {
                    let at = flag(args, "--at").and_then(|at| at.parse().ok());
                    let change = projects::Change {
                        pinned: Some(
                            (!args.iter().any(|a| a == "--off"))
                                .then(|| at.unwrap_or_else(log::now_ms)),
                        ),
                        ..Default::default()
                    };
                    let project = projects::set(data, arg(2), change)?;
                    return Ok(json!({"ok": true, "project": project}));
                }
                "sidebar" => return set::sidebar(data, arg(2), args),
                "order" => {
                    // The order dragged: those named first, in that order, the rest after.
                    let at = |id: &String| args.iter().skip(2).position(|a| a == id);
                    projects::change(data, |list| {
                        list.sort_by_key(|p| at(&p.id).unwrap_or(args.len()));
                        Ok(())
                    })?;
                    return Ok(json!({"ok": true}));
                }
                "set" => return set::set(data, arg(2), args),
                "accounts" => {
                    core::host::accounts::find(data, arg(2))?;
                    return Ok(json!({"ok": true}));
                }
                "branches" => {
                    let folder = projects::get(data, arg(2))?.folder;
                    let repo = core::worktrees::branches(data, Path::new(&folder))?;
                    return Ok(json!({"ok": true, "repo": repo}));
                }
                // The phone's project icon: the image the desktop shows, or null for its own tile [D27].
                "icon" => return Ok(icon_reply(projects::icon::shown(data, arg(2))?)),
                "drop-branches" => return branches::drop_branches(arg(2), args),
                "put-branches" => return branches::put_branches(arg(2), args),
                "reveal" => {
                    let folder = projects::get(data, arg(2))?.folder;
                    let status = crate::open(&folder)?;
                    if !status.success() {
                        return Err(io::Error::other(format!("Couldn't open {folder}")));
                    }
                    return Ok(json!({"ok": true}));
                }
                // A Terminal's Remove that ends with a trust entry still busy hands it here.
                "settle" => {
                    core::trust::settle_later(data);
                    return Ok(json!({"ok": true}));
                }
                "remove" => {
                    let done = crate::sessions::remove_project(data, args);
                    crate::tabs::terminal::sweep(data);
                    return done;
                }
                // Add project's: `find`, `inspect <path>`, `clone <url|owner/name> --to <dest> [--github [--account <login>]] --id <id>`, `init <dest> [--here] --id <id>`, `github`, `identity`.
                "identity" => {
                    let opt = |key| flag(args, key);
                    return repos::identity(data, opt("--to"), opt("--name"), opt("--email"));
                }
                "find" => return Ok(json!({"ok": true, "repos": kept::repos(data)?})),
                "inspect" => {
                    return Ok(json!({"ok": true, "check": repos::inspect(data, arg(2))?}));
                }
                "clone" => {
                    let (to, id) = (
                        flag(args, "--to").unwrap_or(""),
                        flag(args, "--id").unwrap_or(""),
                    );
                    let github = args.iter().any(|a| a == "--github");
                    let account = flag(args, "--account");
                    let project = repos::clone(data, arg(2), to, github, account, id)?;
                    return Ok(json!({"ok": true, "project": project}));
                }
                "init" => {
                    let here = args.iter().any(|a| a == "--here");
                    let project =
                        repos::init(data, arg(2), here, flag(args, "--id").unwrap_or(""))?;
                    return Ok(json!({"ok": true, "project": project}));
                }
                "github" => return Ok(json!({"ok": true, "github": kept::github(data)?})),
                // Onboarding opening: both slow reads done now, so its Projects step has them [D627].
                "warm" => {
                    kept::warm(data);
                    return Ok(json!({"ok": true}));
                }
                _ => {}
            }
            let mut reply = kept::local(data)?;
            reply["ok"] = true.into();
            Ok(reply)
        }
        _ => Err(io::Error::other(crate::USAGE)),
    }
}

/// An icon's image as the phone takes it, or null: it draws the initials then.
pub(crate) fn icon_reply(icon: Option<(String, Vec<u8>)>) -> Value {
    let icon = icon.map(|(kind, bytes)| {
        json!({"kind": kind, "data": base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes)})
    });
    json!({"ok": true, "icon": icon})
}

pub(crate) fn available() -> Vec<&'static dyn Adapter> {
    adapters::all()
        .into_iter()
        .filter(|a| agent(a.name()).is_ok())
        .collect()
}

/// `update`: the command its Update runs, as typed; `models_off`: its models hidden from pickers;
/// `brand`: its onboarding card's surface once installed, where it has a mark (owner's call, D620).
fn card(data: &Path, a: &dyn Adapter) -> Value {
    let update = a
        .update(None)
        .map(|w| format!("{} {}", a.bin().0, w.join(" ")));
    let intro = a.onboarding();
    let mut notes: serde_json::Map<String, Value> = (a.setting_notes().iter())
        .map(|(key, note)| (key.to_string(), (*note).into()))
        .collect();
    if !a.keeps_memory() {
        (notes.entry("memory")).or_insert_with(|| format!("{} has none.", a.label()).into());
    }
    json!({"name": a.name(), "label": a.label(), "short": a.short_label(), "plain_label": intro.plain_label, "about": intro.about, "requirement": intro.requirement, "works_free": intro.works_free, "code_minutes": intro.code_minutes, "connected_note": intro.connected_note, "install": a.install().is_some(),
        "sign_in": a.sign_in().map(|(label, _)| label), "sign_in_prompts": a.sign_in_prompts(), "code_only": intro.code_only, "setup": setup_state(data, a),
        "mark": a.mark(), "memory": a.keeps_memory(), "notes": notes, "brand": a.mark().map(|_| a.name()), "docs": intro.docs, "changelog": intro.changelog, "enabled": crate::settings::enabled(data, a.name()),
        "update": update.or(a.install().map(String::from)),
        "models_off": crate::settings::models_off(data, a.name())})
}

pub(crate) use core::checked::name as check_name;

fn saved(data: &Path, a: &dyn Adapter, cwd: &Path, account: Option<&str>) -> Value {
    // Its own check, else its worktree's project folder's, else home's [C27].
    let mut out = account
        .and_then(|id| accounts::for_account(data, a, id, cwd).err())
        .map_or_else(
            || accounts::start::kept(data, a, account, cwd).unwrap_or_else(|| json!({})),
            |err| json!({"signed_in": false, "error": err.to_string()}),
        );
    out.as_object_mut()
        .unwrap()
        .extend(card(data, a).as_object().unwrap().clone());
    out
}

/// Installed, signed in and usable models are separate [D45]. Only Rust probes and saves them.
fn check(data: &Path, a: &dyn Adapter, cwd: &Path, chosen: Option<&str>) -> io::Result<Value> {
    let mut out = card(data, a);
    let key = check_name(a.name(), chosen);
    let account = match chosen {
        Some(id) => match accounts::for_account(data, a, id, cwd) {
            Ok(spec) => Some((id.to_string(), spec)),
            Err(err) => {
                out["signed_in"] = false.into();
                out["error"] = err.to_string().into();
                return Ok(out);
            }
        },
        None => None,
    };
    // One that doesn't really run is not installed: Install, never Sign in [D32].
    let exe = a.exe().filter(|exe| setup::runs(exe, cwd));
    out["path"] = exe.as_ref().map(|p| p.display().to_string()).into();
    // A computer's login removed from Brigadier is never checked: with no added account to check,
    // the agent reads as signed out [#1056].
    let removed = chosen.is_none() && brigadier_core::account::login_off(data, a.name());
    let exe = exe.filter(|_| !removed || !accounts::check_as_cached(data, a, cwd).0.is_empty());
    if removed && exe.is_none() && out["path"].is_string() {
        (out["signed_in"], out["account"], out["models"]) = (false.into(), "".into(), json!([]));
    }
    if let Some(exe) = exe {
        // Its updater's newest version, looked up meanwhile: only a newer one offers Update. While a
        // setup run is open, checked every few seconds, the last one found stands.
        let kept =
            || last_check(data, &key, cwd).and_then(|v| v["latest"].as_str().map(String::from));
        let (checked, latest, account) = thread::scope(|s| {
            let latest = s.spawn(|| match out["setup"].is_null() {
                true => a.latest(),
                false => kept(),
            });
            let (mut account, mut spec) =
                account.unwrap_or_else(|| accounts::check_as_cached(data, a, cwd));
            let mut checked = a.check(&spec, &exe, cwd);
            let mut tried = vec![account.clone()];
            while let Ok(c) = &checked {
                let entry = accounts::check_json(a, &account, c);
                crate::usage::record_check(data, a.name(), &account, c, Some(&entry));
                if chosen.is_some()
                    || a.accounts().is_none()
                    || brigadier_core::account::check_usable(a, &account, c)
                {
                    break;
                }
                let (alt, alt_spec) = accounts::check_as_cached(data, a, cwd);
                if tried.contains(&alt) || (removed && alt.is_empty()) {
                    break;
                }
                tried.push(alt.clone());
                (account, spec) = (alt, alt_spec);
                checked = a.check(&spec, &exe, cwd);
            }
            (checked, latest.join().ok().flatten(), account)
        });
        if a.accounts().is_some() {
            out["account"] = account.as_str().into();
        }
        // A failed check offers the update too: being too old can be why it failed.
        let version = match &checked {
            Ok(c) => c.version.clone(),
            Err(_) => setup::version(&exe, cwd).unwrap_or_default(),
        };
        let newer = latest
            .as_deref()
            .is_some_and(|l| system::newer(l, &version));
        out["outdated"] = newer.into();
        out["latest"] = latest.into();
        out["version"] = version.into();
        match checked {
            Ok(c) => {
                let usable = brigadier_core::account::check_usable(a, &account, &c);
                let older: Vec<&str> = (c.models.iter().filter(|m| m.legacy))
                    .map(|m| m.id.as_str())
                    .collect();
                crate::settings::older_off(data, a.name(), &older)?;
                out["models_off"] = crate::settings::models_off(data, a.name()).into();
                out["signed_in"] = c.signed_in.into();
                if chosen.is_some() {
                    out["account_usable"] = usable.into();
                }
                out["how"] = c.how.into();
                // Only a plan its CLI names: one it doesn't is unknown, never taken for free.
                let free = (c.who.plan.as_deref()).is_some_and(|p| p.eq_ignore_ascii_case("free"));
                out["refused"] = a.onboarding().no_free_plan.filter(|_| free).into();
                out["plan"] = c.who.plan.into();
                out["logins"] = c.logins.into();
                out["models"] = (c.models.iter())
                    .map(|m| json!({"id": m.id, "name": m.name, "local": m.local, "efforts": m.efforts, "default_effort": m.default_effort, "retiring": m.retiring, "images": m.images, "draws": m.draws, "fast": m.fast, "legacy": m.legacy, "window": m.window, "auto": m.auto, "cost": m.cost, "default": m.default}))
                    .collect();
                // A list that couldn't be read is the last one read, never a guess.
                if usable && out["models"] == json!([]) {
                    let last = last_check(data, &key, cwd)
                        .map(|v| v["models"].clone())
                        .filter(Value::is_array);
                    out["models"] = last.unwrap_or_else(|| json!([]));
                    out["models_kept"] = true.into();
                }
            }
            Err(e) => out["error"] = e.trim().into(),
        }
    }
    // When, so a chat's first send can take a check its start made moments ago.
    out["at"] = (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH))
        .map_or(0, |d| d.as_millis() as u64)
        .into();
    keep_check(data, &key, cwd, &out)?;
    Ok(out)
}
