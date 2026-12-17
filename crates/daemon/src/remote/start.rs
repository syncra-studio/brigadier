//! `start` from the phone (remote design §4.1): in a project, where the daemon picks the worktree
//! unless the checkout, one of its worktrees or a folder of its own is asked for, or a chat with
//! no project in a folder of the Mac's or of its own. Signed, with each power it uses on [D50].

use super::allow::{Ctx, Fail, Flags, REFUSED, json_of, number, plain, words};
use super::fresh::{self, Need};
use super::lock;
use super::paths::{outside, parts};
use super::rows::{branches, reference};
use std::{
    collections::HashMap,
    path::Path,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

/// The phone's draft is its own Home book (`--slot`, lane D), which needs `--draft` and `--cid`.
pub(super) fn start(
    cx: &Ctx,
    args: &[String],
    need: &mut Option<Need>,
    slot: &mut bool,
) -> Result<(), Fail> {
    let a = |i: usize| args.get(i).map(String::as_str).ok_or(REFUSED);
    let rest = |from: usize| args.get(from..).unwrap_or(&[]);
    plain(a(1)?)?;
    let f = Flags::parse(rest(2), &START)?;
    // Or a chat with no project in a Mac folder (D388): power (e), the folder as resolved,
    // looked at only once the power is known on; or in a folder of its own [D26].
    // `--local`: the project's checkout, or with `--cwd` one of its own worktrees [D50].
    let local = f.has("--local");
    if local && (f.has("--base") || f.has("--carry-changes")) {
        return Err(REFUSED);
    }
    let folder = match (f.get("--project"), f.get("--cwd"), f.has("--scratch")) {
        (Some(p), None, false) => cx.project(p).map(|_| false)?,
        (Some(p), Some(c), false) if local => {
            let repo = branches(cx, p)?;
            let listed = repo["worktrees"].as_array();
            (listed.is_some_and(|l| l.iter().any(|w| w["path"] == c)))
                .then_some(false)
                .ok_or(REFUSED)?
        }
        (None, Some(c), false) if !f.has("--base") && !local => {
            outside(cx, c, None)?;
            Path::new(c).is_dir().then_some(true).ok_or(REFUSED)?
        }
        (p, None, true) if !f.has("--base") && !f.has("--carry-changes") && !local => {
            p.map(|p| cx.project(p)).transpose()?;
            false
        }
        _ => return Err(REFUSED),
    };
    plain(f.get("--cid").ok_or(REFUSED)?)?;
    json_of(f.get("--draft").ok_or(REFUSED)?)?;
    f.get("--draft-rev").map(number).transpose()?;
    words(f.get("--text").unwrap_or(""))?;
    let backend = f.get("--backend");
    backend.map(plain).transpose()?;
    if let Some(id) = f.get("--account") {
        backend.ok_or(REFUSED)?;
        super::settings::account(id)?;
    }
    f.get("--model").map(super::rows::model_id).transpose()?;
    f.get("--effort").map(plain).transpose()?;
    // A plain ref (never an option, whatever git lets a branch be called) that the
    // project's own branch list holds, or an upstream it went apart from, as the desktop's pick offers.
    if let Some(b) = f.get("--base") {
        reference(b)?;
        let repo = branches(cx, f.get("--project").ok_or(REFUSED)?)?;
        let held = |key: &str| {
            repo[key]
                .as_array()
                .is_some_and(|l| l.iter().any(|x| x == b))
        };
        if !held("branches") && !held("upstreams") {
            return Err(REFUSED);
        }
    }
    let parts = f.get("--parts").map(|p| parts(cx, None, p)).transpose()?;
    // Each power the start uses, as the same change on a session needs it [D50].
    let level = f.get("--level").map(|l| match l {
        "ask" | "auto" | "full" => Ok("level"),
        _ => Err(REFUSED),
    });
    let paths = (folder || parts == Some(true)).then_some("paths");
    let night = f.has("--overnight").then_some("overnight");
    let settings = names_login(cx, a(1)?, &f)?.then_some("settings");
    let used = [paths, level.transpose()?, night, settings]
        .into_iter()
        .flatten();
    *need = fresh::powers(used.collect(), args);
    *slot = true;
    Ok(())
}

const START: [(&str, bool); 18] = [
    ("--project", true),
    ("--scratch", false),
    ("--cwd", true),
    ("--text", true),
    ("--cid", true),
    ("--backend", true),
    ("--account", true),
    ("--model", true),
    ("--effort", true),
    ("--parts", true),
    ("--fast", false),
    ("--base", true),
    ("--draft", true),
    ("--draft-rev", true),
    ("--local", false),
    ("--level", true),
    ("--overnight", false),
    ("--carry-changes", false),
];

fn names_login(cx: &Ctx, id: &str, f: &Flags) -> Result<bool, Fail> {
    if f.has("--account") {
        return Ok(true);
    }
    if let Ok(spec) = brigadier_core::load(cx.data, id)
        && spec.start_account.is_some()
        && brigadier_core::adapters::get(&spec.backend).is_some_and(|a| a.accounts().is_some())
    {
        return Ok(true);
    }
    let project = f
        .get("--project")
        .map(|id| project_record(cx, id))
        .transpose()?;
    Ok(project.is_some_and(|p| {
        p.default_account.is_some()
            && f.get("--backend")
                .is_none_or(|a| p.default_agent.as_deref() == Some(a))
    }))
}

fn project_record(cx: &Ctx, id: &str) -> Result<brigadier_core::projects::Project, Fail> {
    cx.project(id)?;
    brigadier_core::projects::get(cx.data, id).map_err(|_| REFUSED)
}

/// A stored Home start is authorized again when the phone asks to retry it.
pub(super) fn retry_names_login(cx: &Ctx, args: &[String]) -> Result<bool, Fail> {
    if args.first().map(String::as_str) != Some("start") {
        return Ok(false);
    }
    let id = args.get(1).ok_or(REFUSED)?;
    plain(id)?;
    let kept = [START.as_slice(), &[("--home", true)]].concat();
    let f = Flags::parse(&args[2..], &kept)?;
    names_login(cx, id, &f)
}

const MINUTE: Duration = Duration::from_secs(60);
static FRESH: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Mutex::default);

/// A phone may refresh a cached model list for a new chat or its explicit one-chat account.
/// True when `--fresh` was asked again within the minute: answered from the cached list instead.
pub(super) fn models(cx: &Ctx, f: &Flags) -> Result<bool, Fail> {
    let session = f.get("--session");
    let project = f.get("--project");
    let accounts = f.get("--accounts");
    match (session, project) {
        (Some(id), None) if accounts.is_none() => {
            cx.visible(id)?;
        }
        (None, Some(project)) => cx.project(project)?,
        (None, None) => {}
        _ => return Err(REFUSED),
    }
    let account_key = accounts
        .map(|raw| -> Result<_, Fail> {
            let picks = json_of(raw)?;
            let picks = picks.as_object().ok_or(REFUSED)?;
            let (provider, id) = picks
                .iter()
                .next()
                .filter(|_| picks.len() == 1)
                .ok_or(REFUSED)?;
            plain(provider)?;
            let id = id.as_str().ok_or(REFUSED)?;
            super::settings::account(id)?;
            if !brigadier_core::adapters::get(provider).is_some_and(|a| a.accounts().is_some()) {
                return Err(REFUSED);
            }
            if !id.is_empty() {
                let raw =
                    std::fs::read_to_string(cx.data.join("accounts.json")).map_err(|_| REFUSED)?;
                let accounts = json_of(&raw)?;
                if !accounts["accounts"].as_array().is_some_and(|rows| {
                    rows.iter()
                        .any(|row| row["agent"] == *provider && row["id"] == id)
                }) {
                    return Err(REFUSED);
                }
            }
            Ok(format!("{provider}:{id}"))
        })
        .transpose()?;
    if f.has("--fresh") {
        let key = if session.is_some() {
            cx.device.to_string()
        } else {
            format!(
                "{}:start:{}:{}",
                cx.device,
                project.unwrap_or(""),
                account_key.as_deref().unwrap_or("")
            )
        };
        let mut last = lock(&FRESH);
        last.retain(|_, at| at.elapsed() < MINUTE);
        if last.contains_key(&key) {
            return Ok(true);
        }
        last.insert(key, Instant::now());
    }
    Ok(false)
}

pub(super) fn valid_default_agent(value: &str) -> bool {
    serde_json::from_str::<Option<(String, Option<String>)>>(value).is_ok_and(|pick| {
        pick.is_none_or(|(agent, id)| {
            plain(&agent).is_ok()
                && id
                    .as_deref()
                    .is_none_or(|id| super::settings::account(id).is_ok())
        })
    })
}

pub(super) fn valid_default_model(value: &str) -> bool {
    serde_json::from_str::<Option<(String, Option<String>)>>(value).is_ok_and(|pick| {
        pick.is_none_or(|(model, effort)| {
            super::rows::model_id(&model).is_ok()
                && effort.as_deref().is_none_or(|e| plain(e).is_ok())
        })
    })
}
