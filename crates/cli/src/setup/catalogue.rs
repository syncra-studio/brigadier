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
    time::{SystemTime, UNIX_EPOCH},
};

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
