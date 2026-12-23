//! Unified signed-in forge account discovery and selection for `host @ scopes`, `host @ search`,
//! and project account scoping [D243, D631, D1030].

mod select;

use super::bitbucket_auth::{self, BbAccount, BbAuth};
use super::{Gh, Kind, Repo, accounts, find_cli, token};
use select::{Forge, Selector, parse_selector, single_batch_host, single_query_host};
pub(super) use select::{
    GithubPick, github_login_for, github_pick_host, host_matches_any, host_matches_repos,
    parse_github_pick,
};
pub use select::{is_valid_github_account, login_for_host};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;

pub(super) struct AccountSource {
    pub(super) forge: Forge,
    pub(super) host: String,
    pub(super) login: String,
    pub(super) kind: SourceKind,
}

pub(super) enum SourceKind {
    GitHub { cli: String },
    GitLab,
    BitbucketToken(Box<BbAccount>),
    BitbucketBkt { cli: String },
}

impl AccountSource {
    pub(super) fn key(&self) -> String {
        format!("{}:{}:{}", self.forge.as_str(), self.host, self.login)
    }

    /// Its host, with no repository named.
    pub(super) fn home(&self) -> Repo {
        let kind = match self.forge {
            Forge::GitHub => Kind::GitHub,
            Forge::GitLab => Kind::GitLab,
            Forge::Bitbucket => Kind::Bitbucket,
        };
        Repo {
            kind,
            host: self.host.clone(),
            path: String::new(),
        }
    }

    fn is_picked(&self, pick: Selector<'_>) -> bool {
        match pick {
            Selector::Exact { forge, host, login } => {
                self.forge == forge
                    && self.host.eq_ignore_ascii_case(host)
                    && self.login.eq_ignore_ascii_case(login)
            }
            Selector::ForgeLogin { forge, login } => {
                self.forge == forge && self.login.eq_ignore_ascii_case(login)
            }
            Selector::Bare(login) => self.login.eq_ignore_ascii_case(login),
            Selector::Invalid => false,
        }
    }
}

pub(super) enum ResolvedSource {
    GitHub(Gh, Repo),
    GitHubSignedOut { host: String, login: String },
    GitLab { host: String, login: String },
    Bitbucket(Box<(BbAuth, Option<BbAccount>, String)>),
}

impl ResolvedSource {
    pub(super) fn host(&self) -> &str {
        match self {
            Self::GitHub(_, Repo { host, .. })
            | Self::GitHubSignedOut { host, .. }
            | Self::GitLab { host, .. } => host,
            Self::Bitbucket(bb) => &bb.2,
        }
    }
}

/// The runnable signed-in login on `(forge, host)` matching `selected` (`forge:host:login`,
/// `forge:login`, or bare `login`), or the sole runnable login on `(forge, host)` when `selected`
/// is `None`. Never defaults to the first of several logins or replaces an unavailable selection.
pub fn account_for_host(
    data: &Path,
    forge: &str,
    host: &str,
    selected: Option<&str>,
) -> Option<String> {
    let want_forge = Forge::parse(forge)?;
    let host = host.trim();
    if host.is_empty() {
        return None;
    }
    let want_login = match selected {
        Some(raw) => Some(login_for_host(raw, forge, host)?),
        None => None,
    };
    let mut found = Vec::new();
    push_forge(data, want_forge, Some(host), &mut found);
    match want_login {
        Some(want) => found
            .into_iter()
            .find(|src| src.login.eq_ignore_ascii_case(want))
            .map(|src| src.login),
        None if found.len() == 1 => found.into_iter().next().map(|src| src.login),
        None => None,
    }
}

fn ordered_hosts(mut hosts: Vec<String>, primary: &str) -> Vec<String> {
    if let Some(pos) = hosts.iter().position(|h| h == primary)
        && pos > 0
    {
        let first = hosts.remove(pos);
        hosts.insert(0, first);
    }
    hosts
}

fn has_source(out: &[AccountSource], forge: Forge, host: &str, login: &str) -> bool {
    out.iter().any(|s| {
        s.forge == forge && s.host.eq_ignore_ascii_case(host) && s.login.eq_ignore_ascii_case(login)
    })
}

fn push_forge(data: &Path, forge: Forge, only_host: Option<&str>, out: &mut Vec<AccountSource>) {
    match forge {
        Forge::GitHub => {
            let Some(cli) = find_cli("gh") else {
                return;
            };
            let hosts = match only_host {
                Some(host) => vec![host.to_ascii_lowercase()],
                None => ordered_hosts(accounts::hosts(&accounts::GH), super::github::HOST),
            };
            for host in hosts {
                for login in accounts::logins(&accounts::GH, &host) {
                    if !has_source(out, Forge::GitHub, &host, &login) {
                        out.push(AccountSource {
                            forge: Forge::GitHub,
                            host: host.clone(),
                            login,
                            kind: SourceKind::GitHub { cli: cli.clone() },
                        });
                    }
                }
            }
        }
        Forge::GitLab => {
            // `glab api --hostname <host>` authenticates as that host's single active account.
            if find_cli("glab").is_none() {
                return;
            }
            let hosts = match only_host {
                Some(host) => vec![host.to_ascii_lowercase()],
                None => ordered_hosts(accounts::hosts(&accounts::GLAB), "gitlab.com"),
            };
            for host in hosts {
                if let Some(login) = accounts::logins(&accounts::GLAB, &host).into_iter().next()
                    && !has_source(out, Forge::GitLab, &host, &login)
                {
                    out.push(AccountSource {
                        forge: Forge::GitLab,
                        host,
                        login,
                        kind: SourceKind::GitLab,
                    });
                }
            }
        }
        Forge::Bitbucket => {
            for acc in bitbucket_auth::accounts(data) {
                let login = acc.login.trim().to_string();
                if login.is_empty() {
                    continue;
                }
                let host = match acc.host.trim() {
                    "" => bitbucket_auth::HOST.to_string(),
                    h => h.to_ascii_lowercase(),
                };
                if only_host.is_some_and(|want| !host.eq_ignore_ascii_case(want)) {
                    continue;
                }
                if !has_source(out, Forge::Bitbucket, &host, &login) {
                    out.push(AccountSource {
                        forge: Forge::Bitbucket,
                        host,
                        login,
                        kind: SourceKind::BitbucketToken(Box::new(acc)),
                    });
                }
            }
            // `bkt api` takes no host or user flag, so only its active Bitbucket Cloud login is runnable.
            if only_host.is_none_or(|want| want.eq_ignore_ascii_case(bitbucket_auth::HOST))
                && let Some(cli) = find_cli("bkt")
                && let Some(login) = accounts::logins(&accounts::BKT, bitbucket_auth::HOST)
                    .into_iter()
                    .next()
                && !has_source(out, Forge::Bitbucket, bitbucket_auth::HOST, &login)
            {
                out.push(AccountSource {
                    forge: Forge::Bitbucket,
                    host: bitbucket_auth::HOST.into(),
                    login,
                    kind: SourceKind::BitbucketBkt { cli },
                });
            }
        }
    }
}

/// Every runnable signed-in forge account, honoring each CLI's actual host and user support.
/// Both `host @ scopes` and `host @ search` derive from this list.
pub(super) fn list(data: &Path) -> Vec<AccountSource> {
    let mut out = Vec::new();
    for forge in [Forge::GitHub, Forge::GitLab, Forge::Bitbucket] {
        push_forge(data, forge, None, &mut out);
    }
    out
}

/// The signed-in accounts a search of `repos` as `account` reads, all of them for none.
pub(super) fn searched(data: &Path, account: Option<&str>, repos: &[String]) -> Vec<AccountSource> {
    let pick = account.map(parse_selector);
    let mut out = list(data);
    out.retain(|src| {
        pick.is_none_or(|pick| src.is_picked(pick)) && host_matches_repos(repos, &src.host)
    });
    out
}

/// Build both menus from one scan. Each menu qualifies duplicate logins within its own list.
/// Then each account whole (`forge:host:login`), as the first menu orders them.
pub(super) fn scope_accounts(data: &Path) -> (Vec<String>, Vec<String>, Vec<String>) {
    let all = list(data);
    let keys = all.iter().map(AccountSource::key).collect();
    let mut counts = HashMap::<String, (usize, usize)>::new();
    for src in &all {
        let (total, github) = counts.entry(src.login.to_ascii_lowercase()).or_default();
        *total += 1;
        if src.forge == Forge::GitHub {
            *github += 1;
        }
    }
    let mut accounts = Vec::with_capacity(all.len());
    let mut github = Vec::new();
    for src in all {
        let (total, on_github) = counts[&src.login.to_ascii_lowercase()];
        if src.forge == Forge::GitHub {
            github.push(
                if on_github > 1 || !src.host.eq_ignore_ascii_case(super::github::HOST) {
                    src.key()
                } else {
                    src.login.clone()
                },
            );
        }
        accounts.push(if total > 1 { src.key() } else { src.login });
    }
    (accounts, github, keys)
}

fn has_github_com_env() -> bool {
    let has_token = std::env::var_os("GH_TOKEN").is_some_and(|v| !v.is_empty())
        || std::env::var_os("GITHUB_TOKEN").is_some_and(|v| !v.is_empty());
    let host_ok = std::env::var("GH_HOST")
        .ok()
        .as_deref()
        .map(str::trim)
        .is_none_or(|h| h.is_empty() || h.eq_ignore_ascii_case(super::github::HOST));
    has_token && host_ok
}

/// Resolves the runnable search sources for `host @ search`, scoping them to `query_repos` and
/// setting `only` when one host is targeted.
pub(super) fn resolve_search(
    data: &Path,
    account: Option<&str>,
    query_repos: &[Vec<String>],
    only: &mut String,
) -> Result<BTreeMap<String, ResolvedSource>, String> {
    let (mut selected, had_any_source): (Vec<AccountSource>, bool) = match account {
        Some(raw) => {
            let sel = parse_selector(raw);
            let mut candidates = Vec::new();
            match sel {
                Selector::Exact { forge, host, .. } => {
                    push_forge(data, forge, Some(host), &mut candidates);
                }
                Selector::ForgeLogin { forge, .. } => {
                    push_forge(data, forge, None, &mut candidates);
                }
                Selector::Bare(_) => candidates = list(data),
                Selector::Invalid => {}
            }
            let mut matched: Vec<AccountSource> = candidates
                .into_iter()
                .filter(|src| src.is_picked(sel))
                .collect();
            if matched.is_empty() {
                if let Selector::Exact { host, .. } = sel {
                    *only = host.to_ascii_lowercase();
                }
                return Err(format!("No signed-in forge account found for {raw}."));
            }
            // Resolve legacy bare/forge-only picks against repository host scope when it identifies
            // a single account (e.g. saved `alex` on a `github.com/org/repo` folder).
            if matched.len() > 1 && !query_repos.is_empty() {
                let narrowed: Vec<usize> = matched
                    .iter()
                    .enumerate()
                    .filter(|(_, src)| host_matches_any(query_repos, &src.host))
                    .map(|(i, _)| i)
                    .collect();
                if narrowed.len() == 1 {
                    matched = vec![matched.swap_remove(narrowed[0])];
                }
            }
            if matched.len() > 1 {
                let names: Vec<String> = matched.iter().map(AccountSource::key).collect();
                return Err(format!(
                    "Account {raw} matches multiple accounts ({}). Choose a specific account.",
                    names.join(", ")
                ));
            }
            (matched, true)
        }
        None => {
            let all = list(data);
            let had = !all.is_empty();
            (all, had)
        }
    };

    // Exclude sources outside every query's repository scope so unrelated hosts never run or
    // mask failures on the queried host.
    if !query_repos.is_empty() {
        selected.retain(|src| host_matches_any(query_repos, &src.host));
    }

    let mut sources: BTreeMap<String, ResolvedSource> = BTreeMap::new();
    for src in selected {
        let key = src.key();
        let resolved = match src.kind {
            SourceKind::GitHub { cli } => match token(&cli, &src.host, &src.login) {
                Some(tok) => {
                    let home = Repo {
                        kind: Kind::GitHub,
                        host: src.host.clone(),
                        path: String::new(),
                    };
                    let g = Gh::new(cli, &src.host, Some(src.login), Some(tok));
                    ResolvedSource::GitHub(g, home)
                }
                None => ResolvedSource::GitHubSignedOut {
                    host: src.host,
                    login: src.login,
                },
            },
            SourceKind::GitLab => ResolvedSource::GitLab {
                host: src.host,
                login: src.login,
            },
            SourceKind::BitbucketToken(acc) => {
                let host = src.host;
                let auth = BbAuth::Token((*acc).clone());
                ResolvedSource::Bitbucket(Box::new((auth, Some(*acc), host)))
            }
            SourceKind::BitbucketBkt { cli } => ResolvedSource::Bitbucket(Box::new((
                BbAuth::Bkt(cli, Some(src.login)),
                None,
                src.host,
            ))),
        };
        sources.insert(key, resolved);
    }

    // Keep GH_TOKEN/GITHUB_TOKEN strictly as a fallback when no configured forge sources exist.
    if account.is_none()
        && !had_any_source
        && has_github_com_env()
        && host_matches_any(query_repos, super::github::HOST)
        && let Some(cli) = find_cli("gh")
    {
        let home = Repo {
            kind: Kind::GitHub,
            host: super::github::HOST.into(),
            path: String::new(),
        };
        sources.insert(
            format!("github:{}", super::github::HOST),
            ResolvedSource::GitHub(Gh::new(cli, super::github::HOST, None, None), home),
        );
    }

    if sources.is_empty() {
        if account.is_some() {
            return Ok(sources);
        }
        if had_any_source || has_github_com_env() {
            if let Some(host) = single_batch_host(query_repos) {
                *only = host.clone();
                return Err(format!("No signed-in account for {host}."));
            }
            return Err("No signed-in forge account found for these repositories.".into());
        }
        return Err("Connect GitHub, GitLab, or Bitbucket to load pull requests.".into());
    }

    if let (Some(one), 1) = (sources.values().next(), sources.len()) {
        *only = one.host().to_string();
    }

    Ok(sources)
}

pub(super) fn empty_page() -> Value {
    json!({"nodes": [], "pageInfo": {"hasNextPage": false, "endCursor": null}})
}

pub(super) fn empty_pages(count: usize) -> Value {
    let mut data = json!({});
    for i in 0..count {
        data[format!("l{i}")] = empty_page();
    }
    data
}

pub(super) fn active_queries(query_repos: &[Vec<String>], host: &str) -> Vec<usize> {
    (0..query_repos.len())
        .filter(|&i| host_matches_repos(&query_repos[i], host))
        .collect()
}

pub(super) fn remap_if_needed(mut raw: Value, active: &[usize], total: usize) -> Value {
    if active.len() == total {
        return raw;
    }
    let mut remapped = json!({});
    for (sub_i, &orig_i) in active.iter().enumerate() {
        let l_src = format!("l{sub_i}");
        if raw.get(&l_src).is_some_and(Value::is_object) {
            remapped[format!("l{orig_i}")] = raw[&l_src].take();
        }
        let e_src = format!("e{sub_i}");
        if let Some(err_val) = raw.get(&e_src).filter(|v| !v.is_null()) {
            remapped[format!("e{orig_i}")] = err_val.clone();
        }
    }
    remapped
}

pub(super) fn fill_unmatched(
    sources: &BTreeMap<String, ResolvedSource>,
    query_repos: &[Vec<String>],
    has_account: bool,
    data: &mut Value,
) {
    for (i, repos) in query_repos.iter().enumerate() {
        if !sources
            .values()
            .any(|src| host_matches_repos(repos, src.host()))
        {
            if has_account {
                data[format!("l{i}")] = empty_page();
            } else {
                let msg = match single_query_host(repos) {
                    Some(host) => format!("No signed-in account for {host}."),
                    None => "No signed-in forge account found for these repositories.".into(),
                };
                data[format!("e{i}")] = msg.into();
            }
        }
    }
}
