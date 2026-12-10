//! Settings and accounts from the phone, power (d) (remote design §4.1 "Settings and accounts",
//! §4.7; D57) [beat-competitors D51]: the forms the desktop's Settings sends, each field fixed here.
//! Every paired phone has it [D55]. Reads go unsigned; each write is the power's use, signed afresh
//! over the exact command. Nothing of Settings › Connections is a form here: that stays the Mac's.

use super::allow::{Ctx, Fail, Flags, REFUSED, json_of, plain, words};
use super::fresh::{self, Need};
use super::link::Stream;
use brigadier_core::adapters;
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;

/// The keys of `settings KEY VALUE` a phone may set: not what the last notice did (the Mac's own
/// record), nor computer use (`computer on|off`). The thread's layout uses its paired save below.
const KEYS: [&str; 21] = [
    "default_level", "notify_finished", "notify_needs_you", "sound", "notice_sound",
    "commit_style", "pr_style", "omit_ai_coauthors", "global_rules", "project_rules",
    "commit_rules", "memory", "user_hooks", "awake_lid", "web_links_in", "local_links_in",
    "agent_tab_cleanup_mins", "computer_cursor", "vault_enabled", "vault_agent_access",
    brigadier_core::a2ui::KEY,
];

/// Whether the table's command is one of this file's.
pub(super) fn ours(args: &[String]) -> bool {
    let at = |i: usize| args.get(i).map(String::as_str);
    let family = matches!(
        at(0),
        Some("settings" | "awake" | "accounts" | "switching" | "switch" | "setup" | "agents")
            | Some("plugins" | "routing" | "profile" | "storage" | "computer")
    );
    // A project's own settings; its branches and adding one are `rows`'.
    let project = at(0) == Some("projects")
        && matches!(
            at(1),
            Some(
                "set" | "pin" | "accounts" | "remove" | "clone" | "drop-branches" | "put-branches"
            )
        );
    // Every agent's models, hidden ones too, for Routing's and Git's pickers.
    family || project || args == ["models", "--all"] || args == ["browser", "-", "profiles", "list"]
}

/// A checked request of this file's, whose answer `passed` sees first: the bridge's mark for it,
/// `signin` for the two that start a sign-in (its code may then be shown), else `settings`.
pub(super) fn marks(req: &Value) -> Option<&'static str> {
    let args: Vec<String> = serde_json::from_value(req["args"].clone()).unwrap_or_default();
    let at = |i: usize| args.get(i).map(String::as_str);
    let signs = matches!((at(0), at(1)), (Some("accounts"), Some("add")))
        || at(0) == Some("setup") && at(2) == Some("sign-in");
    ours(&args).then_some(if signs { "signin" } else { "settings" })
}

/// A mark's kind, as `marks` made it: whether it started a sign-in.
pub(super) fn kind(mark: &str) -> Option<bool> {
    match mark {
        "signin" => Some(true),
        "settings" => Some(false),
        _ => None,
    }
}

/// An answer to one of this file's commands, as it reaches the phone: a sign-in's code and page (with which any browser could finish it) only for
/// the very run this stream started, signed: the answer to its `signs` start names it, as made then.
pub(super) fn passed(data: &Path, stream: &mut Stream, frame: &mut Value, signs: bool) {
    // A sign-in's start answers with its run (one already running, whatever it does, included).
    if let Some(run) = frame["id"]
        .as_str()
        .filter(|id| signs && id.starts_with("setup-"))
        && let Ok(spec) = brigadier_core::load(data, run)
        && spec.opts.get("setup").is_some_and(|a| a == "sign-in")
    {
        stream.codes.insert(run.into(), spec.created);
    }
    kept_back(frame, &stream.codes);
}

fn kept_back(v: &mut Value, codes: &HashMap<String, u64>) {
    match v {
        Value::Object(o) => {
            if o.contains_key("device_code") || o.contains_key("code_page") {
                let id = o.get("id").and_then(Value::as_str).unwrap_or("");
                // One made again under its id since is another's.
                if codes
                    .get(id)
                    .is_none_or(|made| o.get("created") != Some(&(*made).into()))
                {
                    o.insert("device_code".into(), Value::Null);
                    o.insert("code_page".into(), Value::Null);
                }
            }
            o.values_mut().for_each(|x| kept_back(x, codes));
        }
        Value::Array(a) => a.iter_mut().for_each(|x| kept_back(x, codes)),
        _ => {}
    }
}

fn agent(name: &str) -> Result<(), Fail> {
    adapters::get(name).map(drop).ok_or(REFUSED)
}

fn on_off(v: &str) -> Result<(), Fail> {
    matches!(v, "on" | "off").then_some(()).ok_or(REFUSED)
}

/// A model's id as its agent names it ("gpt-5.1-codex", "anthropic/claude-sonnet-4"): one word.
fn model(id: &str) -> Result<(), Fail> {
    let ok = |c: char| c.is_ascii_alphanumeric() || "._/:@-".contains(c);
    (!id.is_empty() && id.len() <= 200 && !id.starts_with('-') && id.chars().all(ok))
        .then_some(())
        .ok_or(REFUSED)
}

/// An account of an agent: an added one's plain id, or "" for the computer's own login.
pub(super) fn account(id: &str) -> Result<(), Fail> {
    if id.is_empty() { Ok(()) } else { plain(id) }
}

/// The size a sign-in's terminal starts at (`--cols C --rows R`), both given, each 1-1000.
fn size(f: &Flags) -> Result<(), Fail> {
    for key in ["--cols", "--rows"] {
        let n: u64 = (f.get(key).ok_or(REFUSED)?.parse()).map_err(|_| REFUSED)?;
        (1..=1000).contains(&n).then_some(()).ok_or(REFUSED)?;
    }
    Ok(())
}

/// A library item's key, as `plugins` names it: `server:` or `skill:` and its name, or, where
/// `sets`, `skillset:` and the set's.
fn plugin(key: &str, sets: bool) -> Result<(), Fail> {
    let (kind, name) = key.split_once(':').ok_or(REFUSED)?;
    plain(name)?;
    (matches!(kind, "server" | "skill") || sets && kind == "skillset")
        .then_some(())
        .ok_or(REFUSED)
}

/// `routing set`'s table: the four keys the desktop sends, each its kind; Rust checks the rest.
fn table(raw: &str) -> Result<(), Fail> {
    let t = json_of(raw)?;
    let ok = t.as_object().is_some_and(|o| o.len() == 3 || o.len() == 4)
        && t["jobs"].is_array()
        && t["rules"].is_array()
        && t["review"].is_boolean()
        && (t["images"].is_null() || t["images"].is_object());
    ok.then_some(()).ok_or(REFUSED)
}

/// Git's message writer: an agent and one of its models, nothing else.
fn writer(raw: &str) -> Result<(), Fail> {
    let w = json_of(raw)?;
    let only = w.as_object().is_some_and(|o| o.len() == 2);
    agent(w["backend"].as_str().ok_or(REFUSED)?)?;
    model(w["model"].as_str().ok_or(REFUSED)?)?;
    only.then_some(()).ok_or(REFUSED)
}

/// `settings`, `awake`, `accounts`, `switching`, `switch`, `setup`, `agents`, `plugins`, `routing`,
/// `profile`, `models --all`, `projects`, `storage` and `computer` as Settings › General,
/// Configuration, Providers, Plugins, Routing, Git, Computer use, Storage and a project's settings
/// send them. Returns the signature a write needs.
pub(super) fn row(cx: &Ctx, args: &[String]) -> Result<Option<Need>, Fail> {
    let a = |i: usize| args.get(i).map(String::as_str).ok_or(REFUSED);
    let n = args.len();
    let rest = |from: usize| args.get(from..).unwrap_or(&[]);
    // Every write names at least its verb and one word, which the signature names.
    let write = || Ok(fresh::power("settings", args));
    match (a(0)?, n) {
        ("settings" | "accounts", 1) => Ok(None),
        ("accounts", 2) if a(1)? == "--cached" => Ok(None),
        ("settings", 3)
            if matches!(
                a(1)?,
                "commit_instructions" | "pr_instructions" | "branch_prefix"
            ) =>
        {
            words(a(2)?)?;
            if a(1)? == "branch_prefix" {
                brigadier_core::worktrees::names::check_prefix(a(2)?).map_err(|_| REFUSED)?;
            }
            write()
        }
        // Save both layout keys together, as the desktop does [phone-polish D130, D131].
        ("settings", 3) if a(1)? == "chat-layout" => matches!(a(2)?, "bubbles" | "stacked")
            .then(write)
            .ok_or(REFUSED)?,
        ("settings", 3) => {
            let (key, value) = (a(1)?, a(2)?);
            let choices = brigadier::setting_choices(key).ok_or(REFUSED)?;
            (KEYS.contains(&key) && choices.contains(&value))
                .then(write)
                .ok_or(REFUSED)?
        }
        ("settings", 4) if a(1)? == "agent" => {
            agent(a(2)?)?;
            on_off(a(3)?)?;
            write()
        }
        // A program the Mac will run (`--version` first): the phone shows the path whole.
        ("settings", 4) if a(1)? == "agent-path" => {
            agent(a(2)?)?;
            let path = a(3)?;
            let clean = !path.chars().any(char::is_control);
            (std::path::Path::new(path).is_absolute() && clean)
                .then(write)
                .ok_or(REFUSED)?
        }
        ("settings", 5) if a(1)? == "model" => {
            agent(a(2)?)?;
            model(a(3)?)?;
            on_off(a(4)?)?;
            write()
        }
        // The lid's hold is read; setting it up asks the Mac's administrator password, there.
        ("awake", 2) if a(1)? == "lid" => Ok(None),
        ("awake", 2) if brigadier_core::AWAKE_MODES.contains(&a(1)?) => write(),
        ("switching", 3) if a(1)? == "--agents" => {
            on_off(a(2)?)?;
            write()
        }
        // The fallback's three choices [session-design-research D100].
        ("switching", 5) if a(1)? == "--agents" && a(3)? == "--accounts" => {
            on_off(a(2)?)?;
            on_off(a(4)?)?;
            write()
        }
        ("switching", 5) if a(1)? == "--agent" && a(3)? == "--auto" => {
            agent(a(2)?)?;
            on_off(a(4)?)?;
            write()
        }
        // A session past its limit (its thread's switch row): to the account named, or a new
        // conversation. Not Try again (`--auto`), which picks where it goes after the signature.
        // Each names the agent the sheet showed it on, which the CLI checks under the chat's fence.
        // Its look first: which connections that login gains and loses, nothing moved, unsigned [D225].
        ("switch", 7) if a(6)? == "--look" => {
            cx.visible(a(1)?)?;
            let f = Flags::parse(&rest(2)[..4], &[("--account", true), ("--agent", true)])?;
            account(f.get("--account").ok_or(REFUSED)?)?;
            agent(f.get("--agent").ok_or(REFUSED)?)?;
            Ok(None)
        }
        ("switch", 4 | 6) => {
            cx.visible(a(1)?)?;
            let f = Flags::parse(rest(2), &[("--account", true), ("--agent", true)])?;
            f.get("--account").map(account).transpose()?;
            agent(f.get("--agent").ok_or(REFUSED)?)?;
            write()
        }
        ("accounts", 4) if a(1)? == "remove" && a(3)? == "--check" => plain(a(2)?).map(|_| None),
        ("accounts", 3) if a(1)? == "remove" => plain(a(2)?).and_then(|_| write()),
        ("accounts", 4) if a(1)? == "use" => {
            agent(a(2)?)?;
            account(a(3)?)?;
            write()
        }
        ("accounts", 5) if a(1)? == "rename" => {
            agent(a(2)?)?;
            account(a(3)?)?;
            words(a(4)?)?;
            write()
        }
        ("accounts", _) if a(1)? == "add" => {
            agent(a(2)?)?;
            let f = Flags::parse(rest(3), &[("--cols", true), ("--rows", true)])?;
            size(&f)?;
            write()
        }
        // What the desktop's Check again asks: every agent, its saved checks, or one.
        ("agents", 1) => Ok(None),
        ("agents", 2) if a(1)? == "--cached" => Ok(None),
        ("agents", 2) => agent(a(1)?).map(|_| None),
        // Install, update or sign in (in a terminal on the Mac), close one, or type its code.
        ("setup", _) => {
            agent(a(1)?)?;
            let (from, sized) = match a(2)? {
                "install" | "sign-in" | "update" => (3, true),
                "close" => (3, false),
                "code" => {
                    words(a(3)?)?;
                    (4, false)
                }
                _ => return Err(REFUSED),
            };
            let spec = [("--account", true), ("--cancel", false), ("--cols", true), ("--rows", true)];
            let allowed = if sized {
                &[spec[0], spec[2], spec[3]][..]
            } else if a(2)? == "close" {
                &spec[..2]
            } else {
                &spec[..1]
            };
            let f = Flags::parse(rest(from), allowed)?;
            f.get("--account").map(plain).transpose()?;
            if sized {
                size(&f)?;
            }
            write()
        }
        // Plugins: the library, a file of one, a sign-in's end, read; on or off, signing in or out,
        // and removing one, each signed. Not Browse or Add, nor the Mac's Finder.
        ("plugins", 1) => Ok(None),
        ("plugins", 4) if a(1)? == "browse" && matches!(a(2)?, "server" | "skill") => {
            words(a(3)?).map(|_| None)
        }
        ("plugins", 4 | 5) if a(1)? == "install" => {
            plain(a(2)?)?;
            scope(cx, &json_of(a(3)?)?)?;
            if n == 5 {
                words(a(4)?)?;
            }
            write()
        }
        ("plugins", 3) if a(1)? == "add" => {
            let v = json_of(a(2)?)?;
            scope(cx, &v["scope"])?;
            if v["kind"] == "skill" {
                if let Some(path) = v["folder"].as_str() {
                    super::paths::outside(cx, path, None)?;
                    return Ok(fresh::power("paths", args));
                }
                words(v["source"].as_str().ok_or(REFUSED)?)?;
                words(v["skill"].as_str().ok_or(REFUSED)?)?;
            } else if v["kind"] == "server" {
                plain(v["name"].as_str().ok_or(REFUSED)?)?;
                if let Some(url) = v["url"].as_str() {
                    words(url)?;
                } else {
                    words(v["command"].as_str().ok_or(REFUSED)?)?;
                }
            } else {
                return Err(REFUSED);
            }
            write()
        }
        ("plugins", 3) if matches!(a(1)?, "show" | "wait") => plugin(a(2)?, true).map(|_| None),
        ("plugins", 3) if matches!(a(1)?, "signin" | "signout" | "remove") => {
            plugin(a(2)?, false).and_then(|_| write())
        }
        ("plugins", 4) if a(1)? == "set" => {
            plugin(a(2)?, true)?;
            let on = json_of(a(3)?)?;
            let only = on.as_object().is_some_and(|o| o.len() == 1) && on["on"].is_boolean();
            only.then(write).ok_or(REFUSED)?
        }
        ("routing", 1) | ("models", 2) => Ok(None),
        ("routing", 2) if a(1)? == "results" => Ok(None),
        ("routing", 3) if a(1)? == "set" => table(a(2)?).and_then(|_| write()),
        // The profile as Git's page reads it, and its message writer set.
        ("profile", 1) => Ok(None),
        ("profile", 3) if a(1)? == "--name" => words(a(2)?).and_then(|_| write()),
        ("browser", 4) if args == ["browser", "-", "profiles", "list"] => Ok(None),
        ("profile", 3) if a(1)? == "--git-writer" => writer(a(2)?).and_then(|_| write()),
        // A project's settings, one change a signature: its name, trust, branch prefix or GitHub
        // account; its pin. Its GitHub logins read (Rust keeps the one it finds, as on the Mac).
        ("projects", 3) if a(1)? == "accounts" => cx.project(a(2)?).map(|_| None),
        ("projects", 3 | 4) if a(1)? == "pin" => {
            cx.project(a(2)?)?;
            (n == 3 || a(3)? == "--off").then(write).ok_or(REFUSED)?
        }
        // Remove project, its preview read; the remove itself signed, as a change of its settings
        // (the phone confirms first). Its kept branches' delete stays the Mac's [D28].
        ("projects", 4) if a(1)? == "remove" && a(3)? == "--check" => {
            cx.project(a(2)?).map(|_| None)
        }
        ("projects", 3) if a(1)? == "remove" => cx.project(a(2)?).and_then(|_| write()),
        ("projects", _) if a(1)? == "clone" => {
            words(a(2)?)?;
            let f = Flags::parse(
                rest(3),
                &[
                    ("--to", true),
                    ("--id", true),
                    ("--github", false),
                    ("--account", true),
                ],
            )?;
            plain(f.get("--id").ok_or(REFUSED)?)?;
            f.get("--account").map(plain).transpose()?;
            let to = Path::new(f.get("--to").ok_or(REFUSED)?);
            let name = to.file_name().and_then(|s| s.to_str()).ok_or(REFUSED)?;
            super::rows::inside(name)?;
            super::paths::outside(
                cx,
                to.parent().and_then(|p| p.to_str()).ok_or(REFUSED)?,
                None,
            )?;
            Ok(fresh::power("paths", args))
        }
        ("projects", 4..) if matches!(a(1)?, "drop-branches" | "put-branches") => {
            super::paths::outside(cx, a(2)?, None)?;
            for pair in rest(3) {
                let branch = if a(1)? == "put-branches" {
                    let (b, commit) = pair.rsplit_once('=').ok_or(REFUSED)?;
                    if !matches!(commit.len(), 40 | 64)
                        || !commit.bytes().all(|c| c.is_ascii_hexdigit())
                    {
                        return Err(REFUSED);
                    }
                    b
                } else {
                    pair
                };
                super::rows::reference(branch)?;
            }
            Ok(fresh::power("paths", args))
        }
        ("projects", 7) if a(1)? == "set" => {
            cx.project(a(2)?)?;
            let ok = a(3)? == "--default-agent"
                && super::start::valid_default_agent(a(4)?)
                && a(5)? == "--default-model"
                && super::start::valid_default_model(a(6)?);
            ok.then(write).ok_or(REFUSED)?
        }
        ("projects", 5) if a(1)? == "set" => {
            cx.project(a(2)?)?;
            let value = a(4)?;
            let flag = a(3)?;
            if matches!(flag, "--folder" | "--setup" | "--background" | "--include")
                || flag == "--icon" && value.starts_with("image:")
            {
                if matches!(flag, "--folder" | "--icon") {
                    super::paths::outside(cx, value.strip_prefix("image:").unwrap_or(value), None)?;
                } else {
                    let project =
                        brigadier_core::projects::get(cx.data, a(2)?).map_err(|_| REFUSED)?;
                    super::paths::outside(cx, &project.folder, None)?;
                    words(value)?;
                    if flag == "--include" {
                        for path in value.lines() {
                            super::rows::inside(path)?;
                        }
                    }
                }
                return Ok(fresh::power("paths", args));
            }
            let ok = match flag {
                "--name" => !value.trim().is_empty() && words(value).is_ok(),
                "--icon" => {
                    value.is_empty()
                        || value.starts_with("emoji:") && words(value).is_ok()
                        || value
                            .strip_prefix("tag:")
                            .is_some_and(|n| n.parse::<usize>().is_ok_and(|n| n < 10))
                }
                "--setup-minutes" => value.parse::<u64>().is_ok(),
                "--browser-profile" => value.is_empty() || plain(value).is_ok(),
                "--trusted" => matches!(value, "true" | "false"),
                "--branch-prefix" => {
                    words(value).is_ok() && !value.chars().any(char::is_whitespace)
                }
                "--github-account" => value.is_empty() || plain(value).is_ok(),
                "--default-agent" => super::start::valid_default_agent(value),
                "--default-model" => super::start::valid_default_model(value),
                // An existing worktree only one the project lists, as a start's `--cwd`.
                "--work-in" => match value.split_once(':') {
                    Some(("existing", path)) => super::rows::branches(cx, a(2)?)?["worktrees"]
                        .as_array()
                        .is_some_and(|l| l.iter().any(|w| w["path"] == path)),
                    _ => matches!(value, "worktree" | "local"),
                },
                _ => false,
            };
            ok.then(write).ok_or(REFUSED)?
        }
        // Storage: what Brigadier takes, read; one chat's leftovers freed, signed.
        ("storage", 1) => Ok(None),
        ("storage", 2) if STORAGE.contains(&a(1)?) => Ok(None),
        ("storage", 4) if a(1)? == "free" && matches!(a(2)?, "build" | "left") => {
            plain(a(3)?).and_then(|_| write())
        }
        // Computer use: its state read, switched on or off (macOS asks its permissions on the Mac).
        ("computer", 2) if a(1)? == "status" => Ok(None),
        ("computer", 2) if matches!(a(1)?, "on" | "off") => write(),
        _ => Err(REFUSED),
    }
}

/// What `storage KIND` measures.
const STORAGE: [&str; 6] = ["build", "worktrees", "temp", "history", "browser", "programs"];

/// An install's scope: all projects, or only projects this phone can see.
fn scope(cx: &Ctx, v: &Value) -> Result<(), Fail> {
    let o = v.as_object().filter(|o| o.len() == 1).ok_or(REFUSED)?;
    if o.get("all") == Some(&Value::Bool(true)) {
        return Ok(());
    }
    let ids = v["projects"]
        .as_array()
        .filter(|ids| !ids.is_empty())
        .ok_or(REFUSED)?;
    ids.iter()
        .try_for_each(|id| cx.project(id.as_str().ok_or(REFUSED)?))
}
