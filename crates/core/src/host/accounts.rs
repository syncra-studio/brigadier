//! The accounts gh and glab keep signed in, read from their own config files: no network, no
//! keychain, no process [D624, D625, D629]; and a project's GitHub account [D631].

use super::github::{Covered, covered};
use super::yaml::children;
use super::{Gh, Kind, Repo, find_cli, reads, sources::github_pick_host, token};
use crate::git::{self, Target, push};
use crate::projects::{From, Project, account};
use crate::{Run, Spec};
use brigadier_frames::system;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Condvar, LazyLock, Mutex};
use std::{env, fs, io, thread};

const MAX_PROBES: usize = 6;

/// A CLI's config file: under this variable, else this under XDG_CONFIG_HOME, else (Windows) this
/// under APPDATA, else these under home; its hosts' entries at the top (gh) or under `hosts` (glab).
pub struct Cli {
    dir_var: &'static str,
    xdg: &'static str,
    appdata: &'static str,
    homes: &'static [&'static str],
    file: &'static str,
    under: &'static [&'static str],
}

pub const GH: Cli = Cli {
    dir_var: "GH_CONFIG_DIR",
    xdg: "gh",
    appdata: "GitHub CLI",
    homes: &[".config/gh"],
    file: "hosts.yml",
    under: &[],
};

pub const GLAB: Cli = Cli {
    dir_var: "GLAB_CONFIG_DIR",
    xdg: "glab-cli",
    appdata: "glab-cli",
    homes: &["Library/Application Support/glab-cli", ".config/glab-cli"],
    file: "config.yml",
    under: &["hosts"],
};

pub const BKT: Cli = Cli {
    dir_var: "BKT_CONFIG_DIR",
    xdg: "bkt",
    appdata: "bkt",
    homes: &[".config/bkt"],
    file: "config.yml",
    under: &["hosts"],
};

fn read_config(cli: &Cli) -> String {
    let home = system::home_path("");
    let dirs = (env::var_os(cli.dir_var).map(PathBuf::from).into_iter())
        .chain(env::var_os("XDG_CONFIG_HOME").map(|x| Path::new(&x).join(cli.xdg)))
        .chain(
            (env::var_os("APPDATA").filter(|_| cfg!(windows)))
                .map(|a| Path::new(&a).join(cli.appdata)),
        )
        .chain(cli.homes.iter().map(|h| home.join(h)));
    dirs.map(|d| d.join(cli.file))
        .find(|p| p.is_file())
        .and_then(|p| fs::read_to_string(p).ok())
        .unwrap_or_default()
}

/// Every host configured under `cli.under` in `cli`'s config file, lowercased.
pub(super) fn hosts(cli: &Cli) -> Vec<String> {
    let text = read_config(cli);
    let mut out = Vec::new();
    for (k, _) in children(&text, cli.under) {
        let host = k.to_ascii_lowercase();
        if !host.is_empty() && !out.iter().any(|h: &String| h == &host) {
            out.push(host);
        }
    }
    out
}

/// Whether `cli`'s config file contains an entry for `host` (under `cli.under`).
pub(super) fn has_host(cli: &Cli, host: &str) -> bool {
    let text = read_config(cli);
    children(&text, cli.under)
        .into_iter()
        .any(|(k, _)| k.eq_ignore_ascii_case(host))
}

/// The logins `cli` keeps for `host`: its active `user` first, then every one under `users`
/// where it keeps several (gh).
pub fn logins(cli: &Cli, host: &str) -> Vec<String> {
    let text = read_config(cli);
    let entry = [cli.under, &[host]].concat();
    let active = (children(&text, &entry).into_iter()).filter_map(|(k, v)| {
        (k.eq_ignore_ascii_case("user") || k.eq_ignore_ascii_case("username")).then_some(v)
    });
    let users = (children(&text, &[&entry[..], &["users"]].concat()).into_iter()).map(|(k, _)| k);
    let mut all = vec![];
    for login in active.chain(users) {
        if !login.is_empty() && !all.iter().any(|a: &String| a.eq_ignore_ascii_case(&login)) {
            all.push(login);
        }
    }
    all
}

/// The push destination of this checkout's current branch, also when HEAD is detached.
fn destination(checkout: &git::Checkout) -> io::Result<(String, String)> {
    let branch = git::sync::branch(checkout).unwrap_or_default();
    push::destination(checkout, &branch)
}

/// The repository a picked account's token is for, so the child always gets it [D631, C19]: the
/// push destination when it is on GitHub, else the first GitHub remote (with remotes on several
/// GitHub hosts, the first decides), else github.com, since a pick names a login and no host.
/// Only git itself failing is an error.
fn picked_repo(checkout: &git::Checkout, fallback_host: &str) -> io::Result<Repo> {
    let github = |url: &str| super::repo(url).filter(|r| r.kind == Kind::GitHub);
    if let Some(repo) = destination(checkout).ok().and_then(|(_, url)| github(&url)) {
        return Ok(repo);
    }
    for url in push::urls(checkout)? {
        if let Some(repo) = github(&url) {
            return Ok(repo);
        }
    }
    Ok(Repo {
        kind: Kind::GitHub,
        host: fallback_host.to_ascii_lowercase(),
        path: String::new(),
    })
}

/// Whether `checkout` pushes over SSH, as git rewrites its URL: get-url includes
/// insteadOf/pushInsteadOf, which can turn HTTPS into SSH.
fn ssh(checkout: &git::Checkout) -> bool {
    let Ok((remote, url)) = destination(checkout) else {
        return false;
    };
    let effective = git::read(
        &checkout.root,
        &["remote", "get-url", "--push", &remote],
        &AtomicBool::new(false),
    )
    .ok();
    let effective = effective.as_deref().map(String::from_utf8_lossy);
    let url = effective.as_deref().unwrap_or(&url);
    url.split_once("://")
        .map_or_else(|| url.contains(':'), |(scheme, _)| scheme.contains("ssh"))
}

/// Which of `logins` can see every one of `repos`, on one server, None where it couldn't be told
/// (offline); bounded to at most `MAX_PROBES` concurrent `gh api` calls.
fn sees(repos: &[&Repo], logins: &[String]) -> Vec<Option<bool>> {
    let Some(path) = find_cli("gh") else {
        return vec![None; logins.len()];
    };
    if repos.is_empty() {
        return vec![Some(true); logins.len()];
    }
    let host = &repos[0].host;
    let ghs: Vec<Option<Gh>> = logins
        .iter()
        .map(|login| {
            token(&path, host, login)
                .map(|t| Gh::new(path.clone(), host, Some(login.clone()), Some(t)))
        })
        .collect();
    let jobs: Vec<(usize, usize)> = (0..logins.len())
        .filter(|&li| ghs[li].is_some())
        .flat_map(|li| (0..repos.len()).map(move |ri| (li, ri)))
        .collect();
    let failed: Vec<AtomicBool> = (0..logins.len()).map(|_| AtomicBool::new(false)).collect();
    let answers: Mutex<Vec<Vec<Option<bool>>>> =
        Mutex::new(vec![vec![None; repos.len()]; logins.len()]);
    let cursor = AtomicUsize::new(0);
    let workers = jobs.len().min(MAX_PROBES);
    thread::scope(|s| {
        for _ in 0..workers {
            let (jobs, ghs, failed, answers, cursor) = (&jobs, &ghs, &failed, &answers, &cursor);
            s.spawn(move || {
                loop {
                    let i = cursor.fetch_add(1, Ordering::Relaxed);
                    let Some(&(li, ri)) = jobs.get(i) else {
                        break;
                    };
                    if failed[li].load(Ordering::Relaxed) {
                        continue;
                    }
                    let Some(gh) = ghs[li].as_ref() else {
                        continue;
                    };
                    let res = reads(gh, repos[ri]);
                    if res == Some(false) {
                        failed[li].store(true, Ordering::Relaxed);
                    }
                    answers.lock().unwrap_or_else(|e| e.into_inner())[li][ri] = res;
                }
            });
        }
    });
    let answers = answers.into_inner().unwrap_or_else(|e| e.into_inner());
    (0..logins.len())
        .map(|li| {
            if ghs[li].is_none() || failed[li].load(Ordering::Relaxed) {
                Some(false)
            } else if answers[li].iter().all(|r| *r == Some(true)) {
                Some(true)
            } else {
                None
            }
        })
        .collect()
}

/// GitHub facts for Project settings, as saved in each project's `github.json`, with its stamp.
static SEEN: Mutex<BTreeMap<String, (String, Value)>> = Mutex::new(BTreeMap::new());
static PROBING: LazyLock<Mutex<HashSet<(String, String)>>> = LazyLock::new(Mutex::default);
static PROBED: Condvar = Condvar::new();

fn kept_path(data: &Path, id: &str) -> PathBuf {
    crate::projects::dir(data, id).join("github.json")
}

/// Project `id`'s `github.json` as it is now: another process may write it too.
pub fn stamp(data: &Path, id: &str) -> String {
    fs::metadata(kept_path(data, id)).map_or_else(|_| "-".into(), |m| crate::os::stamp(&m))
}

/// `p`'s last GitHub facts, or null before any read of its folder. A damaged file keeps the last read.
pub fn known(data: &Path, p: &Project) -> Value {
    let mut now = stamp(data, &p.id);
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    let (was, facts) = seen.entry(p.id.clone()).or_default();
    if *was != now {
        match fs::read(kept_path(data, &p.id)) {
            Ok(b) => *facts = serde_json::from_slice(&b).unwrap_or_else(|_| facts.take()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => *facts = Value::Null,
            // Read again on the next call.
            Err(_) => now = was.clone(),
        }
        *was = now;
    }
    match facts["folder"] == p.folder {
        true => facts.clone(),
        false => Value::Null,
    }
}

fn keep(data: &Path, p: &Project, facts: &Value) -> io::Result<()> {
    let (_lock, list) = crate::projects::locked(data)?;
    if !list
        .iter()
        .any(|now| now.id == p.id && now.folder == p.folder && !now.removing)
        || known(data, p) == *facts
    {
        return Ok(());
    }
    let path = kept_path(data, &p.id);
    fs::create_dir_all(crate::projects::dir(data, &p.id))?;
    crate::write_atomic(&path, facts.to_string().as_bytes())
}

/// `p`'s repositories its GitHub account is for, and its facts with each account's last answer:
/// whether it's on GitHub, and each account signed in for its server with whether it can see it. A
/// folder's is for all the repositories `covered` gives, their server named when it has others. No
/// network.
fn read(data: &Path, p: &Project) -> io::Result<(Vec<Repo>, Vec<String>, Value)> {
    let found = match p.kind == crate::folder::KIND {
        true => covered(data, p),
        false => {
            let one = git::at(data, Path::new(&p.folder))
                .ok()
                .and_then(super::hosted)
                .filter(|(_, r)| r.kind == Kind::GitHub);
            Covered {
                repos: one.into_iter().collect(),
                more: false,
            }
        }
    };
    let ssh = found.repos.iter().any(|(c, _)| ssh(c));
    let repos: Vec<Repo> = found.repos.into_iter().map(|(_, r)| r).collect();
    let mut facts = json!({"folder": p.folder, "github": false, "logins": []});
    let Some(one) = repos.first() else {
        keep(data, p, &facts)?;
        return Ok((repos, vec![], facts));
    };
    let logins = logins(&GH, &one.host);
    let of = json!(repos.iter().map(Repo::key).collect::<Vec<_>>());
    let before = known(data, p);
    let last = |login: &String| {
        let mut all = before["logins"].as_array().into_iter().flatten();
        let one = all.find(|l| before["of"] == of && l["login"] == *login);
        one.map_or(Value::Null, |l| l["sees"].clone())
    };
    let all: Vec<Value> = (logins.iter())
        .map(|login| json!({"login": login, "sees": last(login)}))
        .collect();
    facts["github"] = true.into();
    facts["of"] = of;
    facts["host"] = json!(found.more.then_some(&one.host));
    facts["ssh"] = ssh.into();
    facts["logins"] = all.into();
    keep(data, p, &facts)?;
    Ok((repos, logins, facts))
}

/// Asks which accounts can see `id`'s repository and saves the first that can as the one found
/// [D631], unless its folder changed meanwhile; one found before stays while it may see it. One that
/// couldn't be asked before any that can, or none that can, saves nothing: the next call asks again.
pub fn find(data: &Path, id: &str) -> io::Result<()> {
    let p = crate::projects::get(data, id)?;
    if p.removing {
        return Ok(());
    }
    let key = (p.id.clone(), p.folder.clone());
    {
        let mut probing = PROBING.lock().unwrap_or_else(|e| e.into_inner());
        if !probing.insert(key.clone()) {
            drop(
                PROBED
                    .wait_while(probing, |active| active.contains(&key))
                    .unwrap_or_else(|e| e.into_inner()),
            );
            return Ok(());
        }
    }
    let result = probe(data, &p);
    PROBING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&key);
    PROBED.notify_all();
    result
}

fn probe(data: &Path, p: &Project) -> io::Result<()> {
    let (repos, logins, mut facts) = read(data, p)?;
    if logins.is_empty() {
        return Ok(());
    }
    let sees = sees(&repos.iter().collect::<Vec<_>>(), &logins);
    for (i, sees) in sees.iter().enumerate().filter(|(_, s)| s.is_some()) {
        facts["logins"][i]["sees"] = json!(sees);
    }
    keep(data, p, &facts)?;
    let kept = (logins.iter().zip(&sees))
        .any(|(login, s)| p.github_found.as_ref() == Some(login) && *s != Some(false));
    let first = (sees.iter().position(|s| *s != Some(false))).filter(|i| sees[*i] == Some(true));
    match first {
        Some(i) if !kept => crate::projects::found_account(data, p, &logins[i]),
        _ => Ok(()),
    }
}

/// `find` in the background: an added project's, or one whose folder or account was cleared.
pub fn find_behind(data: &Path, id: &str) {
    let (data, id) = (data.to_path_buf(), id.to_string());
    thread::spawn(move || {
        let _ = find(&data, &id);
    });
}

/// At the daemon's start, refresh the projects' last answers and find any missing account.
pub fn read_ahead(data: PathBuf) {
    thread::spawn(move || {
        let mut all = crate::projects::list(&data).unwrap_or_default();
        all.sort_by_key(|p| p.github_account.is_some() || p.github_found.is_some());
        for p in all {
            let _ = find(&data, &p.id);
        }
    });
}

pub(super) const ENTERPRISE: &str = "GH_ENTERPRISE_TOKEN";

/// The variable gh takes `host`'s token from: another server's gh call must never be sent it.
pub(super) fn token_key(host: &str) -> &'static str {
    let host = host.to_ascii_lowercase();
    match host == "github.com" || host.ends_with(".ghe.com") {
        true => "GH_TOKEN",
        false => ENTERPRISE,
    }
}

/// Apply the project's account to each launch, including agent switches. Refuse a signed-out
/// pick before a child can inherit gh's active account, and keep the reason in its setup line.
pub fn launch(spec: &Run, call: crate::send::Call<'_>, mut req: Value) -> io::Result<Value> {
    match session_env(&crate::data_of(spec), spec) {
        Ok(Some((key, token))) => req["env"][key] = token.into(),
        Ok(None) => {}
        Err(error) => {
            let reply = call(
                json!({"op": "note", "if_len": req["if_len"], "data": {"event": "spawn_failed",
                "cid": req["cid"], "backend": req["backend"], "error": error}}),
            )?;
            if reply["ok"] != true {
                return Ok(reply);
            }
            return Ok(json!({"ok": false, "result": "refused", "error": error}));
        }
    }
    if let Err(error) = crate::account::require_available(spec) {
        return Ok(json!({"ok": false, "result": "refused", "error": error}));
    }
    call(req)
}

/// The token stays in the launch environment only; an unavailable explicit pick is an error.
fn session_env(data: &Path, spec: &Spec) -> Result<Option<(String, String)>, String> {
    let of = || {
        let id = spec.project.as_deref();
        id.map(|id| crate::projects::get(data, id)).transpose()
    };
    let picked = |p: &Option<Project>| {
        let pick = p.as_ref().map(|p| account(data, p)).transpose();
        pick.map(Option::flatten).map_err(|error| error.to_string())
    };
    let mut project = of().map_err(|error| error.to_string())?;
    let mut pick = picked(&project)?;
    // A folder with no account yet finds it first; whatever the look ends in, the record says.
    if let Some(p) = &project
        && p.kind == crate::folder::KIND
        && pick.is_none()
    {
        let _ = find(data, &p.id);
        project = of().map_err(|error| error.to_string())?;
        pick = picked(&project)?;
    }
    let (raw_pick, from) = pick.unzip();
    let pick_host = raw_pick.as_deref().and_then(github_pick_host);
    // A folder chat's is for all its project's repositories, whichever it claimed.
    let folder = project.filter(|p| p.kind == crate::folder::KIND);
    if folder.is_none() && raw_pick.is_none() && super::single_default_login(&GH) {
        return Ok(None);
    }
    // Opened ahead (`WARM`), its worktree isn't made yet, and a scratch folder is no checkout: the
    // project's own has its remote.
    let none = spec.dir.join(crate::WARM).exists() || crate::share::apart(spec);
    let target = match spec.project.as_deref().filter(|_| none) {
        Some(id) => Target::Project(id),
        None => Target::session(&spec.id),
    };
    let repos: Vec<Repo> = match (&folder, pick_host) {
        (Some(folder), _) => (covered(data, folder).repos.into_iter())
            .map(|(_, r)| r)
            .collect(),
        (None, Some(default_host)) => {
            let checkout = git::checkout(data, &target).map_err(|error| error.to_string())?;
            vec![picked_repo(&checkout, default_host).map_err(|error| error.to_string())?]
        }
        (None, None) => {
            let url = git::checkout(data, &target)
                .and_then(|checkout| destination(&checkout).map(|(_, url)| url));
            match url {
                Ok(url) => super::repo(&url).into_iter().collect(),
                Err(_) => return Ok(None),
            }
        }
    };
    let repos: Vec<&Repo> = (repos.iter()).filter(|r| r.kind == Kind::GitHub).collect();
    let Some(host) = repos.first().map(|r| &r.host) else {
        return Ok(None);
    };
    let pick = raw_pick
        .as_deref()
        .and_then(|raw| super::sources::github_login_for(raw, host));
    let token = match folder.is_some() && pick.is_none() {
        true => None,
        false => {
            let gh = super::gh(repos[0], pick);
            if gh.is_none()
                && let Some(login) = pick
            {
                return Err(signed_out(login, host, from));
            }
            gh.and_then(|gh| gh.token)
        }
    };
    Ok(token.map(|token| (token_key(host).into(), token)))
}

/// Why a signed-out account is never read as another [D631], pointing to where it was picked.
pub(super) fn signed_out(login: &str, host: &str, from: Option<From>) -> String {
    let place = match from {
        Some(From::Space) => " in its space's settings",
        Some(_) => " in Project settings",
        None => "",
    };
    format!(
        "The GitHub account @{login} is signed out. Sign in with gh auth login --hostname {host}, or choose another account{place}."
    )
}
