//! Repository identity, host recognition, URL parsing, and PR reference parsing [D1030].

use super::accounts;
use super::cache::ssh_host;
use std::path::Path;

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Kind {
    GitHub,
    GitLab,
    Bitbucket,
    Gitea,
    Forgejo,
}

/// A repository on a known host: its kind, server and repository path (`owner/name` or `group/sub/name`).
#[derive(Clone, PartialEq, Debug)]
pub struct Repo {
    pub(super) kind: Kind,
    pub(super) host: String,
    pub(super) path: String,
}

impl Repo {
    /// The repository's page on its own server.
    pub(super) fn url(&self) -> String {
        format!("https://{}/{}", self.host, self.path)
    }

    /// The host's PR/MR URL prefix for this repository.
    #[allow(dead_code)]
    pub(super) fn pr_url_prefix(&self) -> String {
        match self.kind {
            Kind::GitLab => format!("{}/-/merge_requests/", self.url()),
            Kind::Bitbucket => format!("{}/pull-requests/", self.url()),
            Kind::GitHub | Kind::Gitea | Kind::Forgejo => format!("{}/pull/", self.url()),
        }
    }

    /// The host's compare URL for `head` against `base` (or the default branch when `base` is empty).
    pub(super) fn compare_url(&self, base: &str, head: &str) -> String {
        let enc = brigadier_frames::system::encode;
        match self.kind {
            Kind::GitLab => match base.is_empty() {
                true => format!("{}/-/compare?from=&to={}", self.url(), enc(head)),
                false => format!("{}/-/compare/{}...{}", self.url(), enc(base), enc(head)),
            },
            Kind::Bitbucket => match base.is_empty() {
                true => format!("{}/branches/compare/{}", self.url(), enc(head)),
                false => format!(
                    "{}/branches/compare/{}%0D{}",
                    self.url(),
                    enc(head),
                    enc(base)
                ),
            },
            Kind::GitHub | Kind::Gitea | Kind::Forgejo => match base.is_empty() {
                true => format!("{}/compare/{}", self.url(), enc(head)),
                false => format!("{}/compare/{}...{}", self.url(), enc(base), enc(head)),
            },
        }
    }

    /// Whether Brigadier supports PRs/MRs on this host kind.
    pub(super) fn supports_prs(&self) -> bool {
        matches!(self.kind, Kind::GitHub | Kind::GitLab | Kind::Bitbucket)
    }

    /// Its key in `READER`, and its name as a create's sheet on the phone shows it.
    pub fn key(&self) -> String {
        format!("{}/{}", self.host, self.path)
    }

    /// The host's own name, for the UI to show.
    pub fn name(&self) -> &'static str {
        match self.kind {
            Kind::GitHub => "GitHub",
            Kind::GitLab => "GitLab",
            Kind::Bitbucket => "Bitbucket",
            Kind::Gitea => "Gitea",
            Kind::Forgejo => "Forgejo",
        }
    }

    /// Another repository on the same server, `owner/name` or `group/sub/name` [D213].
    pub(super) fn at(&self, path: &str) -> Repo {
        Repo {
            path: path.to_string(),
            ..self.clone()
        }
    }
}

fn slug_part(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with('.')
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

/// A repository path with >= 2 valid segments (`owner/name`, or GitLab `group/subgroup/repo`).
pub(super) fn slug(path: &str) -> bool {
    let mut parts = path.split('/');
    let (Some(a), Some(b)) = (parts.next(), parts.next()) else {
        return false;
    };
    slug_part(a) && slug_part(b) && parts.all(slug_part)
}

pub(super) fn valid_host(host: &str) -> bool {
    if !host.contains('.') && !host.contains(':') {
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

/// Splits a GitHub `/pull/`, GitLab `/-/merge_requests/`, or Bitbucket `/pull-requests/` URL
/// into `(host, repo_path, trailing_number_part)` for arbitrary-depth repo paths.
pub(super) fn split_pr_url(url: &str) -> Option<(&str, &str, &str)> {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    for marker in ["/-/merge_requests/", "/pull-requests/", "/pull/"] {
        if let Some((head, tail)) = rest.split_once(marker)
            && let Some((host, path)) = head.split_once('/')
            && !host.is_empty()
            && slug(path)
        {
            return Some((host, path, tail));
        }
    }
    None
}

/// Ask in chat uses the same repositories as the live folder, including folder projects.
/// Older callers supply only a path. Don't guess when it belongs to more than one host.
pub fn project_of(data: &Path, at: &str) -> Option<String> {
    let qualified = at.split_once('/').filter(|(_, path)| path.contains('/'));
    let mut found: Option<(String, String)> = None;
    for project in crate::projects::list(data).ok()? {
        for key in super::project_repos(data, &project.id) {
            // Scopes omit the host only for github.com.
            let (host, path) = key
                .split_once('/')
                .filter(|(_, p)| p.contains('/'))
                .unwrap_or((super::github::HOST, &key));
            if let Some((server, slug)) = qualified {
                if server.eq_ignore_ascii_case(host) && slug.eq_ignore_ascii_case(path) {
                    return Some(project.id);
                }
                continue;
            }
            if !at.eq_ignore_ascii_case(path) {
                continue;
            }
            if found
                .as_ref()
                .is_some_and(|(prev, _)| !prev.eq_ignore_ascii_case(host))
            {
                return None;
            }
            found.get_or_insert_with(|| (host.to_owned(), project.id.clone()));
        }
    }
    found.map(|(_, id)| id)
}

/// A PR tab's target [D213]: `n` for the session's own repository's PR `n`, `<slug>#n` for
/// another's on the same server, or `<host>/<slug>#n` across servers [D792].
pub fn pr_ref(target: &str) -> Option<(Option<String>, u64)> {
    let (repo, n) = match target.rsplit_once('#') {
        Some((repo, n)) => (Some(repo), n),
        None => (None, target),
    };
    if repo.is_some_and(|r| !slug(r) && !hosted_slug(r)) {
        return None;
    }
    let number: u64 = n.parse().ok()?;
    (number > 0 && number.to_string() == n).then(|| (repo.map(String::from), number))
}

/// A cross-host PR target includes its server (with optional `:port`) and a multi-segment repo path.
pub(super) fn hosted_slug(path: &str) -> bool {
    path.split_once('/')
        .is_some_and(|(host, rest)| valid_host(host) && slug(rest))
}

/// The host of a remote URL (https, ssh or scp-like), or None for a server it can't name.
pub fn repo(url: &str) -> Option<Repo> {
    let url = url.trim();
    let (host, path, ssh) = match url.split_once("://") {
        Some((scheme, rest)) => {
            let (authority, path) = rest.split_once('/')?;
            let authority = authority.rsplit('@').next()?;
            let scheme_lc = scheme.to_ascii_lowercase();
            let is_ssh = scheme_lc.contains("ssh");
            let host = match authority.rsplit_once(':') {
                Some((h, port))
                    if !is_ssh && !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) =>
                {
                    let default = (scheme_lc == "https" && port == "443")
                        || (scheme_lc == "http" && port == "80");
                    if default { h } else { authority }
                }
                Some((h, _)) => h,
                None => authority,
            };
            (host, path, is_ssh)
        }
        // user@host:path, git's scp-like form.
        None => {
            let (authority, path) = url.split_once(':')?;
            (authority.rsplit('@').next()?, path, true)
        }
    };
    let lookup = |h: &str| match h {
        "github.com" => Some(Kind::GitHub),
        "gitlab.com" => Some(Kind::GitLab),
        "bitbucket.org" => Some(Kind::Bitbucket),
        "gitea.com" => Some(Kind::Gitea),
        "codeberg.org" => Some(Kind::Forgejo),
        _ if h.ends_with(".ghe.com") => Some(Kind::GitHub),
        _ if !accounts::logins(&accounts::GH, h).is_empty() => Some(Kind::GitHub),
        _ if accounts::has_host(&accounts::GLAB, h) => Some(Kind::GitLab),
        _ if accounts::has_host(&accounts::BKT, h) => Some(Kind::Bitbucket),
        _ => None,
    };
    let known = |host: &str| {
        lookup(host).or_else(|| host.rsplit_once(':').and_then(|(bare, _)| lookup(bare)))
    };
    let mut host = host.to_ascii_lowercase();
    // An ssh host alias (`github.com-work`) is the host its ssh config names, as git's push finds it.
    if ssh
        && known(&host).is_none()
        && let Some(real) = ssh_host(&host)
    {
        host = real;
    }
    let kind = known(&host)?;
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    (path.contains('/') && !path.split('/').any(|p| p.is_empty() || p == "..")).then(|| Repo {
        kind,
        host,
        path: path.into(),
    })
}
