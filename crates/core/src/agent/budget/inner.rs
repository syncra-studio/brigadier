//! Resolves the effective inner Cargo `rustc-wrapper` (environment override or Cargo TOML
//! `build.rustc-wrapper`) so Brigadier's outer wrapper never silently skips a configured wrapper
//! such as `sccache` or a project compiler shim.

use super::{INNER_WRAPPER, is_brigadier_wrapper};
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use toml_edit::{DocumentMut, Item};

/// Effective inner wrapper in Cargo's precedence order:
/// 1. `BRIGADIER_RUSTC_INNER` (captured from a caller's `RUSTC_WRAPPER` / `CARGO_BUILD_RUSTC_WRAPPER`,
///    including explicit empty string `""` meaning "no wrapper"),
/// 2. `CARGO_BUILD_RUSTC_WRAPPER` set in the current environment,
/// 3. `build.rustc-wrapper` in `.cargo/config.toml` / `.cargo/config` walking up from cwd, then
///    `$CARGO_HOME` (`$HOME/.cargo`).
pub(super) fn resolve() -> Option<OsString> {
    if let Some(v) = std::env::var_os(INNER_WRAPPER) {
        return (!v.is_empty() && !is_brigadier_wrapper(&v.to_string_lossy())).then_some(v);
    }
    if let Some(v) = std::env::var_os("CARGO_BUILD_RUSTC_WRAPPER") {
        return (!v.is_empty() && !is_brigadier_wrapper(&v.to_string_lossy())).then_some(v);
    }
    cargo_toml_wrapper()
}

fn cargo_toml_wrapper() -> Option<OsString> {
    let mut dirs = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        for ancestor in cwd.ancestors() {
            dirs.push(ancestor.join(".cargo"));
        }
    }
    let cargo_home = std::env::var_os("CARGO_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".cargo")));
    if let Some(home) = cargo_home
        && !dirs.iter().any(|d| d == &home)
    {
        dirs.push(home);
    }
    for cfg_dir in dirs {
        let Ok(text) = fs::read_to_string(cfg_dir.join("config.toml"))
            .or_else(|_| fs::read_to_string(cfg_dir.join("config")))
        else {
            continue;
        };
        if let Some(raw) = parse_rustc_wrapper(&text) {
            if raw.is_empty() || is_brigadier_wrapper(&raw) {
                return None;
            }
            return Some(resolve_config_program(&cfg_dir, &raw));
        }
    }
    None
}

fn parse_rustc_wrapper(text: &str) -> Option<String> {
    if !text.contains("rustc-wrapper") {
        return None;
    }
    let doc = text.parse::<DocumentMut>().ok()?;
    let build = doc.as_table().get("build").and_then(Item::as_table_like)?;
    build
        .get("rustc-wrapper")
        .and_then(Item::as_value)
        .and_then(toml_edit::Value::as_str)
        .map(str::to_owned)
}

fn resolve_config_program(cfg_dir: &Path, raw: &str) -> OsString {
    if !raw.contains('/') || Path::new(raw).is_absolute() {
        return OsString::from(raw);
    }
    let base = match cfg_dir.file_name().and_then(|n| n.to_str()) == Some(".cargo") {
        true => cfg_dir.parent().unwrap_or(cfg_dir),
        false => cfg_dir,
    };
    base.join(raw).into_os_string()
}
