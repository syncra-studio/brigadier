//! The account a new session starts on [D2082], and what it says when that isn't its Use pick [C36].

use super::{accounts_of, agent, check, load, on_account, usable};
use crate::{switching, usage};
use brigadier_core::Spec;
use brigadier_core::account::external_home;
use brigadier_core::adapters::{self, Adapter};
use serde_json::{Value, json};
use std::{io, path::Path};

/// The chat's login as its menu names it [D129]: the account its CLI reports (its email), and a
/// linked profile's own name before it; a login whose CLI named no one by its given name, else none.
pub(crate) fn session_label(
    data: &Path,
    (v, usage): &(Value, Value),
    a: &dyn Adapter,
    account: Option<&String>,
) -> Option<String> {
    a.accounts()?;
    let id = account.map_or("", String::as_str);
    let name = accounts_of(v, a.name())
        .into_iter()
        .find_map(|(key, name)| (key == id && !name.is_empty()).then_some(name));
    let email = usage::email(usage, a.name(), id).map(str::to_string);
    match (name, email) {
        (Some(n), Some(e)) if external_home(data, id).is_some() && !n.eq_ignore_ascii_case(&e) => {
            Some(format!("{n} · {e}"))
        }
        (n, e) => e.or(n),
    }
}

/// `named` on an already-loaded `accounts.json` and `usage.json`.
pub(crate) fn named_in(data: &Path, v: &Value, u: &Value, agent: &str, id: &str) -> Option<String> {
    let names = accounts_of(v, agent);
    let given = |same: &dyn Fn(&str) -> bool| {
        (names.iter()).find_map(|(x, n)| (same(x) && !n.is_empty()).then(|| n.clone()))
    };
    given(&|x| x == id)
        .or_else(|| given(&|x| usage::same_login(data, u, agent, x, id)))
        .or_else(|| usage::email(u, agent, id).map(String::from))
}

/// An account as a row names it [D129, D133]: the name it was given, else the one given to the same
/// login under another home, as Providers' one row for both, else the email its last check read,
/// which each app half hides; none for a login with neither.
pub(crate) fn named(data: &Path, v: &Value, agent: &str, id: &str) -> Option<String> {
    named_in(data, v, &usage::load(data), agent, id)
}

/// What `session_label` reads, loaded once for a pass over many sessions.
pub(crate) fn label_facts(data: &Path) -> (Value, Value) {
    (load(data), usage::load(data))
}

/// An explicit account never falls back to a different login.
pub(crate) fn for_account(data: &Path, a: &dyn Adapter, id: &str, cwd: &Path) -> io::Result<Spec> {
    if !id.is_empty() {
        brigadier_core::check_id(id)?;
    }
    if a.accounts().is_none()
        || !accounts_of(&load(data), a.name())
            .iter()
            .any(|(known, _)| known == id)
        || brigadier_core::gone(data, id)
    {
        return Err(io::Error::other(format!(
            "The selected {} account is unavailable. Choose another account.",
            a.label()
        )));
    }
    Ok(on_account(a, data, id, &cwd.display().to_string()))
}

/// A new session's spec with the account it starts on [D2082]: the one picked with Use while it is
/// still added and usable, else the computer's login. A session already made never moves. Its
/// usage isn't weighed: this is the account an agent's connectors and pinned helpers run as, which
/// only the user changes [D2040]; new chats and writers go by `placed`.
pub(crate) fn starting(data: &Path, spec: Spec) -> Spec {
    picked(data, spec).0
}

/// `placed` for a commit or feedback writer, which has no thread to tell: Err where a chat on
/// its Use pick wouldn't start, such as a linked profile that's unavailable.
pub(crate) fn writing(data: &Path, spec: Spec) -> Result<Spec, String> {
    placed(data, spec, "writer").map(|(spec, _)| spec)
}

/// The same, with what the check of its Use pick said, where one ran.
pub(crate) fn picked(data: &Path, spec: Spec) -> (Spec, Option<Value>) {
    let v = load(data);
    let id = v["use"][&spec.backend].as_str().unwrap_or("").to_string();
    // A removed login is no fallback: the base placement starts from, as every screen names it [#1056].
    let id = match v["logins_off"][&spec.backend].is_null() {
        true => id,
        false => base(data, &v, &spec.backend),
    };
    let id = id.as_str();
    let home = adapters::home_path("").display().to_string();
    let added = !id.is_empty() && accounts_of(&v, &spec.backend).iter().any(|(x, _)| x == id);
    let c = (added.then(|| agent(&spec.backend).ok()).flatten()).map(|a| check(a, data, id, &home));
    let starts_on = c.as_ref().filter(|c| usable(c)).map(|_| id.to_string());
    (Spec { starts_on, ..spec }, c)
}

/// The base placement starts from, by the last word kept: the Use pick while it's added and not
/// known unusable, else the computer's login, "", or with that removed the first added account
/// not known unusable [D2082, #1056]. As `picked`, no CLI run.
pub(crate) fn base_in(v: &Value, u: &Value, agent: &str) -> String {
    let id = v["use"][agent].as_str().unwrap_or("");
    let ok = |id: &str| usage::usable_in(u, agent, id) != Some(false);
    let added = accounts_of(v, agent).iter().any(|(x, _)| x == id);
    match added && ok(id) {
        true => id.into(),
        false if !v["logins_off"][agent].is_null() => (accounts_of(v, agent).into_iter())
            .map(|(x, _)| x)
            .find(|x| ok(x))
            .unwrap_or_default(),
        false => String::new(),
    }
}

/// Why a new `what` of `a` can't start when its computer's login was removed and no added account
/// can take it [#1056].
pub(crate) fn no_account(a: &dyn Adapter, what: &str) -> String {
    format!(
        "{} has no account signed in. Add one in Providers to start this {what}.",
        a.label()
    )
}

pub(crate) fn base(data: &Path, v: &Value, agent: &str) -> String {
    base_in(v, &usage::load(data), agent)
}

/// A new chat's or writer's spec on the account it starts on, and its thread note: its Use pick, or
/// the login it fell back to, refused first where that must be [C36]; then where routing puts new
/// work with its model and effort, as every screen names in use [D182].
pub(crate) fn placed(
    data: &Path,
    spec: Spec,
    what: &str,
) -> Result<(Spec, Option<String>), String> {
    let (spec, c) = picked(data, spec);
    let base = spec.starts_on.clone().unwrap_or_default();
    let now = agent(&spec.backend).map_or(base.clone(), |a| {
        let (model, home) = (spec.model.as_deref().unwrap_or(""), adapters::home_path(""));
        let fits = |id: &str| crate::models::fits(data, &spec, id);
        let home = home.display().to_string();
        crate::routing::starts_on(data, a, model, &base, &home, true, &fits)
    });
    let to = (now != base).then_some(now.as_str());
    let note = fell_back(data, &spec, c.as_ref(), what, to)?;
    let base_ok = !base.is_empty() || agent(&spec.backend).is_ok_and(|a| login_ok(data, a));
    let note = note.or_else(|| {
        to.filter(|_| base_ok)
            .and_then(|to| moved(data, &spec, &base, to, what))
    });
    let starts_on = Some(now).filter(|x| !x.is_empty());
    Ok((Spec { starts_on, ..spec }, note))
}

/// " until 15:10" where `agent`'s account `id` is out of room for `model` till a known time.
fn until(data: &Path, v: &Value, agent: &str, id: &str, model: &str) -> String {
    match crate::routing::room(data, v, agent, id, model, 0) {
        Err(Some(at)) => format!(" until {}", crate::workers::row::clock(at)),
        _ => String::new(),
    }
}

/// Why a new `what` on `spec` isn't on `base`, its Use pick or the login it fell back to, but on
/// `to`: routing put it there [D182]. "Work (Claude Code) is full until 15:10, so this chat started
/// on …", its emails half hidden [D135].
fn moved(data: &Path, spec: &Spec, base: &str, to: &str, what: &str) -> Option<String> {
    let (v, a) = (load(data), agent(&spec.backend).ok()?);
    let model = spec.model.as_deref().unwrap_or("");
    let full = match crate::routing::room(data, &v, a.name(), base, model, 0) {
        _ if !crate::models::fits(data, spec, base) => {
            " can't run the model or effort picked".to_string()
        }
        // Room of its own, taken by the work already running on it [D343].
        Ok(_) => " has less room".to_string(),
        Err(_) => format!(" is full{}", until(data, &v, a.name(), base, model)),
    };
    let (from, to) = (
        switching::label(data, &v, a, base),
        switching::label(data, &v, a, to),
    );
    let note = format!("{from}{full}, so this {what} started on {to}.");
    Some(crate::out::mask_emails(&note))
}

/// What a new session on `spec`, a "chat" or a "worker", says when the account picked with Use,
/// checked `c`, can't take it [C36, C38]; `to`, the account routing then put it on, if not that
/// login. A linked profile must be usable. A managed account can
/// fall back to the computer's login while it is signed in [D2065], with a note in the thread.
pub(crate) fn fell_back(
    data: &Path,
    spec: &Spec,
    c: Option<&Value>,
    what: &str,
    to: Option<&str>,
) -> Result<Option<String>, String> {
    let v = load(data);
    let id = v["use"][&spec.backend].as_str().unwrap_or("");
    let a = match agent(&spec.backend) {
        Ok(a) if spec.starts_on.is_none() => a,
        _ => return Ok(None),
    };
    let removed = !v["logins_off"][a.name()].is_null();
    if id.is_empty() {
        return match login_ok(data, a) || to.is_some() {
            true => Ok(None),
            false if removed => Err(no_account(a, what)),
            false => Err(format!(
                "This computer's login ({}) is signed out. Sign in to start this {what}.",
                a.label()
            )),
        };
    }
    let why = match c.map(|c| &c["signed_in"]) {
        Some(Value::Bool(true)) => "can't be used for chats",
        Some(Value::Bool(false)) => "is signed out",
        _ => "couldn't be checked",
    };
    // Half hidden, as every app shows an email [D135].
    let name = crate::out::mask_emails(&switching::label(data, &v, a, id));
    if c.is_some_and(|c| c["profile_unavailable"] == true) {
        return Err(format!(
            "{name}'s linked profile folder is unavailable. Restore the folder or choose another account."
        ));
    }
    if brigadier_core::account::external_home(data, id).is_some() {
        return Err(format!(
            "The linked profile {name} {why}. Sign in from your terminal or choose another account."
        ));
    }
    let own_ok = login_ok(data, a);
    match (own_ok, to) {
        (false, None) if removed => Err(format!(
            "{name} {why}, and {} has no other account. Add one in Providers to start this {what}.",
            a.label()
        )),
        (false, None) => Err(format!(
            "{name} {why}, and this computer's login is signed out. Sign in to start this {what}."
        )),
        (true, None) => Ok(Some(format!(
            "{name} {why}, so this {what} started on this computer's login."
        ))),
        (_, Some(to)) => {
            let model = spec.model.as_deref().unwrap_or("");
            let full = own_ok && crate::routing::room(data, &v, a.name(), "", model, 0).is_err();
            let to = crate::out::mask_emails(&switching::label(data, &v, a, to));
            Ok(Some(match full {
                true => {
                    let until = until(data, &v, a.name(), "", model);
                    format!(
                        "{name} {why}, and this computer's login is full{until}, so this {what} started on {to}."
                    )
                }
                false => format!("{name} {why}, so this {what} started on {to}."),
            }))
        }
    }
}

/// Whether the computer's login of `a` may run work [C36, D2065]: Providers shows it only while a
/// check finds it signed in, so one not known signed in is checked now (as a worker's pick does);
/// a check that failed isn't taken as signed out, nor as signed in. An agent that keeps one login isn't held to it:
/// OpenCode's free models run with no sign-in (proposed).
pub(crate) fn login_ok(data: &Path, a: &dyn Adapter) -> bool {
    let last = usage::usable(data, a.name(), "");
    if a.accounts().is_none() {
        return true;
    }
    // Removed from Brigadier: never checked, never run on [#1056].
    if brigadier_core::account::login_off(data, a.name()) {
        return false;
    }
    if last == Some(true) {
        return true;
    }
    let home = adapters::home_path("").display().to_string();
    // A check with no answer keeps the last one: signed out stays so until a check says otherwise.
    match check(a, data, "", &home)["signed_in"].as_bool() {
        Some(signed_in) => signed_in,
        None => last != Some(false),
    }
}

/// The thread's one note of why, once its host is up; the chat starts without it if it fails.
pub(crate) fn tell(data: &Path, id: &str, why: Option<String>) {
    let _ = told(data, id, why.as_deref(), "start");
}

/// The same note by its id `key`, drawn once however often it's written: a worker's start made
/// again after a restart writes it again [C38].
pub(crate) fn told(data: &Path, id: &str, why: Option<&str>, key: &str) -> std::io::Result<()> {
    let Some(text) = why else {
        return Ok(());
    };
    let note = json!({"event": "account", "text": text, "id": key});
    crate::owner::call(data, id, json!({"op": "note", "data": note})).map(drop)
}

/// What Home's agent check and test prompt run as: the account new chats start on now, its Use
/// pick or login placed as routing places it, as the picker names it (`accounts list`'s `now`)
/// [D182, D2082], using kept account state with no redundant pre-check CLI spawn.
pub(crate) fn check_as_cached(data: &Path, a: &dyn Adapter, cwd: &Path) -> (String, Spec) {
    let v = load(data);
    let base = base(data, &v, a.name());
    let id = crate::routing::starts_on(data, a, "", &base, "", false, &|_| true);
    let cwd_str = cwd.display().to_string();
    if !id.is_empty() && super::link::unavailable(data, a.name(), &id).is_none() {
        return (id.clone(), on_account(a, data, &id, &cwd_str));
    }
    (
        String::new(),
        Spec {
            cwd: cwd_str,
            ..Default::default()
        },
    )
}

/// The check kept for `a` on `account` in `cwd`; unpicked, the one of the account new chats start
/// on now: one made before routing moved them is another account's list, kept only while that
/// account has none of its own [D182].
pub(crate) fn kept(
    data: &Path,
    a: &dyn Adapter,
    account: Option<&str>,
    cwd: &Path,
) -> Option<Value> {
    let kept = |id: Option<&str>| brigadier_core::checked::kept_on(data, a.name(), id, cwd);
    let last = kept(account);
    let now = match account {
        Some(_) => return last,
        None => check_as_cached(data, a, cwd).0,
    };
    match last
        .as_ref()
        .is_some_and(|c| c["account"].as_str().is_some_and(|x| x != now))
    {
        true => kept(Some(&now)).or_else(|| {
            last.map(|mut c| {
                c["account"] = now.into();
                c
            })
        }),
        false => last,
    }
}
