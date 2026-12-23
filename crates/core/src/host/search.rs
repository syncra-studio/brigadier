//! The Pull requests tab's list [D258, D609]: a GitHub search of the session's repository,
//! a page of 30 at a time with Load more, each query's last read kept in
//! `pr/search.json` in the session's folder so the tab paints it at once [D207].

mod coord;

use super::query::merge;
use super::sources::{ResolvedSource, resolve_search};
use super::view::read_kept;
use super::{Gh, Kind, Pr, Repo, accounts, err, gh, graphql};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// The page size [D609].
const PAGE: u32 = 30;
/// Proposed: the last reads of this many queries are kept, enough for the Pull Requests inbox's
/// views (three queries each, per state, account and project) to paint again after a relaunch [D262].
const KEPT: usize = 60;

static PULLS: AtomicU64 = AtomicU64::new(0);

/// A row's fields [D613].
const ROW: &str = "number url title state isDraft mergeable mergeStateStatus reviewDecision mergedAt openThreads: reviewThreads(first: 50) { nodes { isResolved isOutdated } } headRefName headRefOid baseRefName createdAt updatedAt additions deletions author { login avatarUrl } commits(last: 1) { nodes { commit { oid statusCheckRollup { state } } } }";

fn path(dir: &Path) -> PathBuf {
    dir.join("pr").join("search.json")
}

/// Where `query`'s read is kept: as itself, or beside the one account the Pull Requests page read it as [D243].
pub fn kept_key(query: &str, account: Option<&str>) -> String {
    account.map_or_else(|| query.to_string(), |login| format!("{query}\t{login}"))
}

/// `query`'s last read, or null before any [D207].
pub fn kept_search(dir: &Path, query: &str) -> Value {
    read_kept(path(dir))["queries"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|q| q["query"] == query)
        .cloned()
        .unwrap_or(Value::Null)
}

/// When a search kept for the Pull Requests page and the live folders last came to say something else,
/// in this process: readers read theirs again.
pub fn pulls_stamp() -> u64 {
    PULLS.load(Ordering::Relaxed)
}

fn pulls_moved() {
    let next = |was: u64| Some(now_ms().max(was + 1));
    let _ = PULLS.try_update(Ordering::Relaxed, Ordering::Relaxed, next);
}

/// Moves with each PR write, whichever process made it.
pub fn pulls_written(data: &Path) -> u64 {
    coord::current_write_seq(data)
}

/// Whether `query` costs each host it reads about one request, so it can be asked often; the others
/// are searched a repository at a time.
pub fn search_cheap(data: &Path, query: &str, account: Option<&str>) -> bool {
    use super::query::{RepoFilter, parse, repo_filters_for_host};
    let repos = parse(query).repos;
    let picked = account.and_then(|raw| raw.rsplit(':').next());
    !super::sources::list(data).iter().any(|src| {
        !matches!(src.kind, super::sources::SourceKind::GitHub { .. })
            && picked.is_none_or(|login| src.login.eq_ignore_ascii_case(login))
            && repo_filters_for_host(&repos, &src.host) != RepoFilter::NoneMatch
    })
}

/// Records a completed PR mutation so later searches don't coalesce onto pre-write reads.
pub(super) fn note_write(data: &Path) {
    coord::note_write(data);
}

/// Apply background limits only to sources this folder would read.
pub fn search_waits(
    query: &str,
    account: Option<&str>,
    limited: &std::collections::HashSet<String>,
) -> bool {
    use super::query::{RepoFilter, parse, repo_filters_for_host};
    let repos = parse(query).repos;
    let needs = |host: &str| repo_filters_for_host(&repos, host) != RepoFilter::NoneMatch;
    if limited.iter().any(|host| needs(host)) {
        return true;
    }
    let host = super::github::HOST;
    if !needs(host) {
        return false;
    }
    let selected = match account {
        Some(raw) => match super::sources::github_login_for(raw, host) {
            Some(login) => Some(login),
            None => return false,
        },
        None => None,
    };
    let home = Repo {
        kind: Kind::GitHub,
        host: host.into(),
        path: String::new(),
    };
    accounts::logins(&accounts::GH, host)
        .iter()
        .filter(|login| selected.is_none_or(|pick| pick.eq_ignore_ascii_case(login)))
        .any(|login| super::cache::waits(&home, Some(login)))
}

impl Pr {
    /// The session repository's PRs that each query (GitHub's search words) finds, the last
    /// changed first unless it sorts, all in one read [D207]; each kept, with why when the read
    /// failed. With `after` (one query's last `next`), the next page joins the rows kept [D613].
    pub fn search(&self, queries: &[&str], after: Option<&str>) -> io::Result<Vec<Value>> {
        // The Code Review page's: no repository, every row named whole [D159].
        let page = Repo {
            kind: Kind::GitHub,
            host: String::new(),
            path: String::new(),
        };
        if self.id == super::REVIEW {
            let target = coord::Target {
                review: true,
                home: &page,
                scope: &[],
            };
            return coord::run(self, &target, queries, after, |batch, only| {
                self.search_accounts(batch, after, only)
            });
        }
        let Some(repo) = self.repo.as_ref().filter(|r| r.supports_prs()) else {
            return err("Only GitHub, GitLab, and Bitbucket pull requests can be searched.");
        };
        let home = if self.scope.len() > 1 {
            repo.at("")
        } else {
            repo.clone()
        };
        let scope = coord::scope_keys(self, repo);
        let target = coord::Target {
            review: false,
            home: &home,
            scope: &scope,
        };
        coord::run(self, &target, queries, after, |batch, _| {
            self.search_hosts(repo, batch, after)
        })
    }

    /// Single-server search, dispatched by host kind [D631, D792, D1030].
    fn search_host(
        &self,
        repos: &[&Repo],
        queries: &[&str],
        after: Option<&str>,
        many_hosts: bool,
    ) -> Result<(Value, Option<String>), String> {
        let repo = repos[0];
        match repo.kind {
            Kind::GitHub => {
                let gh =
                    gh(repo, self.pick(repo)).ok_or_else(|| super::no_gh(repo, self.pick(repo)))?;
                let repos: Vec<String> = repos.iter().map(|r| format!("repo:{}", r.path)).collect();
                let scope = format!("{} is:pr", repos.join(" "));
                self.search_as(&gh, repo, &scope, queries, after, many_hosts)
            }
            Kind::GitLab => super::gitlab_search::search_repos(repos, queries, after),
            Kind::Bitbucket => super::bitbucket_search::search_repos(self, repos, queries, after),
            _ => Err("Pull request search isn't supported on this host.".into()),
        }
    }

    /// Every query as `gh`, each under `scope`: one GraphQL read each, side by side, since GitHub
    /// ends a read past ten seconds with a 502 and four searches in one came close.
    fn search_as(
        &self,
        gh: &Gh,
        repo: &Repo,
        scope: &str,
        queries: &[&str],
        after: Option<&str>,
        many_hosts: bool,
    ) -> Result<(Value, Option<String>), String> {
        let from = after
            .map(|a| format!(", after: {}", json!(a)))
            .unwrap_or_default();
        let cursors = if many_hosts { "edges { cursor }" } else { "" };
        let counts = if many_hosts {
            "comments { totalCount } reactions { totalCount } reactionGroups { content reactors { totalCount } }"
        } else {
            ""
        };
        let ask = format!(
            "query($q: String!) {{ l: search(query: $q, type: ISSUE, first: {PAGE}{from}) {{ pageInfo {{ endCursor hasNextPage }} {cursors} nodes {{ ...R }} }} }} fragment R on PullRequest {{ {ROW} {counts} }}"
        );
        let reads: Vec<_> = std::thread::scope(|threads| {
            let asks: Vec<_> = (queries.iter())
                .map(|query| {
                    let rewritten = super::query::rewrite_for_github(query, &repo.host);
                    let ask = &ask;
                    threads.spawn(move || {
                        let Some(q) = rewritten else {
                            return Ok((
                                json!({"l": {"nodes": [], "edges": [], "pageInfo": {"hasNextPage": false, "endCursor": null}}}),
                                None,
                            ));
                        };
                        let sort = if q.contains("sort:") {
                            ""
                        } else {
                            " sort:updated-desc"
                        };
                        let words = format!("{scope} {q}{sort}");
                        graphql(gh, repo, ask, &[("q", &words)])
                    })
                })
                .collect();
            (asks.into_iter())
                .map(|read| {
                    read.join()
                        .unwrap_or_else(|_| Err("The search stopped.".into()))
                })
                .collect()
        });
        // Preserve successful queries when a subset fails; fail whole only if every query failed.
        let (mut data, mut why, mut ok_count) = (json!({}), Vec::new(), 0usize);
        for (i, read) in reads.into_iter().enumerate() {
            match read {
                Ok((mut one, partial)) => {
                    ok_count += 1;
                    super::avatars::keep(&self.avatars, &one);
                    why.extend(partial);
                    data[format!("l{i}")] = one["l"].take();
                }
                Err(e) => {
                    data[format!("e{i}")] = e.clone().into();
                    why.push(e);
                }
            }
        }
        why.dedup();
        if ok_count == 0 && !queries.is_empty() {
            return Err(why.join("\n"));
        }
        Ok((data, (!why.is_empty()).then(|| why.join("\n"))))
    }

    fn search_hosts(
        &self,
        repo: &Repo,
        queries: &[&str],
        after: Option<&str>,
    ) -> Result<(Value, Option<String>), String> {
        let query_repos: Vec<Vec<String>> = queries
            .iter()
            .map(|q| super::query::parse(q).repos)
            .collect();
        let mut hosts: BTreeMap<&str, Vec<&Repo>> = BTreeMap::new();
        for repo in self
            .scope
            .iter()
            .chain(self.scope.is_empty().then_some(repo))
        {
            if super::sources::host_matches_any(&query_repos, &repo.host) {
                hosts.entry(&repo.host).or_default().push(repo);
            }
        }
        if hosts.is_empty() {
            return Ok((super::sources::empty_pages(queries.len()), None));
        }
        let keys: Vec<String> = hosts.keys().map(|h| h.to_string()).collect();
        let read = |host: &str, cursor: Option<&str>, many: bool| {
            let active = super::sources::active_queries(&query_repos, host);
            if active.is_empty() {
                return Ok((json!({}), None));
            }
            let sub_queries: Vec<&str> = active.iter().map(|&i| queries[i]).collect();
            let (raw, partial) = self.search_host(&hosts[host], &sub_queries, cursor, many)?;
            Ok((
                super::sources::remap_if_needed(raw, &active, queries.len()),
                partial,
            ))
        };
        let (mut data, partial) = each(
            &keys,
            read,
            |host, i| super::sources::host_matches_repos(&query_repos[i], host),
            queries,
            after,
        )?;
        for (i, repos) in query_repos.iter().enumerate() {
            if !keys
                .iter()
                .any(|host| super::sources::host_matches_repos(repos, host))
            {
                data[format!("l{i}")] = super::sources::empty_page();
            }
        }
        Ok((data, partial))
    }

    /// The Code Review page's search [D159, D1030]: searches every signed-in GitHub, GitLab, and
    /// Bitbucket account in parallel and merges their rows. `only` is set to the host when there's one.
    fn search_accounts(
        &self,
        queries: &[&str],
        after: Option<&str>,
        only: &mut String,
    ) -> Result<(Value, Option<String>), String> {
        let query_repos: Vec<Vec<String>> = queries
            .iter()
            .map(|q| super::query::parse(q).repos)
            .collect();
        let sources = resolve_search(&self.data, self.account.as_deref(), &query_repos, only)?;
        if sources.is_empty() {
            return Ok((super::sources::empty_pages(queries.len()), None));
        }
        let keys: Vec<String> = sources.keys().cloned().collect();
        let read = |key: &str, cursor: Option<&str>, many: bool| {
            let src = &sources[key];
            let active = super::sources::active_queries(&query_repos, src.host());
            if active.is_empty() {
                return Ok((json!({}), None));
            }
            let sub_queries: Vec<&str> = active.iter().map(|&i| queries[i]).collect();
            let (raw, partial) = match src {
                ResolvedSource::GitHub(g, home) => {
                    self.search_as(g, home, "is:pr", &sub_queries, cursor, many)?
                }
                ResolvedSource::GitHubSignedOut { host, login } => {
                    return Err(format!(
                        "The GitHub account @{login} is signed out. Sign in with gh auth login --hostname {host}."
                    ));
                }
                ResolvedSource::GitLab { host, login } => {
                    super::gitlab_search::search_account(host, login, &sub_queries, cursor)?
                }
                ResolvedSource::Bitbucket(bb) => {
                    let (auth, acc, host) = bb.as_ref();
                    super::bitbucket_search::search_account(
                        auth,
                        acc.as_ref(),
                        host,
                        &sub_queries,
                        cursor,
                    )?
                }
            };
            Ok((
                super::sources::remap_if_needed(raw, &active, queries.len()),
                partial,
            ))
        };
        let (mut data, partial) = each(
            &keys,
            read,
            |key, i| super::sources::host_matches_repos(&query_repos[i], sources[key].host()),
            queries,
            after,
        )?;
        super::sources::fill_unmatched(&sources, &query_repos, self.account.is_some(), &mut data);
        Ok((data, partial))
    }
}

/// Reads each source (a server, or an account) concurrently and merges their pages per query,
/// excluding out-of-scope sources from both successes and errors; one source is read as is.
fn each(
    keys: &[String],
    read: impl Fn(&str, Option<&str>, bool) -> Result<(Value, Option<String>), String> + Sync,
    in_scope: impl Fn(&str, usize) -> bool,
    queries: &[&str],
    after: Option<&str>,
) -> Result<(Value, Option<String>), String> {
    if let [one] = keys {
        return read(one, after, false);
    }
    let cursors: Value = after
        .map(serde_json::from_str)
        .transpose()
        .map_err(|_| "Refresh pull requests to search every host.".to_string())?
        .unwrap_or_else(|| {
            keys.iter()
                .map(|host| (host.clone(), Value::Null))
                .collect()
        });
    if !cursors.as_object().is_some_and(|map| {
        !map.is_empty()
            && map.iter().all(|(host, cursor)| {
                keys.contains(host) && (cursor.is_null() || cursor.is_string())
            })
    }) {
        return Err("Refresh pull requests to search every host.".into());
    }
    type SourceRead = Result<(Value, Option<String>), String>;
    let reads: Vec<(&str, SourceRead)> = std::thread::scope(|s| {
        let tasks: Vec<_> = keys
            .iter()
            .filter_map(|host| {
                let cursor = cursors.get(host)?.as_str();
                let h = host.as_str();
                let read = &read;
                Some((h, s.spawn(move || read(h, cursor, true))))
            })
            .collect();
        tasks
            .into_iter()
            .map(|(h, t)| {
                (
                    h,
                    t.join()
                        .unwrap_or_else(|_| Err("The search stopped.".into())),
                )
            })
            .collect()
    });
    let has_per_query_errors = |val: &Value| {
        val.as_object()
            .is_some_and(|map| map.iter().any(|(k, v)| k.starts_with('e') && v.is_string()))
    };
    let mut data = json!({});
    let mut any_query_ok = false;
    let mut all_errors = Vec::new();
    let mut partial_errors = Vec::new();
    for (i, query) in queries.iter().enumerate() {
        let mut lists = Vec::new();
        let mut q_errors = Vec::new();
        for (host, res) in &reads {
            if !in_scope(host, i) {
                continue;
            }
            match res {
                Ok((val, partial)) => {
                    let list = &val[format!("l{i}")];
                    if list.is_object() {
                        lists.push((*host, list));
                    }
                    if let Some(err_str) = val[format!("e{i}")].as_str() {
                        q_errors.push(format!("{host}: {err_str}"));
                    } else if let Some(why) = partial
                        && (!list.is_object() || !has_per_query_errors(val))
                    {
                        q_errors.push(format!("{host}: {why}"));
                    }
                }
                Err(why) => q_errors.push(format!("{host}: {why}")),
            }
        }
        q_errors.sort();
        q_errors.dedup();
        all_errors.extend(q_errors.iter().cloned());
        if !lists.is_empty() {
            any_query_ok = true;
            data[format!("l{i}")] = merge(&lists, query, &cursors, PAGE as usize);
            partial_errors.extend(q_errors);
        } else if !q_errors.is_empty() {
            data[format!("e{i}")] = q_errors.join("\n").into();
        }
    }
    if !any_query_ok && !queries.is_empty() {
        all_errors.sort();
        all_errors.dedup();
        if !all_errors.is_empty() {
            return Err(all_errors.join("\n"));
        }
    }
    partial_errors.sort();
    partial_errors.dedup();
    Ok((
        data,
        (!partial_errors.is_empty()).then(|| partial_errors.join("\n")),
    ))
}
