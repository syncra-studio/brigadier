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

/// First runnable signed-in login for `(forge, host)` from the shared source list.
pub fn host_login(data: &Path, forge: &str, host: &str) -> Option<String> {
    let want = Forge::parse(forge)?;
    list(data)
        .into_iter()
        .find(|s| s.forge == want && s.host.eq_ignore_ascii_case(host))
        .map(|s| s.login)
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

/// Every runnable signed-in forge account, honoring each CLI's actual host and user support.
/// Both `host @ scopes` and `host @ search` derive from this list.
pub(super) fn list(data: &Path) -> Vec<AccountSource> {
    let mut out: Vec<AccountSource> = Vec::new();
    let has = |out: &[AccountSource], forge: Forge, host: &str, login: &str| {
        out.iter().any(|s| {
            s.forge == forge
                && s.host.eq_ignore_ascii_case(host)
                && s.login.eq_ignore_ascii_case(login)
        })
    };

    if let Some(cli) = find_cli("gh") {
        for host in ordered_hosts(accounts::hosts(&accounts::GH), super::github::HOST) {
            for login in accounts::logins(&accounts::GH, &host) {
                if !has(&out, Forge::GitHub, &host, &login) {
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

    // `glab api --hostname <host>` authenticates as that host's single active account.
    if find_cli("glab").is_some() {
        for host in ordered_hosts(accounts::hosts(&accounts::GLAB), "gitlab.com") {
            if let Some(login) = accounts::logins(&accounts::GLAB, &host).into_iter().next()
                && !has(&out, Forge::GitLab, &host, &login)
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

    for acc in bitbucket_auth::accounts(data) {
        let login = acc.login.trim().to_string();
        if login.is_empty() {
            continue;
        }
        let host = match acc.host.trim() {
            "" => bitbucket_auth::HOST.to_string(),
            h => h.to_ascii_lowercase(),
        };
        if !has(&out, Forge::Bitbucket, &host, &login) {
            out.push(AccountSource {
                forge: Forge::Bitbucket,
                host,
                login,
                kind: SourceKind::BitbucketToken(Box::new(acc)),
            });
        }
    }
    // `bkt api` takes no host or user flag, so only its active Bitbucket Cloud login is runnable.
    if let Some(cli) = find_cli("bkt")
        && let Some(login) = accounts::logins(&accounts::BKT, bitbucket_auth::HOST)
            .into_iter()
            .next()
        && !has(&out, Forge::Bitbucket, bitbucket_auth::HOST, &login)
    {
        out.push(AccountSource {
            forge: Forge::Bitbucket,
            host: bitbucket_auth::HOST.into(),
            login,
            kind: SourceKind::BitbucketBkt { cli },
        });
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
    let all = list(data);
    let selected: Vec<AccountSource> = match account {
        Some(raw) => {
            let sel = parse_selector(raw);
            let matched: Vec<AccountSource> = all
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
        None => all,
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
