//! Unified signed-in forge account discovery and selection for `host @ scopes`, `host @ search`,
//! and project account scoping [D243, D631, D1030].

use super::bitbucket_auth::{self, BbAccount, BbAuth};
use super::{Gh, Kind, Repo, accounts, find_cli, token};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Forge {
    GitHub,
    GitLab,
    Bitbucket,
}

impl Forge {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::GitHub => "github",
            Self::GitLab => "gitlab",
            Self::Bitbucket => "bitbucket",
        }
    }

    fn parse(s: &str) -> Option<Self> {
        if s.eq_ignore_ascii_case("github") {
            Some(Self::GitHub)
        } else if s.eq_ignore_ascii_case("gitlab") {
            Some(Self::GitLab)
        } else if s.eq_ignore_ascii_case("bitbucket") {
            Some(Self::Bitbucket)
        } else {
            None
        }
    }
}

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
}

pub(super) enum ResolvedSource {
    GitHub(Gh, Repo),
    GitHubSignedOut { host: String, login: String },
    GitLab { host: String, login: String },
    Bitbucket(Box<(BbAuth, Option<BbAccount>, String)>),
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Selector<'a> {
    Exact {
        forge: Forge,
        host: &'a str,
        login: &'a str,
    },
    ForgeLogin {
        forge: Forge,
        login: &'a str,
    },
    Bare(&'a str),
    Invalid,
}

fn parse_selector(raw: &str) -> Selector<'_> {
    let s = raw.trim();
    if let Some((prefix, rest)) = s.split_once(':')
        && let Some(forge) = Forge::parse(prefix)
    {
        if let Some((host, login)) = rest.rsplit_once(':') {
            return if !host.is_empty() && !login.is_empty() {
                Selector::Exact { forge, host, login }
            } else {
                Selector::Invalid
            };
        }
        return if !rest.is_empty() {
            Selector::ForgeLogin { forge, login: rest }
        } else {
            Selector::Invalid
        };
    }
    if s.is_empty() {
        Selector::Invalid
    } else {
        Selector::Bare(s)
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum GithubPick<'a> {
    Host(&'a str, &'a str),
    AnyHost(&'a str),
    NonGitHub,
}

/// Parses a project or space `github_account` pick, honoring qualified `forge:host:login` values.
pub(super) fn parse_github_pick(raw: &str) -> GithubPick<'_> {
    match parse_selector(raw) {
        Selector::Exact {
            forge: Forge::GitHub,
            host,
            login,
        } => GithubPick::Host(host, login),
        Selector::ForgeLogin {
            forge: Forge::GitHub,
            login,
        }
        | Selector::Bare(login) => GithubPick::AnyHost(login),
        Selector::Exact { .. } | Selector::ForgeLogin { .. } | Selector::Invalid => {
            GithubPick::NonGitHub
        }
    }
}

/// Extracts the bare login from `raw` (`forge:host:login`, `forge:login`, or bare `login`) when it
/// matches `(forge, host)`. `forge` matches case-insensitively ("github", "gitlab", "bitbucket").
pub fn login_for_host<'a>(raw: &'a str, forge: &str, host: &str) -> Option<&'a str> {
    let want = Forge::parse(forge)?;
    match parse_selector(raw) {
        Selector::Exact {
            forge: f,
            host: h,
            login,
        } if f == want && h.eq_ignore_ascii_case(host) => Some(login),
        Selector::ForgeLogin { forge: f, login } if f == want => Some(login),
        Selector::Bare(login) => Some(login),
        _ => None,
    }
}

/// The bare GitHub login `raw` names for `host`, or None if `raw` belongs to another forge or host.
pub(super) fn github_login_for<'a>(raw: &'a str, host: &str) -> Option<&'a str> {
    login_for_host(raw, "github", host)
}

/// The fallback host for a GitHub pick (`host` if host-qualified, `"github.com"` if bare or
/// `github:<login>`), or None if `raw` belongs to another forge.
pub(super) fn github_pick_host(raw: &str) -> Option<&str> {
    match parse_github_pick(raw) {
        GithubPick::Host(host, _) => Some(host),
        GithubPick::AnyHost(_) => Some(super::github::HOST),
        GithubPick::NonGitHub => None,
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

/// Account entries for `host @ scopes`: bare logins when unique, `forge:host:login` when duplicated.
pub(super) fn scope_accounts(data: &Path) -> Vec<String> {
    let all = list(data);
    let mut counts: HashMap<String, usize> = HashMap::new();
    for src in &all {
        *counts.entry(src.login.to_ascii_lowercase()).or_insert(0) += 1;
    }
    all.into_iter()
        .map(|src| {
            if counts
                .get(&src.login.to_ascii_lowercase())
                .copied()
                .unwrap_or(0)
                > 1
            {
                src.key()
            } else {
                src.login
            }
        })
        .collect()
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

/// Resolves the runnable search sources for `host @ search`, setting `only` when one host is targeted.
pub(super) fn resolve_search(
    data: &Path,
    account: Option<&str>,
    only: &mut String,
) -> Result<BTreeMap<String, ResolvedSource>, String> {
    let selected: Vec<AccountSource> = match account {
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
            let matched: Vec<AccountSource> = candidates
                .into_iter()
                .filter(|src| match sel {
                    Selector::Exact { forge, host, login } => {
                        src.forge == forge
                            && src.host.eq_ignore_ascii_case(host)
                            && src.login.eq_ignore_ascii_case(login)
                    }
                    Selector::ForgeLogin { forge, login } => {
                        src.forge == forge && src.login.eq_ignore_ascii_case(login)
                    }
                    Selector::Bare(login) => src.login.eq_ignore_ascii_case(login),
                    Selector::Invalid => false,
                })
                .collect();
            if matched.is_empty() {
                if let Selector::Exact { host, .. } = sel {
                    *only = host.to_ascii_lowercase();
                }
                return Err(format!("No signed-in forge account found for {raw}."));
            }
            if matched.len() > 1 {
                let names: Vec<String> = matched.iter().map(AccountSource::key).collect();
                return Err(format!(
                    "Account {raw} matches multiple accounts ({}). Choose a specific account.",
                    names.join(", ")
                ));
            }
            matched
        }
        None => list(data),
    };

    let mut sources: BTreeMap<String, ResolvedSource> = BTreeMap::new();
    let mut has_github_com = false;
    for src in selected {
        let key = src.key();
        let resolved = match src.kind {
            SourceKind::GitHub { cli } => {
                if src.host == super::github::HOST {
                    has_github_com = true;
                }
                match token(&cli, &src.host, &src.login) {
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
                }
            }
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

    if account.is_none()
        && !has_github_com
        && has_github_com_env()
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
        return Err("Connect GitHub, GitLab, or Bitbucket to load pull requests.".into());
    }

    if let (Some(one), 1) = (sources.values().next(), sources.len()) {
        only.clone_from(match one {
            ResolvedSource::GitHub(_, Repo { host, .. })
            | ResolvedSource::GitHubSignedOut { host, .. }
            | ResolvedSource::GitLab { host, .. } => host,
            ResolvedSource::Bitbucket(bb) => &bb.2,
        });
    }

    Ok(sources)
}
