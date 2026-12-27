//! `mods [list | install <id> | set <id> '<json>' | remove <id> | reveal <id>]`: Brigadier's own
//! extensions (Mockups, Voice, Computer Use, Simulators, Phone Connections).

mod builtin;

pub use brigadier_core::mods::{mockups_on, simulators_on, simulators_ready};

use brigadier_core::mods;
use serde_json::{Value, json};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// One change to installed mods at a time.
static LOCK: Mutex<()> = Mutex::new(());

const GONE: &str = "Brigadier doesn't offer that extension.";

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let arg = |i: usize| args.get(i).map(String::as_str).unwrap_or("");
    let json = |i: usize| {
        serde_json::from_str::<Value>(arg(i)).map_err(|e| io::Error::other(format!("mods: {e}")))
    };
    if arg(1) == "reveal" {
        return reveal(data, arg(2));
    }
    let _one = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    match arg(1) {
        "" | "list" => {}
        "install" => {
            let added = builtin::install(data, arg(2))?;
            let mut page = list(data);
            page["added"] = added.into();
            return Ok(page);
        }
        "set" => builtin::set(data, arg(2), &json(3)?)?,
        "remove" => builtin::remove(data, arg(2))?,
        _ => {
            return Err(io::Error::other(
                "usage: brigadier mods [list | install <id> | set <id> '<json>' | remove <id> | reveal <id>]",
            ));
        }
    }
    Ok(list(data))
}

fn refuse(why: &str) -> io::Error {
    io::Error::other(why.to_string())
}

pub fn list(data: &Path) -> Value {
    let catalog = builtin::catalog(data);
    let installed: Vec<&Value> = catalog.iter().filter(|e| e["installed"] == true).collect();
    json!({"ok": true, "catalog": catalog, "installed": installed})
}

fn reveal(data: &Path, id: &str) -> io::Result<Value> {
    if !builtin::is_builtin(id) {
        return Err(refuse(GONE));
    }
    let dir: PathBuf = match id {
        "computer-use" if data.join("computer").is_dir() => data.join("computer"),
        "simulators" if data.join("simulator").is_dir() => data.join("simulator"),
        "connections" if data.join("remote").is_dir() => data.join("remote"),
        _ => mods::mod_dir(data, id),
    };
    if !dir.is_dir() {
        return Err(refuse("That extension isn't installed."));
    }
    if !crate::reveal(&dir)?.success() {
        return Err(refuse(&format!("Couldn't reveal {}.", dir.display())));
    }
    Ok(json!({"ok": true}))
}
