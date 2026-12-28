use super::{INIT_SECS, destination, err, expand, ran, tool};
use crate::{check_id, projects};
use brigadier_frames::system;
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::Path;

/// Makes a new repository at `dest` and adds it under `id`: the folder, `git init` and an empty
/// first commit, so sessions have a branch to start from. When git can't commit (no name or email
/// set, a signing key that asks), whatever this made goes and the reason comes back. With `here`,
/// `dest` is an existing folder in no repository (Add project's "Not a repository" row).
pub fn init(data: &Path, dest: &str, here: bool, id: &str) -> io::Result<projects::Project> {
    let dir = if here {
        check_id(id).or_else(|_| err(format!("invalid project id {id:?}")))?;
        let dir = expand(dest);
        if !dir.is_dir() || projects::root(&dir).is_some() {
            return err(format!(
                "{} isn't a folder outside a repository",
                dir.display()
            ));
        }
        projects::plain(data, &dir)?;
        dir
    } else {
        destination(data, id, dest, true)?
    };
    let made = !dir.exists();
    fs::create_dir_all(&dir)?;
    let commit = ran(
        tool("git").arg("-C").arg(&dir).args(["init", "--quiet"]),
        INIT_SECS,
    )
    .and_then(|()| match configured(&dir) {
        // Never git's guess from the account and machine name (macOS makes one) [D107].
        false => err(NO_IDENTITY),
        true => ran(
            tool("git").arg("-C").arg(&dir).args([
                "commit",
                "--quiet",
                "--allow-empty",
                "-m",
                "Initial commit",
            ]),
            INIT_SECS,
        ),
    });
    if let Err(e) = commit {
        let _ = if made {
            fs::remove_dir_all(&dir)
        } else {
            fs::remove_dir_all(dir.join(".git"))
        };
        return Err(e);
    }
    projects::add(data, &dir.display().to_string(), Some(id), None)
}

const NO_IDENTITY: &str = "Git needs your name and email before it can make the first commit.";

/// git's `key` as `dir` sees it, from any of its config files; "" when unset.
fn config(dir: &Path, key: &str) -> String {
    let out = system::run(
        tool("git")
            .arg("--git-dir")
            .arg(dir.join(".git"))
            .args(["config", "--get", key]),
        INIT_SECS,
    );
    (out.map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())).unwrap_or_default()
}

/// Whether git can identify both the author and committer without guessing.
fn configured(dir: &Path) -> bool {
    ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]
        .iter()
        .all(|key| {
            ran(
                tool("git").arg("--git-dir").arg(dir.join(".git")).args([
                    "-c",
                    "user.useConfigOnly=true",
                    "var",
                    key,
                ]),
                INIT_SECS,
            )
            .is_ok()
        })
}

/// `projects identity [--to DEST] [--name N --email E]`: git's identity at New project's destination.
/// Unset, it suggests the onboarding name and the GitHub account's private email. With both,
/// they're set for every repository (`git config --global`) on the user's click.
pub fn identity(
    data: &Path,
    dest: Option<&str>,
    name: Option<&str>,
    email: Option<&str>,
) -> io::Result<Value> {
    let own_tmp = dest.is_none();
    let at = match dest {
        Some(d) => expand(d),
        None => {
            static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            std::env::temp_dir().join(format!("brigadier-id-{}-{n}", std::process::id()))
        }
    };
    if !at.is_absolute() {
        return err("Type the full path of the folder to create.");
    }
    if dest.is_some() {
        projects::plain(data, &at)?;
    }
    if let (Some(name), Some(email)) = (name.map(str::trim), email.map(str::trim)) {
        if name.is_empty() || email.is_empty() {
            return err("Enter a name and an email.");
        }
        for (k, v) in [("user.name", name), ("user.email", email)] {
            ran(tool("git").args(["config", "--global", k, v]), INIT_SECS)?;
        }
    }
    // Branch-scoped includes need HEAD; leave no repository or empty folders from this check.
    let missing: Vec<_> = at.ancestors().take_while(|p| !p.exists()).collect();
    let temporary = at
        .join(".git")
        .symlink_metadata()
        .is_err_and(|e| e.kind() == io::ErrorKind::NotFound);
    let created = fs::create_dir_all(&at).and_then(|()| match temporary {
        true => ran(
            tool("git").arg("-C").arg(&at).args(["init", "--quiet"]),
            INIT_SECS,
        ),
        false => Ok(()),
    });
    let set = created.is_ok() && configured(&at);
    let (mut name, mut email) = (config(&at, "user.name"), config(&at, "user.email"));
    if own_tmp {
        let _ = fs::remove_dir_all(&at);
    } else {
        if temporary {
            let _ = fs::remove_dir_all(at.join(".git"));
        }
        for dir in missing {
            let _ = fs::remove_dir(dir);
        }
    }
    created?;
    if !set && name.is_empty() {
        let p: Value = fs::read(data.join("profile.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        name = p["name"].as_str().unwrap_or("").into();
    }
    if !set && email.is_empty() {
        email = crate::host::noreply().unwrap_or_default();
    }
    Ok(json!({"ok": true, "set": set, "name": name, "email": email}))
}
