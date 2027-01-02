//! The session's own home for Codex, which reads its home's AGENTS.md whatever its settings say.

use crate::Run;
use std::path::Path;

/// With "Your rules" off, a home of the session's own in `env`: all of the user's by link but the
/// AGENTS.md no setting turns off (codex-rs `load_global_instructions`), so its login, history and
/// settings stay the user's. Not where the login is in a keyring, which is keyed by the home's own
/// path, nor on a Windows that makes no symlinks (`link`).
pub(super) fn own(spec: &Run, env: &mut Vec<(String, String)>) -> std::io::Result<()> {
    let real = super::cli_home(spec, ".codex", "");
    let config = std::fs::read_to_string(real.join("config.toml")).unwrap_or_default();
    let config: toml_edit::DocumentMut = config.parse().unwrap_or_default();
    let store = config
        .get("cli_auth_credentials_store")
        .and_then(|s| s.as_str());
    let global = super::control::global_rules(&|f| real.join(f));
    if crate::writer::switch("global_rules")
        || global.is_none()
        || store.is_some_and(|s| s != "file")
    {
        return Ok(());
    }
    let home = crate::os::unindex(&spec.dir, "codex-home");
    std::fs::create_dir_all(&home)?;
    // What the user's home had and hasn't now goes: a login signed out of, or another account's.
    for e in std::fs::read_dir(&home)?.flatten() {
        if e.path().is_symlink() {
            // Windows removes a link to a folder as a folder.
            std::fs::remove_file(e.path())
                .or_else(|err| std::fs::remove_dir(e.path()).map_err(|_| err))?;
        }
    }
    // What it would start here for the first time, and lose with the session.
    let memories = crate::adapters::memory(spec).then_some("memories");
    // Its Windows sandbox's setup, which asks for an administrator (codex-rs windows-sandbox-rs).
    let sandbox = [".sandbox", ".sandbox-bin", ".sandbox-secrets"];
    // `rules` too: made here instead, it would hide every rule the user adds later.
    for kept in ["sessions", "archived_sessions", "rules"]
        .into_iter()
        .chain(memories)
        .chain(sandbox.into_iter().filter(|_| cfg!(windows)))
    {
        std::fs::create_dir_all(real.join(kept))?;
    }
    for e in std::fs::read_dir(&real)?.flatten() {
        if e.file_name() != "AGENTS.md" && e.file_name() != "AGENTS.override.md" {
            link(&e.path(), &home.join(e.file_name()))?;
        }
    }
    crate::adapters::setup::set_env(env, "CODEX_HOME", &home.display().to_string());
    if !env.iter().any(|(k, _)| k == "CODEX_SQLITE_HOME") {
        env.push(("CODEX_SQLITE_HOME".into(), real.display().to_string()));
    }
    Ok(())
}

#[cfg(unix)]
fn link(from: &Path, to: &Path) -> std::io::Result<()> {
    crate::adapters::files::link(from, to, 0)
}

/// Symlinks, which Windows makes only with Developer Mode or for an administrator: Codex refuses a
/// login that is a hard link, but follows a symlink, and saves to what it leads to (codex-rs login
/// storage_file.rs `resolve_auth_file`). Never a copy, whose refreshed login would drift apart.
#[cfg(windows)]
fn link(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::fs::{symlink_dir, symlink_file};
    if to.symlink_metadata().is_ok() {
        return Ok(());
    }
    match from.is_dir() {
        true => symlink_dir(from, to),
        false => symlink_file(from, to),
    }
}
