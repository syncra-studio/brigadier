//! Where a pull request is on its host's own site: what a saved tab or favorite of the view
//! Brigadier once had of one opens now.

use brigadier_core::git::{self, Target, push};
use brigadier_core::host::{self, Repo};
use serde_json::{Value, json};
use std::path::Path;

/// Whether `target` is a valid legacy pull request target (`n`, `owner/name#n`, `host/path#n`, or `list`).
pub(crate) fn valid_target(target: &str) -> bool {
    target == "list" || host::pr_ref(target).is_some()
}

/// The page of `target` as `id`'s tab named it: `n`, `owner/name#n` on the same server or
/// `host/owner/name#n`; `list`, its repository's pull requests. None when nothing says where.
pub(crate) fn link(data: &Path, id: &str, target: &str) -> Option<String> {
    let dir = host::dir(data, id);
    let pr = host::pr_ref(target);
    if pr.is_none() && target != "list" {
        return None;
    }
    if let Some((other, n)) = &pr {
        let page = host::kept_view(&dir, other.as_deref(), *n);
        let kept = host::kept(&dir);
        let row = (kept["prs"].as_array().into_iter().flatten())
            .find(|p| p["number"] == *n && p["repo"].as_str() == other.as_deref());
        let said = page["url"].as_str().or(row.and_then(|p| p["url"].as_str()));
        if let Some(url) = said.filter(|u| u.starts_with("https://") || u.starts_with("http://")) {
            return Some(url.into());
        }
    }
    let (repo, at) = match (host::qualified(target), &pr) {
        (Some((at, _)), _) => (host::repo(&format!("https://{at}")), at),
        (None, Some((Some(other), _))) => {
            let own = own(data, id)?;
            let at = format!("{}/{other}", own.key().split('/').next()?);
            (Some(own), at)
        }
        _ => {
            let own = own(data, id)?;
            let at = own.key();
            (Some(own), at)
        }
    };
    // An unknown server returns None so we never drop the PR number into a bare repository URL.
    let repo = repo?;
    let n = pr.map(|(_, n)| n.to_string()).unwrap_or_default();
    let page = match repo.name() {
        "GitLab" => format!("/-/merge_requests/{n}"),
        "Bitbucket" => format!("/pull-requests/{n}"),
        _ if n.is_empty() => "/pulls".into(),
        _ => format!("/pull/{n}"),
    };
    Some(format!("https://{at}{}", page.trim_end_matches('/')))
}

/// The repository `id`'s checkout pushes to: a session's, else a project's.
fn own(data: &Path, id: &str) -> Option<Repo> {
    let target = match brigadier_core::projects::get(data, id) {
        Ok(_) => Target::Project(id),
        Err(_) => Target::session(id),
    };
    let checkout = git::checkout(data, &target).ok()?;
    let branch = git::sync::branch(&checkout).unwrap_or_default();
    let remote = push::remote(&checkout, &branch).ok()?;
    host::repo(&push::url(&checkout, &remote).ok()?)
}

/// The host name and connected account for a PR link `url` as `id` (a session, project or `@`)
/// knows them, read from local CLI configs and Keychain alone: no network. `extra` may pass
/// `--as <account>` from a live folder's account filter.
pub(crate) fn account(data: &Path, id: &str, url: &str, extra: &[String]) -> Value {
    let preferred = extra
        .iter()
        .position(|a| a == "--as")
        .and_then(|p| extra.get(p + 1))
        .map(String::as_str);
    let at = host::ref_of(url)
        .and_then(|r| host::qualified(&r))
        .map(|(at, _)| at);
    let repo = at
        .as_deref()
        .and_then(|at| host::repo(&format!("https://{at}")))
        .or_else(|| host::repo(url));
    let Some(repo) = repo else {
        return json!({"ok": true, "host": Value::Null, "account": Value::Null});
    };
    let name = repo.name();
    let key = repo.key();
    let server = key.split('/').next().unwrap_or("");
    let logins = match name {
        "GitHub" => host::accounts::logins(&host::accounts::GH, server),
        "GitLab" => host::accounts::logins(&host::accounts::GLAB, server),
        "Bitbucket" => {
            let mut list = if server.eq_ignore_ascii_case("bitbucket.org") {
                host::bitbucket_logins(data)
            } else {
                Vec::new()
            };
            for login in host::accounts::logins(&host::accounts::BKT, server) {
                if !list.iter().any(|x| x.eq_ignore_ascii_case(&login)) {
                    list.push(login);
                }
            }
            list
        }
        _ => Vec::new(),
    };
    let forge = name.to_ascii_lowercase();
    let chosen = preferred
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|one| {
            // Host-qualified `forge:login` (e.g. `github:work`) or plain login matching a signed-in
            // account on this host and server; never speculate when the account isn't present here.
            let login = match one.split_once(':') {
                Some((prefix, rest)) if prefix.eq_ignore_ascii_case(&forge) && !rest.is_empty() => {
                    rest
                }
                Some(_) => return None,
                None => one,
            };
            logins
                .iter()
                .find(|l| l.eq_ignore_ascii_case(login))
                .cloned()
        });
    let project_account = || {
        let at = at.as_deref()?;
        if let Some(own) = host::named(data, id, at).ok().and_then(|pr| pr.account) {
            return Some(own);
        }
        // Match across local projects on both host and path (never path alone); omit if ambiguous.
        let mut found: Option<String> = None;
        for project in brigadier_core::projects::list(data).ok()? {
            let Some(acct) = host::named(data, &project.id, at)
                .ok()
                .and_then(|pr| pr.account)
            else {
                continue;
            };
            match &found {
                None => found = Some(acct),
                Some(prev) if prev.eq_ignore_ascii_case(&acct) => {}
                Some(_) => return None,
            }
        }
        found
    };
    // Only fall back to the local CLI login when there is a single login for this server; with
    // multiple accounts signed in and no folder/project pick, omit the name rather than guess.
    let sole = || (logins.len() == 1).then(|| logins[0].clone());
    let account = chosen.or_else(project_account).or_else(sole);
    json!({"ok": true, "host": name, "account": account})
}
