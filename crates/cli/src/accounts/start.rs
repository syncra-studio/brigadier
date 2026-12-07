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

/// An account as a row names it [D129, D133]: the name it was given, else the one given to the same
/// login under another home, as Providers' one row for both, else the email its last check read,
/// which each app half hides; none for a login with neither.
pub(crate) fn named(data: &Path, v: &Value, agent: &str, id: &str) -> Option<String> {
    let (u, names) = (usage::load(data), accounts_of(v, agent));
    let given = |same: &dyn Fn(&str) -> bool| {
        (names.iter()).find_map(|(x, n)| (same(x) && !n.is_empty()).then(|| n.clone()))
    };
    given(&|x| x == id)
        .or_else(|| given(&|x| usage::same_login(&u, agent, x, id)))
        .or_else(|| usage::email(&u, agent, id).map(String::from))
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
/// still added and usable, else the computer's login. A session already made never moves.
pub(crate) fn starting(data: &Path, spec: Spec) -> Spec {
    picked(data, spec).0
}

/// `starting` for a commit or feedback writer, which has no thread to tell: Err where a chat on
/// its Use pick wouldn't start, such as a linked profile that's unavailable.
pub(crate) fn writing(data: &Path, spec: Spec) -> Result<Spec, String> {
    let (spec, c) = picked(data, spec);
    fell_back(data, &spec, c.as_ref(), "writer").map(|_| spec)
}

/// The same, with what the check of its Use pick said, where one ran.
pub(crate) fn picked(data: &Path, spec: Spec) -> (Spec, Option<Value>) {
    let v = load(data);
    let id = v["use"][&spec.backend].as_str().unwrap_or("");
    let home = adapters::home_path("").display().to_string();
    let added = !id.is_empty() && accounts_of(&v, &spec.backend).iter().any(|(x, _)| x == id);
    let c = (added.then(|| agent(&spec.backend).ok()).flatten()).map(|a| check(a, data, id, &home));
    // Full, it starts where routing puts work: the one every screen names as in use [D182].
    let base = c.as_ref().filter(|c| usable(c)).map_or("", |_| id);
    let model = spec.model.as_deref().unwrap_or("");
    let now = agent(&spec.backend).map_or(base.into(), |a| {
        crate::routing::starts_on(data, a, model, base, &home, true)
    });
    let starts_on = Some(now).filter(|x| !x.is_empty());
    (Spec { starts_on, ..spec }, c)
}

/// Why a new `what` on `spec` from `picked` isn't on its Use pick, or the login it fell back to:
/// that one is full [D182]. "Work (Claude Code) is full until 15:10, so this chat started on …".
pub(crate) fn moved(data: &Path, spec: &Spec, c: Option<&Value>, what: &str) -> Option<String> {
    let (v, a) = (load(data), agent(&spec.backend).ok()?);
    let base = c
        .filter(|c| usable(c))
        .map_or("", |_| v["use"][a.name()].as_str().unwrap_or(""));
    let now = spec.starts_on.as_deref().unwrap_or("");
    if now == base {
        return None;
    }
    let model = spec.model.as_deref().unwrap_or("");
    let until = match crate::routing::room(data, &v, a.name(), base, model, 0) {
        Err(Some(at)) => format!(" until {}", crate::workers::row::clock(at)),
        _ => String::new(),
    };
    let (from, to) = (
        switching::label(data, &v, a, base),
        switching::label(data, &v, a, now),
    );
    // Half hidden, as every app shows an email [D135].
    let note = format!("{from} is full{until}, so this {what} started on {to}.");
    Some(crate::out::mask_emails(&note))
}

/// What a new session on `spec`, a "chat" or a "worker", says when the account picked with Use,
/// checked `c`, can't take it [C36, C38]. A linked profile must be usable. A managed account can
/// fall back to the computer's login while it is signed in [D2065], with a note in the thread.
pub(crate) fn fell_back(
    data: &Path,
    spec: &Spec,
    c: Option<&Value>,
    what: &str,
) -> Result<Option<String>, String> {
    let v = load(data);
    let id = v["use"][&spec.backend].as_str().unwrap_or("");
    // A usable pick it left, full, is no fallback: `moved` says why.
    let a = match agent(&spec.backend) {
        Ok(a) if spec.starts_on.is_none() && !c.is_some_and(usable) => a,
        _ => return Ok(None),
    };
    if id.is_empty() {
        return match login_ok(data, a) {
            true => Ok(None),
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
    match login_ok(data, a) {
        false => Err(format!(
            "{name} {why}, and this computer's login is signed out. Sign in to start this {what}."
        )),
        true => Ok(Some(format!(
            "{name} {why}, so this {what} started on this computer's login."
        ))),
    }
}

/// Whether the computer's login of `a` may run work [C36, D2065]: Providers shows it only while a
/// check finds it signed in, so one not known signed in is checked now (as a worker's pick does);
/// a check that failed isn't taken as signed out, nor as signed in. An agent that keeps one login isn't held to it:
/// OpenCode's free models run with no sign-in (proposed).
pub(crate) fn login_ok(data: &Path, a: &dyn Adapter) -> bool {
    let last = usage::usable(data, a.name(), "");
    if a.accounts().is_none() || last == Some(true) {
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

/// What Home's agent check runs as: the account new sessions start on [D2082], so the models offered
/// are the ones a session there gets; the computer's login ("") otherwise.
pub(crate) fn check_as(data: &Path, a: &dyn Adapter, cwd: &Path) -> (String, Spec) {
    let spec = Spec {
        backend: a.name().into(),
        ..Default::default()
    };
    match starting(data, spec).starts_on {
        Some(id) => (
            id.clone(),
            on_account(a, data, &id, &cwd.display().to_string()),
        ),
        None => (String::new(), Spec::default()),
    }
}
