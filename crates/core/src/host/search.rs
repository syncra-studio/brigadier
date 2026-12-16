//! The Pull requests tab's list [D258, D609]: a GitHub search of the session's repository,
//! a page of 30 at a time with Load more, each query's last read kept in
//! `pr/search.json` in the session's folder so the tab paints it at once [D207].

use super::bitbucket_auth::{self, BbAccount, BbAuth};
use super::cache::auth_issue;
use super::prs::mark;
use super::query::{merge, search_row};
use super::view::{keep, read_kept};
use super::{Gh, Kind, Pr, Repo, accounts, err, find_cli, gh, graphql, token};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};

/// The page size [D609].
const PAGE: u32 = 30;
/// Proposed: the last reads of this many queries are kept, enough for the Pull Requests inbox's
/// views (three queries each, per state, account and project) to paint again after a relaunch [D262].
const KEPT: usize = 60;

/// A row's fields [D613].
const ROW: &str = "number url title state isDraft mergeable mergeStateStatus reviewDecision mergedAt openThreads: reviewThreads(first: 50) { nodes { isResolved isOutdated } } headRefName baseRefName createdAt updatedAt additions deletions author { login avatarUrl } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }";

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

/// Whether a search nobody is waiting for waits: an account the page reads as has little left to spend.
pub fn search_waits() -> bool {
    let home = Repo {
        kind: Kind::GitHub,
        host: "github.com".into(),
        path: String::new(),
    };
    (accounts::logins(&accounts::GH, &home.host).iter())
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
        // The one account's host, when only one is read: its errors don't name it.
        let mut only = String::new();
        let (read, home) = match self.repo.as_ref().filter(|r| r.supports_prs()) {
            _ if self.id == super::REVIEW => {
                (self.search_accounts(queries, after, &mut only), page)
            }
            Some(repo) if self.scope.len() > 1 => {
                (self.search_hosts(repo, queries, after), repo.at(""))
            }
            Some(repo) => (self.search_hosts(repo, queries, after), repo.clone()),
            None => {
                return err("Only GitHub, GitLab, and Bitbucket pull requests can be searched.");
            }
        };
        let one = self.one();
        let _held = one.lock().unwrap_or_else(|e| e.into_inner());
        let reader = self.account.as_deref().filter(|_| self.id == super::REVIEW);
        let keys: Vec<String> = queries.iter().map(|q| kept_key(q, reader)).collect();
        let mut found: Vec<Value> = (keys.iter().enumerate())
            .map(|(i, query)| {
                let was = kept_search(&self.dir, query);
                match &read {
                    Ok((data, partial)) => {
                        let list = &data[format!("l{i}")];
                        if !list.is_object() {
                            let why = data[format!("e{i}")]
                                .as_str()
                                .or(partial.as_deref())
                                .unwrap_or("The search failed.");
                            if was.is_null() {
                                return json!({"query": query, "okAt": null, "error": why, "prs": [], "next": null});
                            }
                            let mut next = was;
                            next["error"] = why.into();
                            return next;
                        }
                        let page = (list["nodes"].as_array().into_iter().flatten())
                            .filter(|p| p["number"].is_u64())
                            .map(|p| mark(search_row(p), &home));
                        // A next page joins what's kept; a first page starts it again.
                        let prs: Vec<Value> = match after {
                            Some(_) => (was["prs"].as_array().into_iter().flatten().cloned())
                                .chain(page)
                                .collect(),
                            None => page.collect(),
                        };
                        let info = &list["pageInfo"];
                        let next = (info["hasNextPage"] == true).then(|| info["endCursor"].clone());
                        json!({"query": query, "okAt": now_ms(), "error": partial, "prs": prs, "next": next})
                    }
                    Err(why) if was.is_null() => {
                        json!({"query": query, "okAt": null, "error": why, "prs": [], "next": null})
                    }
                    // The rows already read stay, with why the next didn't come.
                    Err(why) => {
                        let mut next = was;
                        next["error"] = why.clone().into();
                        next
                    }
                }
            })
            .collect();
        for read in &mut found {
            let host = if only.is_empty() { &home.host } else { &only };
            read["authIssue"] = auth_issue(host, &read["error"]);
        }
        let all = read_kept(path(&self.dir));
        let older = (all["queries"].as_array().into_iter().flatten())
            .filter(|q| !keys.iter().any(|n| q["query"] == *n))
            .cloned();
        let kept: Vec<Value> = found.iter().cloned().chain(older).take(KEPT).collect();
        keep(&path(&self.dir), &json!({"queries": kept}));
        Ok(found)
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
        let mut hosts: BTreeMap<&str, Vec<&Repo>> = BTreeMap::new();
        for repo in self
            .scope
            .iter()
            .chain(self.scope.is_empty().then_some(repo))
        {
            hosts.entry(&repo.host).or_default().push(repo);
        }
        let keys: Vec<String> = hosts.keys().map(|h| h.to_string()).collect();
        let read = |host: &str, cursor: Option<&str>, many: bool| {
            self.search_host(&hosts[host], queries, cursor, many)
        };
        each(&keys, read, queries, after)
    }

    /// The Code Review page's search [D159, D1030]: searches every signed-in GitHub, GitLab, and
    /// Bitbucket account in parallel and merges their rows. `only` is set to the host when there's one.
    fn search_accounts(
        &self,
        queries: &[&str],
        after: Option<&str>,
        only: &mut String,
    ) -> Result<(Value, Option<String>), String> {
        enum Source {
            GitHub(Gh, Repo),
            GitLab(String, String),
            Bitbucket(Box<(BbAuth, Option<BbAccount>, String)>),
        }
        let wanted = |forge: &str, login: &str| {
            self.account.as_deref().is_none_or(|one| {
                one.eq_ignore_ascii_case(login)
                    || one.eq_ignore_ascii_case(&format!("{forge}:{login}"))
            })
        };
        let mut sources: BTreeMap<String, Source> = BTreeMap::new();
        if let Some(path) = find_cli("gh") {
            let host = "github.com";
            let home = Repo {
                kind: Kind::GitHub,
                host: host.into(),
                path: String::new(),
            };
            for login in accounts::logins(&accounts::GH, host) {
                if wanted("github", &login)
                    && let Some(tok) = token(&path, host, &login)
                {
                    let key = format!("github:{login}");
                    let g = Gh::new(path.clone(), host, Some(login), Some(tok));
                    sources.insert(key, Source::GitHub(g, home.clone()));
                }
            }
        }
        if find_cli("glab").is_some() {
            let mut gl_hosts = accounts::hosts(&accounts::GLAB);
            if !gl_hosts
                .iter()
                .any(|h| h.eq_ignore_ascii_case("gitlab.com"))
            {
                gl_hosts.push("gitlab.com".into());
            }
            for host in gl_hosts {
                for login in accounts::logins(&accounts::GLAB, &host) {
                    if wanted("gitlab", &login) {
                        sources.insert(
                            format!("gitlab:{host}:{login}"),
                            Source::GitLab(host.clone(), login),
                        );
                    }
                }
            }
        }
        let bb_accs = bitbucket_auth::accounts(&self.data);
        if !bb_accs.is_empty() {
            for acc in bb_accs {
                if wanted("bitbucket", &acc.login) {
                    let key = format!("bitbucket:{}", acc.login);
                    let host = acc.host.clone();
                    sources.insert(
                        key,
                        Source::Bitbucket(Box::new((BbAuth::Token(acc.clone()), Some(acc), host))),
                    );
                }
            }
        } else if let Some(bkt) = find_cli("bkt") {
            for login in accounts::logins(&accounts::BKT, bitbucket_auth::HOST) {
                if wanted("bitbucket", &login) {
                    let key = format!("bitbucket:{login}");
                    sources.insert(
                        key,
                        Source::Bitbucket(Box::new((
                            BbAuth::Bkt(bkt.clone(), Some(login)),
                            None,
                            bitbucket_auth::HOST.into(),
                        ))),
                    );
                }
            }
        }
        if sources.is_empty() {
            if let Some(one) = &self.account {
                return Err(format!("No signed-in forge account found for {one}."));
            }
            let has_gh_env = std::env::var_os("GH_TOKEN").is_some()
                || std::env::var_os("GITHUB_TOKEN").is_some();
            if has_gh_env && let Some(path) = find_cli("gh") {
                let home = Repo {
                    kind: Kind::GitHub,
                    host: "github.com".into(),
                    path: String::new(),
                };
                sources.insert(
                    String::new(),
                    Source::GitHub(Gh::new(path, "github.com", None, None), home),
                );
            } else {
                return Err("Connect GitHub, GitLab, or Bitbucket to load pull requests.".into());
            }
        }
        if let (Some(one), 1) = (sources.values().next(), sources.len()) {
            only.clone_from(match one {
                Source::GitHub(_, Repo { host, .. }) | Source::GitLab(host, _) => host,
                Source::Bitbucket(bb) => &bb.2,
            });
        }
        let keys: Vec<String> = sources.keys().cloned().collect();
        let read = |key: &str, cursor: Option<&str>, many: bool| match &sources[key] {
            Source::GitHub(g, home) => self.search_as(g, home, "is:pr", queries, cursor, many),
            Source::GitLab(host, login) => {
                super::gitlab_search::search_account(host, login, queries, cursor)
            }
            Source::Bitbucket(bb) => {
                let (auth, acc, host) = bb.as_ref();
                super::bitbucket_search::search_account(auth, acc.as_ref(), host, queries, cursor)
            }
        };
        each(&keys, read, queries, after)
    }
}

/// Reads each source (a server, or an account) concurrently and merges their pages, preserving
/// successful sources when a subset fails; one source is read as is.
fn each(
    keys: &[String],
    read: impl Fn(&str, Option<&str>, bool) -> Result<(Value, Option<String>), String> + Sync,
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
    let mut data = json!({});
    let mut errors = Vec::new();
    let mut any_ok = false;
    for (host, res) in &reads {
        match res {
            Ok((_, partial)) => {
                any_ok = true;
                if let Some(why) = partial {
                    errors.push(format!("{host}: {why}"));
                }
            }
            Err(why) => errors.push(format!("{host}: {why}")),
        }
    }
    if !any_ok {
        errors.sort();
        errors.dedup();
        return Err(errors.join("\n"));
    }
    for (i, query) in queries.iter().enumerate() {
        let mut lists = Vec::new();
        for (host, res) in &reads {
            if let Ok((val, _)) = res {
                let list = &val[format!("l{i}")];
                if list.is_object() {
                    lists.push((*host, list));
                }
            }
        }
        if !lists.is_empty() {
            data[format!("l{i}")] = merge(&lists, query, &cursors, PAGE as usize);
        }
    }
    errors.sort();
    errors.dedup();
    Ok((data, (!errors.is_empty()).then(|| errors.join("\n"))))
}
