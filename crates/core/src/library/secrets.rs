//! Brigadier's one secret item [D2043, D416]: a JSON object keyed by library item key, each value an
//! object (`{"env": {..}}`, 4.13's `oauth`), kept where each system keeps a user's secrets. Only the
//! daemon calls it.

#[cfg(unix)]
use std::io::{self, Write};
use std::path::Path;
use std::sync::Mutex;

#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
pub use mac::*;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::*;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::*;

/// One read-modify-write at a time in this process.
static LOCK: Mutex<()> = Mutex::new(());

/// An instance on another data folder without BRIGADIER_KEYCHAIN: it never reaches the user's own
/// store, so it can't put up a prompt there [D449]. It reads no secrets and can't write one.
pub fn walled() -> bool {
    std::env::var_os("BRIGADIER_KEYCHAIN").is_none()
        && std::env::var_os("BRIGADIER_DATA")
            .is_some_and(|d| Path::new(&d) != crate::default_data_dir())
}

/// A hidden instance's throwaway store, a file of mode 0600, never on the default data folder [D416].
/// Never a macOS keychain: each rebuilt copy is a new app to it, so macOS asked the user for a
/// password at every rebuild. An older `brigadier preview` still names one: its file goes beside it.
#[cfg(unix)]
fn throwaway() -> Option<std::path::PathBuf> {
    let file = std::env::var_os("BRIGADIER_DATA").and(std::env::var_os("BRIGADIER_KEYCHAIN"))?;
    Some(Path::new(&file).with_extension("secrets"))
}

#[cfg(unix)]
fn read_file(file: &Path) -> io::Result<Option<Vec<u8>>> {
    match std::fs::read(file) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        read => read.map(Some),
    }
}

/// None deletes the file.
#[cfg(unix)]
fn write_file(file: &Path, bytes: Option<&[u8]>) -> io::Result<()> {
    use std::os::unix::fs::OpenOptionsExt;
    let Some(b) = bytes else {
        return std::fs::remove_file(file).or_else(|e| match e.kind() {
            io::ErrorKind::NotFound => Ok(()),
            _ => Err(e),
        });
    };
    (std::fs::OpenOptions::new().write(true).create(true))
        .truncate(true)
        .mode(0o600)
        .open(file)
        .and_then(|mut f| f.write_all(b))
}
