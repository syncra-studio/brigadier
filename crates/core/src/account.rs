//! The account a session's backend runs on [D51].

use crate::fold::Fold;
use crate::{Ready, Run, Spec, adapters, check_id, data_dir};
use brigadier_frames::system;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Brigadier's own directory for an added account [D51].
pub fn account_slot(data: &Path, id: &str) -> PathBuf {
    data.join("accounts").join(id)
}

/// A CLI profile selected by the user. Its slot holds only the reference.
pub fn external_home(data: &Path, id: &str) -> Option<PathBuf> {
    check_id(id).ok()?;
    let path = PathBuf::from(
        std::fs::read_to_string(account_slot(data, id).join("brigadier-external-home")).ok()?,
    );
    path.is_absolute().then_some(path)
}

/// The folder passed to the CLI, either its linked profile or its Brigadier-managed home.
pub fn account_home(data: &Path, id: &str) -> PathBuf {
    external_home(data, id).unwrap_or_else(|| account_slot(data, id))
}

/// Whether added account `id` was removed: its Brigadier slot is gone, so its chats go on with the
/// computer's login [C40]. "" (the login) never is.
pub fn gone(data: &Path, id: &str) -> bool {
    !id.is_empty() && !account_slot(data, id).is_dir()
}

pub const PROFILE_UNAVAILABLE: &str = "The linked profile folder is unavailable.";

/// Keep the selected identity when its profile goes offline, and refuse to launch on it.
pub(crate) fn require_available(spec: &Run) -> Result<(), &'static str> {
    if spec
        .account
        .as_ref()
        .is_some_and(|(_, home)| !home.is_dir())
    {
        return Err(PROFILE_UNAVAILABLE);
    }
    Ok(())
}

/// Drops from a session's fold the accounts that were removed, for the session folder `dir`. A chat
/// on a computer's login Remove took goes on with an added account of that agent [#1056].
pub fn drop_gone(dir: &Path, f: &mut Fold) {
    if let Some(data) = dir.parent().and_then(Path::parent) {
        f.drop_accounts(|id| gone(data, id));
        // A login picked for the next turn that Remove took [D226, C40]: another agent's pick goes on
        // with that agent's own account; another login of this one leaves nothing to switch to.
        let taken = |p: &crate::fold::Picked| {
            (p.account.as_deref())
                .is_some_and(|id| gone(data, id) || (id.is_empty() && login_off(data, &p.backend)))
        };
        match f.picked.as_ref().filter(|p| taken(p)) {
            Some(p) if p.backend == f.backend => f.picked = None,
            Some(_) => f.picked.iter_mut().for_each(|p| p.account = None),
            None => {}
        }
        let b = f.backend.clone();
        if !b.is_empty()
            && !f.accounts.contains_key(&b)
            && let Some(to) = login_off(data, &b).then(|| stand_in(data, &b)).flatten()
        {
            f.move_login(&b, &to);
        }
    }
}

/// Whether the user removed agent `agent`'s computer login from Brigadier: it is not listed, not
/// checked and runs nothing till added back [#1056].
pub fn login_off(data: &Path, agent: &str) -> bool {
    !store(data)["logins_off"][agent].is_null()
}

/// The added account work on a removed login goes on with, by `base`: its folder there.
pub fn stand_in(data: &Path, agent: &str) -> Option<String> {
    let usage = std::fs::read(data.join("usage.json")).ok();
    let u = usage
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let there = |id: &str| check_id(id).is_ok() && account_home(data, id).is_dir();
    base(&store(data), &u, agent, there).filter(|id| !id.is_empty())
}

/// Whether an account's login kind `how` is one its own home keeps apart; "" (the computer's
/// login) always is [D51].
pub fn kept_apart(a: &dyn adapters::Adapter, id: &str, how: &str) -> bool {
    id.is_empty() || a.accounts().is_some_and(|x| x.kinds.contains(&how))
}

/// Whether an adapter check `c` on account `id` can take work: isolated to its home, and either
/// signed in or offering models that run without an account [D45, D51].
pub fn check_usable(a: &dyn adapters::Adapter, id: &str, c: &adapters::Check) -> bool {
    kept_apart(a, id, &c.how) && (c.signed_in == Some(true) || !c.models.is_empty())
}

/// The same one rule on a serialized account check (`kept_apart`, `signed_in`, `models`).
pub fn check_json_usable(c: &Value) -> bool {
    c["kept_apart"] == true
        && (c["signed_in"] == true || c["models"].as_array().is_some_and(|m| !m.is_empty()))
}

/// What a `usage.json` account entry `e` says about whether work can run on it: `usable`, also
/// recognizing an entry saved before accountless model lists counted as usable.
pub fn entry_usable(e: &Value) -> Option<bool> {
    match e["usable"].as_bool() {
        Some(false) if e["signed_in"] == false && check_json_usable(&e["check"]) => Some(true),
        other => other,
    }
}

/// Whether `agent`'s account `id` ("" its computer's login) can take work by accounts.json `v` and
/// usage.json `u`: listed, not being removed, and not known unusable [#1056].
pub fn eligible(v: &Value, u: &Value, agent: &str, id: &str) -> bool {
    let listed = match id {
        "" => v["logins_off"][agent].is_null(),
        id => (v["accounts"].as_array().into_iter().flatten())
            .any(|e| e["agent"] == agent && e["id"] == id && !marked(e)),
    };
    listed && entry_usable(&u[format!("{agent}/{id}")]) != Some(false)
}

/// The one rule for the account new work on `agent` starts from, placement's, Providers' and a
/// removed login's stand-in's [D2082, #1056]: its Use pick while `eligible`, else the computer's
/// login, or with that removed the first added one eligible; None where none is. `there`: whether
/// an added one's folder is, where the caller looks.
pub fn base(v: &Value, u: &Value, agent: &str, there: impl Fn(&str) -> bool) -> Option<String> {
    let ok = |id: &str| eligible(v, u, agent, id) && (id.is_empty() || there(id));
    let pick = v["use"][agent].as_str().unwrap_or("");
    if ok(pick) || v["logins_off"][agent].is_null() {
        return Some(if ok(pick) { pick } else { "" }.into());
    }
    (v["accounts"].as_array().into_iter().flatten())
        .filter(|e| e["agent"] == agent)
        .filter_map(|e| e["id"].as_str())
        .find(|id| ok(id))
        .map(String::from)
}

/// When each removed account went, by id, for the session folder `dir`: from then its chats are on
/// the computer's login, so a fold drops it at that time and what it shows before keeps it [C40].
pub fn removed(dir: &Path) -> BTreeMap<String, u64> {
    let Some(data) = dir.parent().and_then(Path::parent) else {
        return BTreeMap::new();
    };
    // Only once its slot is gone: a Remove cut short before that took nothing away.
    (store(data)["removed"].as_object().into_iter().flatten())
        .filter(|(id, _)| gone(data, id))
        .filter_map(|(id, at)| Some((id.clone(), at.as_u64()?)))
        .collect()
}

/// Drops from the fold each account removed by the time `item` was logged.
pub fn drop_removed(f: &mut Fold, removed: &BTreeMap<String, u64>, item: &Value) {
    if !removed.is_empty() && !f.accounts.is_empty() {
        let ts = item["ts"].as_u64().unwrap_or(0);
        f.drop_accounts(|id| removed.get(id).is_some_and(|&at| ts >= at));
    }
}

fn store(data: &Path) -> Value {
    std::fs::read(data.join("accounts.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// The registered linked profiles belonging to this CLI.
pub(crate) fn linked_homes(data: &Path, agent: &str) -> Vec<PathBuf> {
    store(data)["accounts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|entry| entry["agent"] == agent && !marked(entry))
        .filter_map(|entry| external_home(data, entry["id"].as_str()?))
        .collect()
}

/// A CLI's own home and its linked profiles': every home its records may be in.
pub(crate) fn cli_homes(agent: &str, default: &str) -> Vec<PathBuf> {
    let mut homes = linked_homes(&crate::data_dir(), agent);
    homes.insert(0, adapters::own_home(default));
    homes
}

/// Whether added account entry `e` (accounts.json) is being removed: its mark names the live
/// process removing it, so one a crash left counts no more [C40].
pub fn marked(e: &Value) -> bool {
    (e["removing"].as_i64()).is_some_and(|pid| brigadier_frames::procs::alive(pid as i32))
}

/// Whether Remove is taking away an account session folder `dir` ran on: no turn starts on it,
/// whichever agent the next one picks, nor a switch to it [C40].
pub fn leaving(dir: &Path) -> bool {
    let Some(data) = dir.parent().and_then(Path::parent) else {
        return false;
    };
    crate::fold(dir, true).is_ok_and(|f| {
        // The login picked for its next turn too [D226].
        let picked =
            (f.fold.picked.as_ref()).and_then(|p| Some((p.backend.clone(), p.account.clone()?)));
        taken(data, &f.fold.accounts) || picked.is_some_and(|p| taken(data, &BTreeMap::from([p])))
    })
}

/// Whether Remove is taking away one of `accounts` (agent → id), which a run is about to use.
pub fn taken(data: &Path, accounts: &BTreeMap<String, String>) -> bool {
    let v = store(data);
    (v["accounts"].as_array().into_iter().flatten()).any(|e| {
        marked(e)
            && (accounts.iter()).any(|(b, id)| e["agent"] == b.as_str() && e["id"] == id.as_str())
    })
}

/// The account a session starts on, read again till its first input: a hold's answer may move a
/// worker's after its log has notes. Only a change is taken, so a fork's own stays.
pub(crate) fn starts_on(dir: &Path, f: &mut Fold) {
    let spec = std::fs::read(dir.join("session.json")).ok();
    let spec = spec.and_then(|b| serde_json::from_slice::<Spec>(&b).ok());
    let now = spec.and_then(|s| Some((s.backend, s.starts_on?)));
    if now == f.started {
        return;
    }
    if let Some((backend, _)) = &f.started {
        f.accounts.remove(backend);
    }
    f.accounts.extend(now.clone());
    f.started = now;
}

/// The data folder a session's folder sits in (`<data>/sessions/<id>`). A writer's is one deeper.
pub fn data_of(spec: &Spec) -> PathBuf {
    let session = spec.dir.parent();
    session
        .filter(|s| spec.dir == crate::writer::home(s))
        .unwrap_or(&spec.dir)
        .parent()
        .and_then(Path::parent)
        .map(Path::to_path_buf)
        .unwrap_or_else(data_dir)
}

/// Where a session keeps the folder of linked profile `id` after it was unlinked, for delete.
pub fn unlinked_home(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("linked-{id}.home"))
}

/// `as_run` for removing a recorded conversation's files: an unlinked profile's are still where
/// it ran, which its session kept [D35].
pub fn as_cleanup(spec: &Spec, f: &Fold, backend: &str, account: &str) -> Run {
    let mut run = as_run(spec, f, backend, Some(account));
    let kept = (run.account.is_none() && check_id(account).is_ok())
        .then(|| std::fs::read_to_string(unlinked_home(&spec.dir, account)).ok())
        .flatten()
        .map(PathBuf::from)
        .filter(|home| home.is_absolute());
    let var = adapters::get(backend)
        .and_then(|a| a.accounts())
        .map(|a| a.var);
    run.account = run
        .account
        .or(kept.zip(var).map(|(home, var)| (var.into(), home)));
    run
}

/// On the computer's login, the home a session's conversations began in, where that's no longer
/// its own (`own_home`): a CODEX_HOME changed or set since, or a build before it was passed on,
/// which ran in the default home. Recorded at its first run, so it stays [D186, D35].
fn own_kept(spec: &Spec, f: &Fold, backend: &str) -> Option<(String, PathBuf)> {
    let (a, x) = adapters::get(backend).and_then(|a| Some((a, a.accounts()?)))?;
    if !a.keys().iter().any(|k| k == x.var) || !spec.dir.is_dir() {
        return None;
    }
    let file = spec.dir.join(format!("{backend}.home"));
    let kept = std::fs::read_to_string(&file).ok().map(PathBuf::from);
    // The conversation it resumes: on the login (before this build, the default home), on an
    // account since removed (the home its history links led to), or none yet (its own now).
    let on = (f.resume.get(backend))
        .and_then(|id| f.convs.iter().find(|c| c.0 == backend && c.2 == *id));
    let home = match (kept.filter(|h| h.is_absolute()), on) {
        // On an account since removed: the home its history links led to, now the session's, so
        // it wins over an older pin and a fork copies it.
        (kept, Some((_, acc, _))) if gone(&data_of(spec), acc) => {
            let linked = std::fs::read_to_string(unlinked_home(&spec.dir, acc)).ok();
            let home = linked.map_or_else(|| system::home_path(x.home), PathBuf::from);
            if kept.as_ref() != Some(&home) {
                crate::write_atomic(&file, home.to_string_lossy().as_bytes()).ok()?;
            }
            home
        }
        (Some(home), _) => home,
        (None, on) => {
            // A login conversation from before this build ran in the default home; a new one, or
            // one an account switch leaves for the login, runs in the login's own.
            let home = match on {
                Some((_, acc, _)) if acc.is_empty() => system::home_path(x.home),
                _ => adapters::own_home(x.home),
            };
            // Whole or not at all, for a reader at once; any two write the same.
            crate::write_atomic(&file, home.to_string_lossy().as_bytes()).ok()?;
            home
        }
    };
    (home != adapters::own_home(x.home)).then(|| (x.var.to_string(), home))
}

/// A fork's native conversations begin in its source's homes, which it keeps (`own_kept`): each
/// agent's and each removed account's.
pub fn keep_homes(src: &Path, fork: &Path) -> std::io::Result<()> {
    for e in std::fs::read_dir(src)?.flatten() {
        if e.file_name().to_string_lossy().ends_with(".home") && e.path().is_file() {
            std::fs::copy(e.path(), fork.join(e.file_name()))?;
        }
    }
    Ok(())
}

/// What `backend` runs with now: the account and model its last switch set [D51]. `account`
/// overrides the current one (a recorded conversation's, for delete); "" is the computer's login.
pub fn as_run(spec: impl Into<Ready>, f: &Fold, backend: &str, account: Option<&str>) -> Run {
    let spec = &spec.into();
    // Its account is set just below, from the log's.
    let mut run = Run::own_login(spec);
    // A session saved as "pty" launches as chat like any other [D293, D295].
    run.mode = "pipe".into();
    let id = account.or_else(|| f.accounts.get(backend).map(String::as_str));
    // A login Remove took never runs: its work goes on with an added account [#1056].
    let moved = (id.is_none_or(str::is_empty) && login_off(&data_of(spec), backend))
        .then(|| stand_in(&data_of(spec), backend))
        .flatten();
    let id = moved.as_deref().or(id);
    let var = adapters::get(backend)
        .and_then(|a| a.accounts())
        .map(|a| a.var);
    run.account = id
        .filter(|id| !id.is_empty() && check_id(id).is_ok() && !gone(&data_of(spec), id))
        .zip(var)
        .map(|(id, var)| (var.to_string(), account_home(&data_of(spec), id)))
        .or_else(|| {
            id.is_none_or(str::is_empty)
                .then(|| own_kept(spec, f, backend))?
        });
    if let Some(m) = f.models.get(backend) {
        run.model = Some(m.clone());
    } else if backend != spec.backend {
        run.model = None;
    }
    run.grants = f.grants.clone();
    run.resume_at = f.pin.get(backend).cloned();
    run.branch = f.branching.contains(backend);
    if let Some(e) = f.efforts.get(backend) {
        run.effort = Some(e.clone());
    } else if backend != spec.backend || f.models.contains_key(backend) {
        run.effort = None;
    }
    // As the app last set it for that agent, else as the session started.
    if f.models.contains_key(backend) {
        run.fast = f.fast.contains(backend);
    } else if backend != spec.backend {
        run.fast = false;
    }
    run
}

/// How long a usable check of a chat's chosen login stands for its first send.
const FRESH_MS: u64 = 60_000;

pub(crate) fn unavailable_login() -> Value {
    serde_json::json!({"ok": false, "result": "refused", "error": "The selected agent or account is unavailable. Choose another before sending."})
}

/// For a first message or its recovery, use exactly the login the user chose.
pub(crate) fn first_run(
    spec: &Ready,
    f: &Fold,
    backend: &str,
    retry_of: Option<&str>,
) -> Option<Run> {
    // Only while it's still on that login: a switch (a limit's) moves it on for good.
    let on = |id: &str| f.accounts.get(backend).map_or("", String::as_str) == id;
    let account = spec.start_account.as_deref().filter(|id| {
        backend == spec.backend
            && on(id)
            && (f.cids.is_empty() || retry_of.is_some_and(|id| f.first_inputs.contains(id)))
    });
    // On a login Remove took, with no added account to go on with: nothing runs [#1056].
    let on_login = account.or(f.accounts.get(backend).map(String::as_str));
    if on_login.is_none_or(str::is_empty)
        && login_off(&data_of(spec), backend)
        && stand_in(&data_of(spec), backend).is_none()
    {
        return None;
    }
    let run = as_run(spec, f, backend, account);
    let Some(id) = account else { return Some(run) };
    let a = adapters::get(backend)?;
    let data = data_of(spec);
    let present = || {
        (id.is_empty() && !login_off(&data, backend))
            || (run.account.is_some()
                && !gone(&data, id)
                && (store(&data)["accounts"].as_array().into_iter().flatten())
                    .any(|e| e["agent"] == backend && e["id"] == id && !marked(e)))
    };
    if !present() {
        return None;
    }
    // The check its start just made of that login stands, so the first send doesn't wait on another.
    let name = crate::checked::name(backend, Some(id));
    let check = crate::checked::kept(&data, &name, Path::new(&run.cwd)).unwrap_or_default();
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    let at = check["at"].as_u64().unwrap_or(0);
    if check["account_usable"] == true && now.saturating_sub(at) < FRESH_MS {
        return Some(run);
    }
    let checked = a.check(&run, &a.exe()?, Path::new(&run.cwd)).ok()?;
    (check_usable(a, id, &checked) && present()).then_some(run)
}
