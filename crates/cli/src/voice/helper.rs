//! Helper binary download & verification for the Voice integration (`brigadier-voice`), pinned by
//! `voice.json` in packaged builds and resolved beside `current_exe()` in dev builds.

use crate::download;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::{fs, io};

const HELPER_NAME: &str = "Brigadier Voice";
const HELPER_ID: &str = "sh.brigadier.voice";
const HELPER_APP: &str = if cfg!(target_os = "macos") {
    "Brigadier Voice.app"
} else {
    "Brigadier Voice"
};

#[derive(Clone)]
pub(super) struct Pin {
    pub url: String,
    pub sha256: String,
    pub seal: String,
    pub size: u64,
}

pub(super) fn pin() -> Option<Pin> {
    let me = fs::canonicalize(std::env::current_exe().ok()?).ok()?;
    let m: Value = serde_json::from_slice(&fs::read(me.with_file_name("voice.json")).ok()?).ok()?;
    let hex = |s: &str, n: usize| s.len() == n && s.bytes().all(|b| b.is_ascii_hexdigit());
    let sha256 = m["sha256"].as_str()?.to_ascii_lowercase();
    let mac = cfg!(target_os = "macos");
    let seal = m[if mac { "cdhash" } else { "exe" }]
        .as_str()?
        .to_ascii_lowercase();
    if !hex(&sha256, 64) || !hex(&seal, if mac { 40 } else { 64 }) {
        return None;
    }
    Some(Pin {
        url: m["url"].as_str()?.into(),
        sha256,
        seal,
        size: m["size"].as_u64().filter(|s| *s > 0)?,
    })
}

pub(super) fn app_dir(root: &Path, sha: &str) -> PathBuf {
    root.join("helper").join(sha).join(HELPER_APP)
}

pub(super) fn exe(app: &Path) -> PathBuf {
    match cfg!(target_os = "macos") {
        true => app.join("Contents/MacOS/brigadier-voice"),
        false => app.join(format!("brigadier-voice{}", std::env::consts::EXE_SUFFIX)),
    }
}

pub(super) fn ready(root: &Path) -> bool {
    pin().is_none_or(|m| app_dir(root, &m.sha256).is_dir())
}

pub(super) fn sweep(root: &Path) {
    if let Some(m) = pin() {
        download::sweep(&root.join("helper"), &m.sha256);
    }
}

fn sealed(app: &Path, m: &Pin) -> bool {
    if cfg!(target_os = "macos") {
        return download::signed(app, HELPER_ID, &m.seal);
    }
    let path = exe(app);
    let plain = fs::symlink_metadata(&path).is_ok_and(|e| e.is_file());
    plain && fs::read(&path).is_ok_and(|b| sha256_hex(&b) == m.seal)
}

pub(super) fn fetch(root: &Path, offline: &str, mismatch: &str) -> Result<(), String> {
    let Some(m) = pin() else {
        return Ok(());
    };
    let app = app_dir(root, &m.sha256);
    if app.is_dir() && sealed(&app, &m) {
        return Ok(());
    }
    let base = root.join("helper");
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let part = base.join(format!(".part-{}", std::process::id()));
    let stage = base.join(format!(".stage-{}", std::process::id()));
    let no_space = format!(
        "Not enough disk space to download {HELPER_NAME}: it needs {} MB free.",
        (m.size * 4).div_ceil(1_000_000)
    );
    let z = download::Zip {
        name: HELPER_NAME,
        url: &m.url,
        size: m.size,
        sha256: &m.sha256,
        offline,
        mismatch,
        no_space: &no_space,
    };
    let done = (|| -> Result<(), String> {
        download::zip(&z, &part, &|_| {})?;
        fs::create_dir_all(&stage).map_err(|e| e.to_string())?;
        let out = match std::env::consts::OS {
            "macos" => Command::new("/usr/bin/ditto")
                .args(["-x", "-k"])
                .arg(&part)
                .arg(&stage)
                .output(),
            _ => brigadier_frames::spawn::windowless("tar")
                .arg("-xf")
                .arg(&part)
                .arg("-C")
                .arg(&stage)
                .output(),
        };
        if !out.is_ok_and(|o| o.status.success()) {
            return Err(format!("Couldn't unpack {HELPER_NAME}. Try again."));
        }
        if !sealed(&stage.join(HELPER_APP), &m) {
            return Err(mismatch.into());
        }
        let dest = base.join(&m.sha256);
        let _ = fs::remove_dir_all(&dest);
        fs::rename(&stage, &dest).map_err(|e| e.to_string())
    })();
    let _ = fs::remove_file(&part);
    let _ = fs::remove_dir_all(&stage);
    if done.is_ok() {
        download::sweep(&base, &m.sha256);
    }
    done
}

pub(super) fn resolve(root: &Path) -> io::Result<PathBuf> {
    if let Some(m) = pin() {
        let app = app_dir(root, &m.sha256);
        if app.is_dir() && sealed(&app, &m) {
            return Ok(exe(&app));
        }
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "The voice helper isn't installed yet.",
        ));
    }
    let path = std::env::current_exe()?
        .with_file_name("brigadier-voice")
        .with_extension(std::env::consts::EXE_EXTENSION);
    if path.is_file() {
        return Ok(path);
    }
    Err(io::Error::other(
        "Couldn't find brigadier-voice beside brigadier.",
    ))
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
