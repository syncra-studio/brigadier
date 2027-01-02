//! The session's own home for Codex, which reads its home's AGENTS.md whatever its settings say.

use crate::Run;

/// With "Your rules" off, a home of the session's own in `env`: all of the user's by link but the
/// AGENTS.md no setting turns off (codex-rs `load_global_instructions`), so its login, history and
/// settings stay the user's. Not on Windows, where Codex refuses a login that is a hard link, nor
/// where the login is in a keyring, which is keyed by the home's own path.
pub(super) fn own(spec: &Run, env: &mut Vec<(String, String)>) -> std::io::Result<()> {
    let real = super::cli_home(spec, ".codex", "");
    let config = std::fs::read_to_string(real.join("config.toml")).unwrap_or_default();
    let config: toml_edit::DocumentMut = config.parse().unwrap_or_default();
    let store = config
        .get("cli_auth_credentials_store")
        .and_then(|s| s.as_str());
    let global = super::control::global_rules(&|f| real.join(f));
    if cfg!(windows)
        || crate::writer::switch("global_rules")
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
            std::fs::remove_file(e.path())?;
        }
    }
    // What it would start here for the first time, and lose with the session.
    let memories = crate::adapters::memory(spec).then_some("memories");
    for kept in ["sessions", "archived_sessions"]
        .into_iter()
        .chain(memories)
    {
        std::fs::create_dir_all(real.join(kept))?;
    }
    for e in std::fs::read_dir(&real)?.flatten() {
        if e.file_name() != "AGENTS.md" && e.file_name() != "AGENTS.override.md" {
            crate::adapters::files::link(&e.path(), &home.join(e.file_name()), 0)?;
        }
    }
    crate::adapters::setup::set_env(env, "CODEX_HOME", &home.display().to_string());
    if !env.iter().any(|(k, _)| k == "CODEX_SQLITE_HOME") {
        env.push(("CODEX_SQLITE_HOME".into(), real.display().to_string()));
    }
    Ok(())
}
