//! Serializes each agent's model checks and keeps them scoped to the selected accounts.

use super::{check, saved};
use brigadier_core::{
    self as core,
    adapters::{Adapter, setup},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io,
    path::Path,
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

/// How long an agent's check stands for a `--fresh` asked again: one within it reads that check.
const FRESH_FOR: Duration = Duration::from_secs(60);

fn now_ns() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos() as u64
}

/// Each agent's check holds its own lock, so a slow agent never holds up another's models [D201].
/// The lock covers daemon threads and CLI processes, and dies with its holder.
pub(crate) fn agents(
    data: &Path,
    cwd: &Path,
    names: Vec<&'static dyn Adapter>,
    cached: bool,
) -> io::Result<Vec<Value>> {
    agents_for(data, cwd, names, cached, &BTreeMap::new())
}

pub(crate) fn agents_for(
    data: &Path,
    cwd: &Path,
    names: Vec<&'static dyn Adapter>,
    cached: bool,
    chosen: &BTreeMap<String, String>,
) -> io::Result<Vec<Value>> {
    let account = |a: &dyn Adapter| chosen.get(a.name()).map(String::as_str);
    if cached {
        return Ok(names
            .into_iter()
            .map(|a| saved(data, a, cwd, account(a)))
            .collect());
    }
    fs::create_dir_all(data.join("agents"))?;
    setup::refresh_recent(std::time::Duration::from_secs(5));
    thread::scope(|s| {
        let checks: Vec<_> = names
            .iter()
            .map(|a| s.spawn(move || one(data, *a, cwd, account(*a))))
            .collect();
        checks
            .into_iter()
            .map(|t| {
                t.join()
                    .unwrap_or_else(|_| Err(io::Error::other("agent check panicked")))
            })
            .collect()
    })
}

/// Whether each agent's own check in `cwd`, on its chosen account, was made within `FRESH_FOR` and
/// found it ready: one that didn't (not installed, signed out, failed) is always checked again.
pub(crate) fn checked_lately(
    data: &Path,
    cwd: &Path,
    names: &[&'static dyn Adapter],
    chosen: &BTreeMap<String, String>,
) -> bool {
    let now = (SystemTime::now().duration_since(UNIX_EPOCH)).unwrap_or_default();
    names.iter().all(|a| {
        let name = core::checked::name(a.name(), chosen.get(a.name()).map(String::as_str));
        let ready = |c: &Value| {
            c["error"].is_null()
                && c["signed_in"] != false
                && c["account_usable"] != false
                && c["models"].as_array().is_some_and(|m| !m.is_empty())
        };
        let at =
            (core::checked::saved(data, &name, cwd).filter(ready)).and_then(|c| c["at"].as_u64());
        at.is_some_and(|at| now.saturating_sub(Duration::from_millis(at)) < FRESH_FOR)
    })
}

/// One agent's check. A caller that waited reuses the check completed since it arrived; an
/// interrupted one is tried again.
fn one(data: &Path, a: &dyn Adapter, cwd: &Path, account: Option<&str>) -> io::Result<Value> {
    // Its own file, not the lock's: Windows refuses a read of a locked file, even the holder's.
    let done = data.join(format!("agents/check-{}.done", a.name()));
    let before = fs::read(&done).unwrap_or_default();
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(data.join(format!("agents/check-{}.lock", a.name())))?;
    lock.lock()?;
    let completed = fs::read(&done).unwrap_or_default();
    let last: Value = serde_json::from_slice(&completed).unwrap_or_default();
    if completed != before
        && last["cwd"] == cwd.to_str().unwrap_or("")
        && last["account"] == json!(account)
    {
        return Ok(saved(data, a, cwd, account));
    }
    let checked = check(data, a, cwd, account)?;
    // Published only after its cache was saved. A crash leaves waiters free to retry.
    let completed = json!({"cwd": cwd, "account": account, "at": now_ns()});
    core::write_atomic(&done, completed.to_string().as_bytes())?;
    Ok(checked)
}
