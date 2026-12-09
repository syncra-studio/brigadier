//! Fetches an external integration from a GitHub repo (`owner/repo`) into a temporary staging
//! folder, reusing the same trust boundary as Browse's skill fetch: one pinned commit SHA, no
//! symlinks or submodules, size and file caps.

use brigadier_core::adapters::setup;
use serde_json::Value;
use std::fs;
use std::io;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

const MAX_BYTES: u64 = 10 << 20;
const MAX_FILES: usize = 200;

fn refuse(why: &str) -> io::Error {
    io::Error::other(why.to_string())
}

fn enc(s: &str) -> String {
    let keep = |b: u8| b.is_ascii_alphanumeric() || b"-._~".contains(&b);
    s.bytes()
        .map(|b| match keep(b) {
            true => (b as char).to_string(),
            false => format!("%{b:02X}"),
        })
        .collect()
}

fn get(url: &str, max: u64, secs: u64) -> Result<Vec<u8>, String> {
    let mut c = Command::new(brigadier_frames::curl());
    c.args([
        "-sSfL",
        "--max-time",
        &secs.to_string(),
        "--max-filesize",
        &max.to_string(),
    ])
    .args(["--", url]);
    let out = setup::run(&mut c, secs + 5)?;
    match out.status.success() {
        true => Ok(out.stdout),
        false => Err(String::from_utf8_lossy(&out.stderr).trim().to_string()),
    }
}

fn valid_repo(source: &str) -> bool {
    let part = |p: &str| {
        !p.is_empty()
            && !p.starts_with('.')
            && p.chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
    };
    matches!(source.split_once('/'), Some((o, r)) if part(o) && part(r) && !r.contains('/'))
}

/// Fetches `owner/repo` at HEAD into `<data>/mods/.incoming-<pid>/` and returns that directory.
pub(super) fn from_github(data: &Path, source: &str) -> io::Result<PathBuf> {
    let source = source
        .trim()
        .trim_start_matches("https://github.com/")
        .trim_end_matches('/');
    if !valid_repo(source) {
        return Err(refuse("Enter a GitHub repo as owner/repo."));
    }
    let gone = || {
        refuse(&format!(
            "Couldn't reach GitHub for {source}. Check the repo name and your connection."
        ))
    };
    let api = |path: &str| -> io::Result<Value> {
        let bytes = get(
            &format!("https://api.github.com/repos/{source}/{path}"),
            32 << 20,
            20,
        );
        serde_json::from_slice(&bytes.map_err(|_| gone())?).map_err(|_| gone())
    };
    let commit = api("commits/HEAD")?;
    let sha = commit["sha"].as_str().unwrap_or("");
    if sha.len() != 40 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(gone());
    }
    let all = api(&format!("git/trees/{sha}?recursive=1"))?["tree"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let has_manifest = all
        .iter()
        .any(|e| e["type"] == "blob" && e["path"] == "mod.json");
    if !has_manifest {
        return Err(refuse(&format!("{source} has no mod.json at its root.")));
    }
    let files: Vec<&Value> = all
        .iter()
        .filter(|e| {
            e["type"] != "tree"
                && !e["path"]
                    .as_str()
                    .is_some_and(|p| p.starts_with(".git/") || p == "state.json")
        })
        .collect();
    let size: u64 = files.iter().filter_map(|e| e["size"].as_u64()).sum();
    let big = || refuse("That integration is larger than Brigadier allows (10 MB, 200 files).");
    if files.len() > MAX_FILES || size > MAX_BYTES {
        return Err(big());
    }
    let to = brigadier_core::mods::dir(data).join(format!(".incoming-{}", std::process::id()));
    let _ = fs::remove_dir_all(&to);
    fs::create_dir_all(&to)?;
    let mut left = MAX_BYTES;
    for e in files {
        let rel = e["path"].as_str().unwrap_or("");
        let safe = rel
            .split('/')
            .all(|p| !p.is_empty() && p != "." && p != ".." && !p.contains('\\'));
        if e["type"] != "blob" || e["mode"] == "120000" || !safe {
            let _ = fs::remove_dir_all(&to);
            return Err(refuse(
                "Integrations can't contain symbolic links or unsafe paths.",
            ));
        }
        let encoded = rel.split('/').map(enc).collect::<Vec<_>>().join("/");
        let bytes = get(
            &format!("https://raw.githubusercontent.com/{source}/{sha}/{encoded}"),
            left,
            20,
        )
        .map_err(|_| {
            let _ = fs::remove_dir_all(&to);
            gone()
        })?;
        left = left.checked_sub(bytes.len() as u64).ok_or_else(|| {
            let _ = fs::remove_dir_all(&to);
            big()
        })?;
        let file = to.join(rel);
        fs::create_dir_all(file.parent().unwrap_or(&to))?;
        fs::write(&file, bytes)?;
        #[cfg(unix)]
        if e["mode"] == "100755" {
            fs::set_permissions(&file, fs::Permissions::from_mode(0o755))?;
        }
    }
    Ok(to)
}
