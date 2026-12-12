//! A project's settings [D171]: what `set` changes, checked in full before any is saved.

use super::{
    Project, change, clean, err, find, icon, list, locked, repo, save_picks, sessions, taken,
};
use serde_json::Value;
use std::path::Path;
use std::{fs, io};

/// Proposed: a day.
const MAX_MINUTES: u64 = 24 * 60;

/// What `set` changes; None leaves a field as it is.
#[derive(Default)]
pub struct Change {
    pub branch_prefix: Option<String>,
    pub name: Option<String>,
    pub folder: Option<String>,
    pub trusted: Option<Option<bool>>,
    pub setup: Option<String>,
    pub background: Option<String>,
    /// 1 to `MAX_MINUTES`.
    pub setup_minutes: Option<u64>,
    pub include: Option<Vec<String>>,
    /// `Some(None)`: found again.
    pub github_account: Option<Option<String>>,
    /// Some(None) clears the project's default.
    pub default_agent: Option<Option<(String, Option<String>)>>,
    /// The default agent's model and effort; Some(None) clears them, as a new default agent does.
    pub default_model: Option<Option<(String, Option<String>)>>,
    /// "worktree", "local" or "existing", the last always with its worktree; None keeps it.
    pub work_in: Option<(String, Option<String>)>,
    /// `Some(None)`: the default one.
    pub browser_profile: Option<Option<String>>,
    pub pinned: Option<Option<u64>>,
    pub out_of_sidebar: Option<bool>,
    /// `""`, `emoji:<it>` or `image:<path>`, whose file is copied in (icon.rs); `tag:<n>` sets the
    /// colour, keeping the icon.
    pub icon: Option<String>,
}

/// Changes a project's settings [D171]. A new folder resets its trust, so it's asked again, and its
/// GitHub account, found again, and is
/// refused while the project has sessions (proposed), so trust never moves under them [D166].
/// Every trust change goes through here; its caller then syncs the CLIs' own entries (1i).
pub fn set(data: &Path, id: &str, new: Change) -> io::Result<Project> {
    let name = new.name.as_deref().map(clean).transpose()?;
    if let Some(prefix) = &new.branch_prefix {
        crate::worktrees::names::check_prefix(prefix)?;
    }
    let bad = |c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if let Some(Some(login)) = &new.github_account
        && (login.starts_with('-') || login.contains(bad))
    {
        return err(format!("\"{login}\" isn't a GitHub login."));
    }
    if new
        .setup_minutes
        .is_some_and(|m| !(1..=MAX_MINUTES).contains(&m))
    {
        return err(format!("A time limit is 1 to {MAX_MINUTES} minutes."));
    }
    if let Some((place, worktree)) = &new.work_in {
        let path = worktree.as_deref().map(Path::new);
        if !matches!(place.as_str(), "worktree" | "local" | "existing")
            || path.is_some_and(|p| place != "existing" || !p.is_absolute())
        {
            return err(format!("\"{place}\" isn't where a chat can work."));
        }
        // Never a default that can't send: Existing worktree names the one to work in.
        if place == "existing" && path.is_none() {
            return err("Pick the worktree new chats here work in.".into());
        }
    }
    let folder = new
        .folder
        .map(|f| repo(data, &f).map(|(f, _)| f))
        .transpose()?;
    let include = new
        .include
        .map(|paths| {
            paths
                .iter()
                .map(|p| path(p))
                .collect::<io::Result<Vec<_>>>()
        })
        .transpose()?;
    let count = folder
        .as_ref()
        .map_or(Ok(0), |_| sessions(data, id).map(|s| s.len()))?;
    // Last, as an image is copied in (into a project that exists): dropped should the save fail.
    let (icon, copied) = match &new.icon {
        Some(value) => super::get(data, id)
            .and_then(|_| icon::checked(data, id, value))
            .map(|(icon, copied)| (Some(icon), copied))?,
        None => (None, None),
    };
    let colour = icon.as_ref().and_then(|i| icon::tag(i.as_deref()?));
    let icon = icon.filter(|_| colour.is_none());
    let done = change(data, |list| {
        let now = find(list, id)?.folder.clone();
        if let Some(folder) = folder.filter(|f| Path::new(&now) != f) {
            taken(list, &folder)?;
            let p = find(list, id)?;
            if count > 0 {
                let sessions = if count == 1 { "session" } else { "sessions" };
                return err(format!(
                    "\"{}\" has {count} {sessions}, so its folder can't change.",
                    p.name
                ));
            }
            p.folder = folder.display().to_string();
            p.kind = crate::folder::kind(&folder);
            p.github_account = None;
            p.default_agent = None;
            p.default_account = None;
            (p.default_model, p.default_effort) = (None, None);
            (p.work_in, p.work_in_worktree) = (None, None);
        }
        let p = find(list, id)?;
        if let Some(prefix) = new.branch_prefix {
            p.branch_prefix = Some(prefix);
        }
        if let Some(name) = name {
            p.name = name;
        }
        if let Some(trusted) = new.trusted {
            p.trusted = trusted;
        }
        if let Some(setup) = new.setup {
            p.setup = setup;
        }
        if let Some(background) = new.background {
            p.background = background;
        }
        if let Some(minutes) = new.setup_minutes {
            p.setup_minutes = Some(minutes);
        }
        if let Some(include) = include {
            p.include = include;
        }
        if let Some(account) = new.github_account {
            p.github_account = account;
        }
        if let Some(default) = new.default_agent {
            let (agent, account) = default.map_or((None, None), |(a, id)| (Some(a), id));
            (p.default_agent, p.default_account) = (agent, account);
            if new.default_model.is_none() {
                (p.default_model, p.default_effort) = (None, None);
            }
        }
        if let Some(default) = new.default_model {
            if default.is_some() && p.default_agent.is_none() {
                return err("Choose the agent of the model new chats here start on.".into());
            }
            (p.default_model, p.default_effort) =
                default.map_or((None, None), |(m, e)| (Some(m), e));
        }
        if let Some((place, worktree)) = new.work_in {
            p.work_in = (place != "worktree").then_some(place);
            // Kept through another place, for when Existing worktree is picked again.
            if worktree.is_some() {
                p.work_in_worktree = worktree;
            }
        }
        if let Some(profile) = new.browser_profile {
            p.browser_profile = profile.or_else(|| default_profile(data));
        }
        if let Some(pinned) = new.pinned {
            p.pinned = pinned;
        }
        if let Some(out) = new.out_of_sidebar {
            p.out_of_sidebar = out;
        }
        if colour.is_some() {
            p.colour = colour;
        }
        let old = icon.map(|icon| std::mem::replace(&mut p.icon, icon));
        Ok((old, p.clone()))
    });
    // The record is written before the image it no longer shows goes: a crash leaves an orphan.
    let saved = done
        .as_ref()
        .ok()
        .map(|(_, (old, _))| old.clone().flatten());
    icon::tidy(data, id, saved, copied);
    done.map(|(_, (_, project))| project)
}

/// One path to copy into worktrees, from the repository's top; never out of it.
fn path(p: &str) -> io::Result<String> {
    let p = p.trim().trim_end_matches('/');
    if p.is_empty() {
        return err("A file to copy can't be empty.".into());
    }
    if p.starts_with('/') || p.starts_with('~') {
        return err(format!("\"{p}\" must be relative to the repository root."));
    }
    if p.split('/').any(|part| part == "..") {
        return err(format!("\"{p}\" must stay inside the repository."));
    }
    Ok(p.into())
}

/// The browser's default profile, from the registry the CLI keeps; None when it can't be read.
pub(super) fn default_profile(data: &Path) -> Option<String> {
    match fs::read(data.join("browser/browser-profiles.json")) {
        Ok(bytes) => {
            let places: Value = serde_json::from_slice(&bytes).ok()?;
            places["defaultId"].as_str().map(String::from)
        }
        Err(e) => (e.kind() == io::ErrorKind::NotFound).then(|| "default".into()),
    }
}

/// Saves the browser's default profile in each project on `from`: none of its own yet (None), or
/// one being deleted.
pub fn to_default_profile(data: &Path, from: Option<&str>) -> io::Result<()> {
    let on = |p: &Project| p.browser_profile.as_deref() == from;
    if !list(data)?.iter().any(on) {
        return Ok(());
    }
    let (_lock, list) = locked(data)?;
    let ids: Vec<&str> = list
        .iter()
        .filter(|p| on(p))
        .map(|p| p.id.as_str())
        .collect();
    if !ids.is_empty()
        && let Some(to) = default_profile(data)
    {
        save_picks(data, &ids, "browser_profile", &to)?;
    }
    Ok(())
}

/// Saves the account found for project `id`, unless one was picked or its folder moved meanwhile.
pub fn found_account(data: &Path, id: &str, folder: &str, login: &str) -> io::Result<()> {
    let (_lock, list) = locked(data)?;
    if list
        .iter()
        .any(|p| p.id == id && p.folder == folder && p.github_account.is_none() && !p.removing)
    {
        save_picks(data, &[id], "github_account", login)?;
    }
    Ok(())
}
