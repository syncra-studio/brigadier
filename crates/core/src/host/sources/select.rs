//! Forge account selector parsing, strict GitHub account validation, and query-host matching.

use super::super::{github, hosted_slug, query};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(in crate::host) enum Forge {
    GitHub,
    GitLab,
    Bitbucket,
}

impl Forge {
    pub(in crate::host) fn as_str(self) -> &'static str {
        match self {
            Self::GitHub => "github",
            Self::GitLab => "gitlab",
            Self::Bitbucket => "bitbucket",
        }
    }

    pub(super) fn parse(s: &str) -> Option<Self> {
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

fn valid_login(login: &str) -> bool {
    !login.is_empty()
        && login.len() <= 128
        && !login.starts_with('-')
        && login
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn valid_host(host: &str) -> bool {
    if host.is_empty() || host.len() > 253 || (!host.contains('.') && !host.contains(':')) {
        return false;
    }
    let (name, port) = match host.rsplit_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (host, None),
    };
    if let Some(p) = port
        && (p.is_empty()
            || p.len() > 5
            || !p.bytes().all(|b| b.is_ascii_digit())
            || p.parse::<u16>().is_err())
    {
        return false;
    }
    !name.is_empty()
        && name.split('.').all(|label| {
            !label.is_empty()
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
}

/// Validates a space or project `github_account`: either a bare GitHub login or a strictly
/// formatted `github:<host>:<login>` selector. Rejects other forges and malformed values.
pub fn is_valid_github_account(raw: &str) -> bool {
    if let Some(rest) = raw.strip_prefix("github:") {
        return rest
            .rsplit_once(':')
            .is_some_and(|(host, login)| valid_host(host) && valid_login(login));
    }
    valid_login(raw)
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Selector<'a> {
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

pub(super) fn parse_selector(raw: &str) -> Selector<'_> {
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
pub(in crate::host) enum GithubPick<'a> {
    Host(&'a str, &'a str),
    AnyHost(&'a str),
    NonGitHub,
}

/// Parses a project or space `github_account` pick, honoring qualified `forge:host:login` values.
pub(in crate::host) fn parse_github_pick(raw: &str) -> GithubPick<'_> {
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
pub(in crate::host) fn github_login_for<'a>(raw: &'a str, host: &str) -> Option<&'a str> {
    login_for_host(raw, "github", host)
}

/// The fallback host for a GitHub pick (`host` if host-qualified, `"github.com"` if bare or
/// `github:<login>`), or None if `raw` belongs to another forge.
pub(in crate::host) fn github_pick_host(raw: &str) -> Option<&str> {
    match parse_github_pick(raw) {
        GithubPick::Host(host, _) => Some(host),
        GithubPick::AnyHost(_) => Some(github::HOST),
        GithubPick::NonGitHub => None,
    }
}

pub(in crate::host) fn host_matches_repos(repos: &[String], host: &str) -> bool {
    !matches!(
        query::repo_filters_for_host(repos, host),
        query::RepoFilter::NoneMatch
    )
}

pub(in crate::host) fn host_matches_any(query_repos: &[Vec<String>], host: &str) -> bool {
    query_repos.is_empty()
        || query_repos
            .iter()
            .any(|repos| host_matches_repos(repos, host))
}

pub(super) fn single_query_host(repos: &[String]) -> Option<String> {
    if repos.is_empty() {
        return None;
    }
    let mut found: Option<String> = None;
    for entry in repos {
        let host = if hosted_slug(entry) {
            entry.split_once('/')?.0.to_ascii_lowercase()
        } else {
            github::HOST.to_string()
        };
        match &found {
            Some(prev) if prev != &host => return None,
            None => found = Some(host),
            _ => {}
        }
    }
    found
}

pub(super) fn single_batch_host(query_repos: &[Vec<String>]) -> Option<String> {
    let mut found: Option<String> = None;
    for repos in query_repos {
        let host = single_query_host(repos)?;
        match &found {
            Some(prev) if prev != &host => return None,
            None => found = Some(host),
            _ => {}
        }
    }
    found
}
