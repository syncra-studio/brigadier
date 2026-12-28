//! Bitbucket Cloud PR search identity resolution, query parameter building, and client-side matching [D1030].

use super::super::GH_SECS;
use super::super::bitbucket::{bb_login, bb_review_decision, bb_state};
use super::super::bitbucket_auth::{BbAccount, BbAuth, api_json};
use super::super::query::{Role, SearchQuery, State};
use super::paging::FETCH_PAGE_LEN;
use brigadier_frames::system::encode;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

/// Bitbucket Cloud list endpoints omit `reviewers` and `participants` unless added with `%2B`.
const FIELDS: &str = "%2Bvalues.reviewers,%2Bvalues.participants";
const USER_TTL: Duration = Duration::from_secs(5 * 60);
pub(super) const MISSING_IDENTITY: &str =
    "Bitbucket account identity is unavailable; sign in again to filter pull requests.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum EffectiveSort {
    CreatedAsc,
    CreatedDesc,
    UpdatedAsc,
    UpdatedDesc,
}

impl EffectiveSort {
    pub(super) fn from_query(sort: Option<&str>) -> Self {
        match sort {
            Some("created-asc") => Self::CreatedAsc,
            Some("created-desc") => Self::CreatedDesc,
            Some("updated-asc") => Self::UpdatedAsc,
            _ => Self::UpdatedDesc,
        }
    }

    fn bb_param(self) -> &'static str {
        match self {
            Self::CreatedAsc => "created_on",
            Self::CreatedDesc => "-created_on",
            Self::UpdatedAsc => "updated_on",
            Self::UpdatedDesc => "-updated_on",
        }
    }
}

#[derive(Clone, Debug, Default)]
pub(super) struct Identity {
    pub(super) account_id: Option<String>,
    pub(super) uuid: Option<String>,
}

type UserCache = Mutex<HashMap<(String, String), (Identity, Instant)>>;
static USER_CACHE: LazyLock<UserCache> = LazyLock::new(Mutex::default);

fn auth_cache_key(auth: &BbAuth, account: Option<&BbAccount>, host: &str) -> (String, String) {
    let acc = account.or(match auth {
        BbAuth::Token(a) => Some(a),
        BbAuth::Bkt(..) => None,
    });
    let who = acc
        .and_then(|a| {
            (!a.login.is_empty())
                .then_some(a.login.as_str())
                .or_else(|| (!a.email.is_empty()).then_some(a.email.as_str()))
        })
        .or_else(|| auth.viewer().filter(|s| !s.is_empty()))
        .unwrap_or("");
    (host.to_ascii_lowercase(), who.to_ascii_lowercase())
}

impl Identity {
    fn from_auth(auth: &BbAuth, account: Option<&BbAccount>) -> Self {
        let acc = account.or(match auth {
            BbAuth::Token(a) => Some(a),
            BbAuth::Bkt(..) => None,
        });
        let non_empty = |s: &str| (!s.is_empty()).then(|| s.to_string());
        let account_id = acc.and_then(|a| non_empty(&a.account_id));
        let uuid = acc.and_then(|a| non_empty(&a.uuid));
        Self { account_id, uuid }
    }

    pub(super) fn has_canonical(&self) -> bool {
        self.account_id.is_some() || self.uuid.is_some()
    }

    pub(super) fn selected(&self) -> Option<&str> {
        self.account_id.as_deref().or(self.uuid.as_deref())
    }

    fn merge(&mut self, other: &Identity) {
        if self.account_id.is_none() {
            self.account_id.clone_from(&other.account_id);
        }
        if self.uuid.is_none() {
            self.uuid.clone_from(&other.uuid);
        }
    }

    pub(super) fn is_me(&self, u: &Value) -> bool {
        if let (Some(mine), Some(theirs)) = (
            self.account_id.as_deref(),
            u["account_id"].as_str().filter(|s| !s.is_empty()),
        ) {
            return mine == theirs;
        }
        if let (Some(mine), Some(theirs)) = (
            self.uuid.as_deref(),
            u["uuid"].as_str().filter(|s| !s.is_empty()),
        ) {
            return mine.eq_ignore_ascii_case(theirs);
        }
        false
    }
}

pub(super) fn resolve_identity(
    auth: &BbAuth,
    account: Option<&BbAccount>,
    host: &str,
    needed: bool,
) -> (Identity, Option<String>) {
    let mut id = Identity::from_auth(auth, account);
    if !needed || id.has_canonical() {
        return (id, None);
    }
    let key = auth_cache_key(auth, account, host);
    let now = Instant::now();
    if let Some((cached, at)) = USER_CACHE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .cloned()
        && now.saturating_duration_since(at) < USER_TTL
        && cached.has_canonical()
    {
        id.merge(&cached);
        return (id, None);
    }
    match api_json(auth, host, "GET", "user", None, GH_SECS) {
        Ok(u) => {
            let fetched = Identity {
                account_id: u["account_id"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(String::from),
                uuid: u["uuid"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(String::from),
            };
            id.merge(&fetched);
            if id.has_canonical() {
                USER_CACHE
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(key, (id.clone(), now));
            }
            (id, None)
        }
        Err(e) => (id, Some(e)),
    }
}

pub(super) fn search_node(bb: &Value) -> Value {
    let state = match bb_state(bb) {
        "merged" => "MERGED",
        "closed" => "CLOSED",
        _ => "OPEN",
    };
    let author = bb_login(&bb["author"]);
    json!({
        "number": bb["id"],
        "url": bb["links"]["html"]["href"],
        "title": bb["title"],
        "state": state,
        "isDraft": bb["draft"] == true,
        "headRefName": bb["source"]["branch"]["name"],
        "headRefOid": bb["source"]["commit"]["hash"],
        "baseRefName": bb["destination"]["branch"]["name"],
        "createdAt": bb["created_on"],
        "updatedAt": bb["updated_on"],
        "mergedAt": (state == "MERGED").then(|| bb["updated_on"].clone()),
        "reviewDecision": bb_review_decision(bb),
        "additions": null,
        "deletions": null,
        "author": {"login": author},
        "commits": {"nodes": []},
        "comments": {"totalCount": bb["comment_count"].as_u64().unwrap_or(0)},
    })
}

fn bb_state_params(state: State) -> &'static str {
    match state {
        State::Open => "state=OPEN",
        State::Merged => "state=MERGED",
        State::Closed => "state=DECLINED&state=SUPERSEDED",
        State::All => "state=OPEN&state=MERGED&state=DECLINED&state=SUPERSEDED",
    }
}

fn bb_escape_q(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn bb_query_filter(q: &SearchQuery, id: &Identity, push_role: bool) -> Option<String> {
    let mut clauses: Vec<String> = Vec::new();
    if let Some(d) = q.draft {
        clauses.push(format!("draft={d}"));
    }
    if push_role {
        match q.role {
            Role::Authored => {
                if let Some(aid) = &id.account_id {
                    clauses.push(format!("author.account_id=\"{}\"", bb_escape_q(aid)));
                } else if let Some(uuid) = &id.uuid {
                    clauses.push(format!("author.uuid=\"{}\"", bb_escape_q(uuid)));
                }
            }
            Role::ReviewRequested => {
                if let Some(aid) = &id.account_id {
                    let esc = bb_escape_q(aid);
                    clauses.push(format!(
                        "reviewers.account_id=\"{esc}\" AND author.account_id!=\"{esc}\""
                    ));
                } else if let Some(uuid) = &id.uuid {
                    let esc = bb_escape_q(uuid);
                    clauses.push(format!(
                        "reviewers.uuid=\"{esc}\" AND author.uuid!=\"{esc}\""
                    ));
                }
            }
            Role::TeamReviewRequested | Role::Involves | Role::Any => {}
        }
    }
    (!clauses.is_empty()).then(|| clauses.join(" AND "))
}

pub(super) fn bb_base_qs(q: &SearchQuery, id: &Identity, push_role: bool) -> String {
    let mut qs = format!(
        "{}&sort={}&fields={FIELDS}&pagelen={FETCH_PAGE_LEN}",
        bb_state_params(q.state),
        EffectiveSort::from_query(q.sort.as_deref()).bb_param(),
    );
    if let Some(filter) = bb_query_filter(q, id, push_role) {
        qs.push_str("&q=");
        qs.push_str(&encode(&filter));
    }
    qs
}

pub(super) fn matches_query(
    bb: &Value,
    q: &SearchQuery,
    id: &Identity,
    skip_author_check: bool,
) -> bool {
    if let Some(d) = q.draft
        && (bb["draft"] == true) != d
    {
        return false;
    }
    if !q.text.is_empty() {
        let needle = q.text.to_ascii_lowercase();
        let hay = format!(
            "{} {} {}",
            bb["title"].as_str().unwrap_or(""),
            bb["source"]["branch"]["name"].as_str().unwrap_or(""),
            bb["id"]
        )
        .to_ascii_lowercase();
        if !needle.split_whitespace().all(|w| hay.contains(w)) {
            return false;
        }
    }
    match q.role {
        Role::Authored => skip_author_check || id.is_me(&bb["author"]),
        Role::ReviewRequested => {
            !id.is_me(&bb["author"])
                && (bb["reviewers"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|u| id.is_me(u))
                    || bb["participants"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .any(|p| p["role"] == "REVIEWER" && id.is_me(&p["user"])))
        }
        Role::TeamReviewRequested => false,
        Role::Involves => {
            id.is_me(&bb["author"])
                || bb["reviewers"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|u| id.is_me(u))
                || bb["participants"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|p| id.is_me(&p["user"]))
        }
        Role::Any => true,
    }
}
