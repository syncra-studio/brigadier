//! Accounts and switching [D51]. An added account uses a managed CLI home or a linked profile.
//! The CLI handles sign-in. Automatic switching is off until turned on, per agent for accounts
//! and once for agents. Off means no probes or switching. Each adapter says how it keeps its
//! accounts apart [D43].

use crate::{flag, setup, switching, usage};
use brigadier_core::account::account_slot;
use brigadier_core::adapters::{self, Adapter, probe_as};
use brigadier_core::{self as core, Run, SETUP, Spec, account_home};
use brigadier_frames::system;
use serde_json::{Value, json};
use std::{fs, io, path::Path, sync::Mutex};

mod link;
mod list;
pub(crate) use list::worked;
mod login;
pub(crate) mod reset;
mod settle;
pub(crate) mod start;
pub(crate) use settle::{noted, settle};
pub(crate) use start::{
    base, check_as_cached, fell_back, for_account, login_ok, named, no_account, picked, placed,
    session_label, starting, tell, told,
};

static STORE: Mutex<()> = Mutex::new(());

/// `accounts.json`: the extra accounts, whether agents
/// switch, when each account last hit a limit, for every model or one (`model_key`), and when that
/// resets (`limited_at`, `limited`), when one ended its plan or ran out of credits, or that mark was
/// lifted (`credits`), the account each agent's new sessions start on
/// (`use`, none: the computer's login), the name given to each agent's computer login [D2082] and
/// when each removed account went (`removed`, by id) [C40], the last settle's note per agent
/// (`notes`) [D221], and when each agent's computer login was removed (`logins_off`) [#1056].
pub(crate) fn load(data: &Path) -> Value {
    shaped(core::library::saved(&data.join("accounts.json")).unwrap_or_default())
}

/// `load`, to be changed and saved again: held from other changes until the guard drops.
pub(crate) fn change(data: &Path) -> io::Result<(std::sync::MutexGuard<'static, ()>, Value)> {
    let one = STORE.lock().unwrap();
    let v = core::library::saved(&data.join("accounts.json"))?;
    Ok((one, shaped(v)))
}

fn shaped(v: Value) -> Value {
    let list = |k: &str| v[k].as_array().cloned().unwrap_or_default();
    let map = |k: &str| v[k].as_object().cloned().unwrap_or_default();
    // An older version's mark for some models only, which shared one time: dropped, as it would read
    // as every model's. The account's own windows still keep a full one out.
    let marks = |k: &str| {
        let mut m = map(k);
        m.retain(|key, _| !v["limited_models"][key].is_array());
        m
    };
    json!({"accounts": list("accounts"), "agents": v["agents"] == true,
        // Moving on to another agent took the other accounts first, as it still does [session-design-research D100].
        "move_accounts": v["move_accounts"] == true || v["agents"] == true,
        "limited": marks("limited"), "limited_at": marks("limited_at"), "credits": map("credits"), "use": map("use"), "names": map("names"), "removed": map("removed"), "notes": map("notes"), "logins_off": map("logins_off")})
}

/// Where the mark of one model's limit on an account (`key`, "agent/id") is kept.
pub(crate) fn model_key(key: &str, model: &str) -> String {
    format!("{key}#{model}")
}

pub(crate) fn save(data: &Path, v: &Value) -> io::Result<()> {
    fs::create_dir_all(data)?;
    core::write_atomic(&data.join("accounts.json"), v.to_string().as_bytes())
}

/// Agents that take part in switching: every real provider, and the fake one when its accounts
/// are on for drills.
pub(crate) fn agents() -> impl Iterator<Item = &'static dyn Adapter> {
    adapters::all()
        .into_iter()
        .filter(|a| a.sign_in().is_some() || a.accounts().is_some())
}

pub(crate) fn agent(name: &str) -> io::Result<&'static dyn Adapter> {
    agents()
        .find(|a| a.name() == name)
        .ok_or_else(|| io::Error::other(format!("unknown agent {name}")))
}

/// An agent's accounts in order: the computer's login ("", named "" until renamed) unless removed
/// [#1056], then the extra ones as added.
pub(crate) fn accounts_of(v: &Value, agent: &str) -> Vec<(String, String)> {
    let extra = v["accounts"].as_array().into_iter().flatten();
    let own = v["names"][agent].as_str().unwrap_or("").to_string();
    let own = v["logins_off"][agent]
        .is_null()
        .then_some((String::new(), own));
    own.into_iter()
        // One Remove is taking away is no longer offered [C40].
        .chain(
            extra
                .filter(|e| e["agent"] == agent && !core::marked(e))
                .map(|e| {
                    let name = e["name"].as_str().unwrap_or("");
                    // An added account went by "Account N" until it was named; that name was never given.
                    let given = !name
                        .strip_prefix("Account ")
                        .is_some_and(|n| n.parse::<u32>().is_ok());
                    (
                        e["id"].as_str().unwrap_or("").to_string(),
                        if given { name } else { "" }.to_string(),
                    )
                }),
        )
        .collect()
}

/// Isolated to its home, and signed in or listing models that run without an account.
pub(crate) fn usable(c: &Value) -> bool {
    core::account::check_json_usable(c)
}

pub(crate) fn on_account(a: &dyn Adapter, data: &Path, id: &str, cwd: &str) -> Run {
    // No id is the computer's own login.
    let mut run = Run::own_login(&Spec {
        cwd: cwd.into(),
        ..Default::default()
    });
    run.account = (!id.is_empty())
        .then(|| {
            a.accounts()
                .map(|x| (x.var.to_string(), account_home(data, id)))
        })
        .flatten();
    run
}

/// Serialized check entry saved in `usage.json["<agent>/<id>"]["check"]` for both `accounts::check`
/// and `setup::check`.
pub(crate) fn check_json(a: &dyn Adapter, id: &str, c: &adapters::Check) -> Value {
    json!({"installed": true, "signed_in": c.signed_in, "how": c.how,
        "email": c.who.email, "plan": c.who.plan, "org": c.who.org,
        "kept_apart": kept_apart(a, id, &c.how),
        "models": c.models.iter().map(|m| m.id.clone()).collect::<Vec<_>>()})
}

/// The agent's own check on one account, in `cwd`: signed in, how, whether that sign-in kind is
/// kept apart, the models usable there, and the limits known of it, kept for every reader [D2039].
pub(crate) fn check(a: &dyn Adapter, data: &Path, id: &str, cwd: &str) -> Value {
    let Some(exe) = a.exe() else {
        return json!({"installed": false});
    };
    if let Some(unavailable) = link::unavailable(data, a.name(), id) {
        return unavailable;
    }
    let spec = on_account(a, data, id, cwd);
    let checked = match a.check(&spec, &exe, Path::new(cwd)) {
        Ok(c) => {
            let entry = check_json(a, id, &c);
            usage::record_check(data, a.name(), id, &c, Some(&entry));
            entry
        }
        Err(e) => {
            let entry = json!({"installed": true, "error": e.trim()});
            if let Err(err) = usage::keep_check(data, a.name(), id, &entry) {
                eprintln!("brigadier: check of {}/{id} not kept: {err}", a.name());
            }
            entry
        }
    };
    usage::with_known(data, a.name(), id, checked)
}

/// Whether an account's login kind is one its own home keeps apart; the computer's login always is.
pub(crate) fn kept_apart(a: &dyn Adapter, id: &str, how: &str) -> bool {
    core::account::kept_apart(a, id, how)
}

pub(crate) fn sign_in_id(agent: &str, id: &str) -> String {
    format!("{SETUP}{agent}-{id}")
}

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let size = |name: &str| flag(args, name).and_then(|n| n.parse::<u16>().ok());
    match (args[0].as_str(), args.get(1).map(String::as_str)) {
        // `--cached`: each account's last check, at once; `--agent A`: only A's accounts checked
        // again, the rest as last checked. `--again`: the user's Check again, so credits marks lift.
        ("accounts", None) | ("accounts", Some("--cached" | "--agent")) => {
            if args.iter().any(|a| a == "--again") {
                list::lift(data, |a, _, _| flag(args, "--agent").is_none_or(|n| n == a))?;
            }
            let cached = args.iter().any(|a| a == "--cached");
            Ok(list::list(data, |a| {
                !cached && flag(args, "--agent").is_none_or(|n| n == a.name())
            }))
        }
        ("accounts", Some("add")) if args.iter().any(|a| a == "--login") => {
            login::set(data, agent(args.get(2).map_or("", String::as_str))?, false)
        }
        ("accounts", Some("add")) => {
            let a = agent(args.get(2).map_or("", String::as_str))?;
            add(
                data,
                a,
                flag(args, "--name"),
                size("--cols"),
                size("--rows"),
            )
        }
        ("accounts", Some("link")) => link::run(data, args),
        ("accounts", Some("remove")) => match args.get(2).map_or("", String::as_str) {
            "" => login::remove(
                data,
                agent(flag(args, "--agent").unwrap_or(""))?,
                args.iter().any(|a| a == "--check"),
            ),
            id if args.iter().any(|a| a == "--login") => {
                login::with_added(data, id, args.iter().any(|a| a == "--check"))
            }
            id => remove(data, id, args.iter().any(|a| a == "--check")),
        },
        ("accounts", Some(op @ ("use" | "rename"))) => {
            let arg = |i: usize| args.get(i).map_or("", String::as_str);
            name_or_use(data, op, agent(arg(2))?, arg(3), arg(4))
        }
        ("switching", _) => switching::set(data, args),
        ("rebirth", Some(id)) if args.iter().any(|a| a == "--go-on") => {
            switching::rebirth::go_on(data, id)
        }
        ("rebirth", Some(id)) => switching::rebirth::run(data, id),
        ("reset", Some(id)) => reset::run(data, id),
        ("reconnect", Some(id)) => {
            switching::reconnect::run(data, id, args.iter().any(|a| a == "--now"))
        }
        ("switch", Some(id)) => switching::cli(data, id, args),
        _ => Err(io::Error::other(crate::USAGE)),
    }
}

/// `accounts use <agent> <id>`: new sessions of the agent start on the account ("" the computer's
/// login). `accounts rename <agent> <id> <name>`: names it; emptied, it goes by who signed in
/// again [D2082].
fn name_or_use(data: &Path, op: &str, a: &dyn Adapter, id: &str, name: &str) -> io::Result<Value> {
    let (_one, mut v) = change(data)?;
    if !accounts_of(&v, a.name()).iter().any(|(x, _)| x == id) {
        return Err(io::Error::other(format!("no account {id}")));
    }
    let name: String = name.trim().chars().take(60).collect();
    match (op, id) {
        ("use", "") => {
            v["use"].as_object_mut().unwrap().remove(a.name());
        }
        ("use", _) => v["use"][a.name()] = id.into(),
        (_, "") if name.is_empty() => {
            v["names"].as_object_mut().unwrap().remove(a.name());
        }
        (_, "") => v["names"][a.name()] = name.into(),
        _ => {
            let e = (v["accounts"].as_array_mut().unwrap().iter_mut())
                .find(|e| e["id"] == id)
                .unwrap();
            e["name"] = name.into();
        }
    }
    save(data, &v)?;
    Ok(json!({"ok": true}))
}

/// Finds an extra account by id: its agent and id.
pub(crate) fn find(data: &Path, id: &str) -> io::Result<(&'static dyn Adapter, String)> {
    core::check_id(id)?;
    let v = load(data);
    let e = (v["accounts"].as_array().into_iter().flatten())
        .find(|e| e["id"] == id)
        .ok_or_else(|| io::Error::other(format!("no account {id}")))?;
    Ok((agent(e["agent"].as_str().unwrap_or(""))?, id.to_string()))
}

/// Makes the account's home (0700) with its history links, then opens its sign-in, the setup's own.
fn add(
    data: &Path,
    a: &dyn Adapter,
    name: Option<&str>,
    cols: Option<u16>,
    rows: Option<u16>,
) -> io::Result<Value> {
    let acc = a
        .accounts()
        .ok_or_else(|| io::Error::other(format!("{} keeps one login only", a.label())))?;
    a.exe()
        .ok_or_else(|| io::Error::other(format!("{} is not installed", a.label())))?;
    // Before its home is made, so one that can't be listed leaves none.
    drop(change(data)?);
    let id = format!("a{}", &system::uuid()[..8]);
    let home = account_home(data, &id);
    let mut folder = fs::DirBuilder::new();
    folder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut folder, 0o700);
    folder.create(&home)?;
    let main = adapters::own_home(acc.home);
    for link in acc.links {
        let target = main.join(link);
        // A history folder the CLI hasn't made yet is made now, so the account writes into it.
        if !link.contains('.') {
            fs::create_dir_all(&target)?;
        }
        if target.exists() {
            #[cfg(unix)]
            std::os::unix::fs::symlink(&target, home.join(link))?;
            // A folder by junction, a file by hard link: neither needs Developer Mode. A CLI that
            // saves a shared file by rename leaves that account its own copy (port.md).
            #[cfg(windows)]
            match target.is_dir() {
                true => brigadier_core::os::junction(&target, &home.join(link))?,
                false => fs::hard_link(&target, home.join(link))?,
            }
        }
    }
    {
        let (_one, mut v) = change(data)?;
        let name: String = name.unwrap_or("").trim().chars().take(60).collect();
        v["accounts"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id": id, "agent": a.name(), "name": name, "new": true}));
        save(data, &v)?;
    }
    let run = sign_in_id(a.name(), &id);
    let mut reply = setup::start(data, a, &run, "sign-in", Some(&id), (cols, rows))?;
    reply["account"] = id.into();
    Ok(reply)
}

/// Removes an extra account: refused while a chat on it is working or its sign-in is open [D51].
/// The chats it ran go on with the computer's login: its home gone, they read as on it [C40].
/// `check`: only how many chats it ran, for the confirm. A sign-in kind the home keeps apart is
/// signed out by the CLI itself first; any other is left alone, since signing it out could reach
/// a login outside the home.
fn remove(data: &Path, id: &str, check_only: bool) -> io::Result<Value> {
    remove_with(data, id, check_only, false)
}

/// Removes an account, skipping the pre-signout CLI probe when `skip_check` is true (e.g. a
/// freshly cancelled or already-checked unsigned-in account from `settle`).
pub(super) fn remove_with(
    data: &Path,
    id: &str,
    check_only: bool,
    skip_check: bool,
) -> io::Result<Value> {
    let (a, id) = find(data, id)?;
    // On it, or picked for its next turn [D226].
    let on = |s: &String| {
        core::fold(&core::session_dir(data, s), true).is_ok_and(|f| {
            let picked = f.fold.picked.as_ref().filter(|p| p.backend == a.name());
            f.fold.accounts.get(a.name()) == Some(&id)
                || picked.is_some_and(|p| p.account.as_ref() == Some(&id))
        })
    };
    if check_only {
        let chats = core::ids(data).iter().filter(|s| on(s)).count();
        return Ok(json!({"ok": true, "chats": chats}));
    }
    let run = sign_in_id(a.name(), &id);
    if setup::run_state(data, &run, None)["running"] == true {
        return Ok(
            json!({"ok": false, "error": "signing_in", "message": "Its sign-in is still open."}),
        );
    }
    // Marked first: no turn starts on it, nor a switch to it [D172]. Any failure takes it off.
    mark(data, &id, true)?;
    let done = take_away(data, a, &id, &run, skip_check, on);
    if !done.as_ref().is_ok_and(|v| v["ok"] == true) {
        mark(data, &id, false)?;
    }
    done
}

/// Remove's work once its mark is on.
fn take_away(
    data: &Path,
    a: &dyn Adapter,
    id: &str,
    run: &str,
    skip_check: bool,
    on: impl Fn(&String) -> bool,
) -> io::Result<Value> {
    // Each turn start that passed its fence before the mark is waited out, so the fold shows it.
    let ids = core::ids(data);
    for s in &ids {
        drop(core::worktrees::lock(&core::session_dir(data, s)));
    }
    let using: Vec<&String> = ids.iter().filter(|s| on(s)).collect();
    if let Some(busy) = free(data, &ids, using)? {
        return Ok(busy);
    }
    let (mut note, home) = (Value::Null, account_slot(data, id));
    let linked = link::unlinking(data, a, id, &ids)?;
    let c = match (&linked, skip_check) {
        (Some(_), _) | (_, true) => Value::Null,
        (None, false) => check(a, data, id, &system::home_path("").display().to_string()),
    };
    if c["signed_in"] == true {
        match (c["kept_apart"] == true, a.accounts(), a.exe()) {
            (true, Some(acc), Some(exe)) if !acc.sign_out.is_empty() => {
                let spec = on_account(a, data, id, "");
                let out = probe_as(&spec, &exe, &home, &a.keys(), acc.sign_out, 30)
                    .map_err(io::Error::other)?;
                if !out.status.success() {
                    let said = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    return Ok(
                        json!({"ok": false, "error": "sign_out", "message": format!("Signing out failed: {said}")}),
                    );
                }
            }
            (true, Some(_), _) => {}
            _ => {
                note =
                    "Its sign-in kind isn't kept in its own folder, so it wasn't signed out.".into()
            }
        }
    }
    setup::close(data, run)?;
    // From here its chats are on the login: their folds drop it at this time, kept before the
    // home goes, so a crash between leaves it said [C40].
    {
        let (_one, mut v) = change(data)?;
        v["removed"][id] = brigadier_frames::log::now_ms().into();
        save(data, &v)?;
    }
    // Links are removed, never followed: the history they point at stays.
    match fs::remove_dir_all(&home) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => {
            let (_one, mut v) = change(data)?;
            v["removed"].as_object_mut().unwrap().remove(id);
            save(data, &v)?;
            return Err(e);
        }
        _ => {}
    }
    let (_one, mut v) = change(data)?;
    v["accounts"]
        .as_array_mut()
        .unwrap()
        .retain(|e| e["id"] != id);
    let key = format!("{}/{id}", a.name());
    for k in ["limited", "limited_at", "credits"] {
        (v[k].as_object_mut().unwrap())
            .retain(|k, _| *k != key && !k.starts_with(&model_key(&key, "")));
    }
    if v["use"][a.name()] == id {
        v["use"].as_object_mut().unwrap().remove(a.name());
    }
    save(data, &v)?;
    drop(_one);
    usage::forget(data, a.name(), id)?;
    link::hand_off(data, a, &linked.unwrap_or_default());
    Ok(json!({"ok": true, "note": note}))
}

/// None once no chat in `using` is working and no writer is: each idle child kept between turns in
/// them is stopped, so its next launch is on another account; else the refusal to say. One that
/// won't stop keeps the account.
pub(super) fn free(data: &Path, ids: &[String], using: Vec<&String>) -> io::Result<Option<Value>> {
    let all = crate::procs::all();
    // A commit message or PR text being written may run on it too, outside a chat's turn and on
    // an account its chat's fold may not name: any of them waits.
    let writing = |s: &String| {
        core::writer::writing(&core::session_dir(data, s)).is_ok_and(|w| w.try_lock().is_err())
    };
    let n = (using.iter())
        .filter(|s| crate::sessions::working(data, s, &all))
        .count()
        + ids.iter().filter(|s| writing(s)).count();
    if n > 0 {
        let (s, them) = if n == 1 {
            ("chat is", "it")
        } else {
            ("chats are", "them")
        };
        return Ok(Some(json!({"ok": false, "error": "in_use",
            "message": format!("{n} {s} working on this account. Wait for {them} to finish or stop {them} first.")})));
    }
    for s in using {
        if crate::owner::state(data, s) == core::fold::Owner::Alive {
            crate::owner::call(data, s, json!({"op": "stop", "by": "account"}))?;
            core::background::end_left(&core::session_dir(data, s))?;
            crate::owner::release(data, s)?;
        }
    }
    Ok(None)
}

/// Sets or clears Remove's mark on added account `id`: this process's id, so a crash's lapses [C40].
fn mark(data: &Path, id: &str, on: bool) -> io::Result<()> {
    let (_one, mut v) = change(data)?;
    for e in v["accounts"].as_array_mut().unwrap() {
        if e["id"] == id {
            e["removing"] = on.then(std::process::id).into();
        }
    }
    save(data, &v)
}
