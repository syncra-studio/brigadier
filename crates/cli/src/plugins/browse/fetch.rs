//! Skills copied from a GitHub repo, checked as they come.

use super::{enc, get, incoming, plain, refuse, repo, str};
use serde_json::Value;
use std::fs;
use std::io;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

/// A skill fetched for the library: at most this many bytes and files [D436].
const MAX_BYTES: u64 = 10 << 20;
const MAX_FILES: usize = 200;
/// A whole repo's: at most this many skills.
const MAX_SKILLS: usize = 300;

/// Each skill of `ids`, its folder from `source`'s default branch, into `incoming`: the folder named
/// after it holding a SKILL.md, else the repo's only SKILL.md. Every path is checked, links and
/// submodules refused, its size capped: this is the trust boundary [D436]. One commit and tree for
/// them all, so a catalog entry's skills cost two API requests. No `ids`: all it holds. A link's
/// `at` names the version (`ref`) and the one folder (`path`) to copy instead.
pub(in crate::plugins) fn fetch(
    data: &Path,
    source: &str,
    ids: &[&str],
    at: &Value,
) -> io::Result<Vec<PathBuf>> {
    for id in ids {
        plain(id)?;
    }
    if !repo(source) {
        return Err(refuse("Brigadier copies skills only from a GitHub repo."));
    }
    let gone = || {
        refuse(&format!(
            "Couldn't reach GitHub for {}. Check your connection and try again.",
            if ids.is_empty() {
                source.into()
            } else {
                ids.join(", ")
            }
        ))
    };
    // shortcut: GitHub's API without a token allows 60 requests an hour; two per fetch.
    let api = |path: &str| -> io::Result<Value> {
        let bytes = get(
            &format!("https://api.github.com/repos/{source}/{path}"),
            32 << 20,
            20,
        );
        serde_json::from_slice(&bytes.map_err(|_| gone())?).map_err(|_| gone())
    };
    // One commit for the tree and every file, so what was checked is what's copied.
    let commit = match at["ref"].as_str() {
        Some(r) => api(&format!("commits/{}", enc(r)))
            .map_err(|_| refuse(&format!("Couldn't get {r} of {source} from GitHub.")))?,
        None => api("commits/HEAD")?,
    };
    let sha = str(&commit["sha"]);
    if sha.len() != 40 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(gone());
    }
    let raw = |path: &str, max: u64| {
        let path = (path.split('/')).map(enc).collect::<Vec<_>>().join("/");
        get(
            &format!("https://raw.githubusercontent.com/{source}/{sha}/{path}"),
            max,
            20,
        )
        .map_err(|_| gone())
    };
    let tree = api(&format!("git/trees/{sha}?recursive=1"))?;
    let all = tree["tree"].as_array().cloned().unwrap_or_default();
    let dirs: Vec<&str> = (all.iter())
        .filter_map(|e| str(&e["path"]).strip_suffix("SKILL.md"))
        .filter(|d| d.is_empty() || d.ends_with('/'))
        .collect();
    // With none asked for, every skill the repo holds, each by its folder's name.
    let every: Vec<&str> = (dirs.iter())
        .map(|d| match d.trim_end_matches('/').rsplit('/').next() {
            Some("") | None => source.rsplit('/').next().unwrap_or(source),
            Some(folder) => folder,
        })
        .filter(|name| plain(name).is_ok())
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect();
    // Never a part of them in silence: GitHub cuts a huge repo's tree short too.
    if ids.is_empty() && (tree["truncated"] == true || every.len() > MAX_SKILLS) {
        return Err(refuse(&format!(
            "{source} holds more than the {MAX_SKILLS} skills Brigadier adds at once. Paste the link to one skill's folder instead."
        )));
    }
    let ids = if ids.is_empty() { &every } else { ids };
    if ids.is_empty() {
        return Err(refuse("There are no skills in that repo."));
    }
    let _ = fs::remove_dir_all(incoming(data));
    let one = |id: &str| copy(data, id, source, at["path"].as_str(), &all, &dirs, &raw);
    let (one, mut fetched) = (&one, vec![]);
    // Side by side too: a big repo holds a hundred.
    for some in ids.chunks(8) {
        let got: Vec<io::Result<PathBuf>> = std::thread::scope(|s| {
            let each: Vec<_> = some.iter().map(|id| s.spawn(move || one(id))).collect();
            (each.into_iter())
                .map(|t| {
                    t.join()
                        .unwrap_or_else(|_| Err(io::Error::other("A copy failed.")))
                })
                .collect()
        });
        for each in got {
            fetched.push(each?);
        }
    }
    Ok(fetched)
}

/// One skill's folder of the fetched tree, into `incoming`.
fn copy(
    data: &Path,
    id: &str,
    source: &str,
    path: Option<&str>,
    all: &[Value],
    dirs: &[&str],
    raw: &(dyn Fn(&str, u64) -> io::Result<Vec<u8>> + Sync),
) -> io::Result<PathBuf> {
    // The folder named after it, the repo's only skill, else the one whose SKILL.md declares its name.
    let named = (dirs.iter()).find(|d| d.trim_end_matches('/').rsplit('/').next() == Some(id));
    let only = (dirs.len() == 1).then(|| &dirs[0]);
    let declared = || {
        (dirs.iter().take(50)).find(|d| {
            let text = raw(&format!("{d}SKILL.md"), 1 << 20).unwrap_or_default();
            declared(&String::from_utf8_lossy(&text)).as_deref() == Some(id)
        })
    };
    let dir = match path {
        Some(p) => dirs.iter().find(|d| d.trim_end_matches('/') == p),
        None => named.or(only).or_else(declared),
    };
    let dir = dir.ok_or_else(|| refuse(&format!("Couldn't find {id} in {source}.")))?;
    let files: Vec<&Value> = (all.iter())
        .filter(|e| e["type"] != "tree" && str(&e["path"]).starts_with(*dir))
        .collect();
    let size: u64 = files.iter().filter_map(|e| e["size"].as_u64()).sum();
    let big = || {
        refuse(&format!(
            "{id} is larger than Brigadier copies (10 MB, 200 files)."
        ))
    };
    if files.len() > MAX_FILES || size > MAX_BYTES {
        return Err(big());
    }
    let to = incoming(data).join(id);
    fs::create_dir_all(&to)?;
    let mut left = MAX_BYTES;
    for e in &files {
        let safe = (str(&e["path"])[dir.len()..].split('/'))
            .all(|p| !p.is_empty() && p != "." && p != ".." && !p.contains('\\'));
        if e["type"] != "blob" || e["mode"] == "120000" || !safe {
            return Err(refuse(&format!(
                "{id} holds links or paths Brigadier won't copy."
            )));
        }
    }
    // Side by side: one at a time, a big repo took minutes.
    for some in files.chunks(16) {
        let got: Vec<io::Result<Vec<u8>>> = std::thread::scope(|s| {
            let each: Vec<_> = (some.iter())
                .map(|e| s.spawn(move || raw(str(&e["path"]), left)))
                .collect();
            (each.into_iter())
                .map(|t| {
                    t.join()
                        .unwrap_or_else(|_| Err(io::Error::other("A copy failed.")))
                })
                .collect()
        });
        for (e, bytes) in some.iter().zip(got) {
            let bytes = bytes?;
            left = left.checked_sub(bytes.len() as u64).ok_or_else(big)?;
            let file = to.join(&str(&e["path"])[dir.len()..]);
            fs::create_dir_all(file.parent().unwrap_or(&to))?;
            fs::write(&file, bytes)?;
            #[cfg(unix)]
            if e["mode"] == "100755" {
                fs::set_permissions(&file, fs::Permissions::from_mode(0o755))?;
            }
        }
    }
    Ok(to)
}

/// The `name:` a SKILL.md's front matter declares.
fn declared(text: &str) -> Option<String> {
    let front = text.strip_prefix("---")?.split("\n---").next()?;
    let name = front.lines().find_map(|l| l.strip_prefix("name:"))?;
    Some(name.trim().trim_matches(['"', '\'']).to_string())
}
