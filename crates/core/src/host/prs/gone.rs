//! A deleted repository's PRs: nothing can ever read them again, so none of them is still open.

use super::super::{Gh, Kind, answer, bitbucket_auth, chat, find_cli, gitlab, others, token};
use super::{Pr, Read, Repo, kept, row_key_for_repo, same_scope};
use crate::adapters::encode;
use crate::host::{GH_SECS, NO_GH, sources::github_login_for};
use serde_json::Value;
use std::collections::BTreeMap;

impl Pr {
    /// `read` without the unmerged PRs it only kept because their repository can't be read, once
    /// the host says that repository isn't there. One it brings back is found again by its branch.
    pub(in crate::host) fn without_gone(&self, repo: &Repo, read: Read) -> Read {
        let (rows, why) = match &read {
            Ok((rows, Some(why))) => (rows.clone(), why),
            Err(why) => {
                let old = kept(&self.dir);
                if !same_scope(&old, repo, self.chat()) {
                    return read;
                }
                let rows = old["prs"].as_array().cloned().unwrap_or_default();
                (rows, why)
            }
            Ok((_, None)) => return read,
        };
        if !missing(why) && why != NO_GH {
            return read;
        }
        let mut asked: BTreeMap<String, bool> = BTreeMap::new();
        let mut stays = |row: &Value| {
            let Some((path, _)) = row_key_for_repo(row, repo, self.chat()) else {
                return true;
            };
            let path = path.unwrap_or_else(|| repo.path.clone());
            row["state"] == "merged"
                || !*(asked.entry(path)).or_insert_with_key(|path| self.gone(&repo.at(path)))
        };
        let left: Vec<Value> = rows.iter().filter(|row| stays(row)).cloned().collect();
        if left.len() == rows.len() {
            return read;
        }
        // Another repository's was the only trouble: this read is whole without it.
        let why = match read.is_ok() {
            true => chat::refused(why).filter(|why| !missing(why)),
            false => Some(why.clone()),
        };
        Ok((left, why))
    }

    /// Whether `repo` isn't there for any account signed in to its host. Signed out, offline, out
    /// of requests or refused is no answer.
    fn gone(&self, repo: &Repo) -> bool {
        match repo.kind {
            Kind::GitHub => {
                let Some(path) = find_cli("gh") else {
                    return false;
                };
                let pick = (self.account.as_deref()).and_then(|p| github_login_for(p, &repo.host));
                let logins = (pick.map(String::from).into_iter().map(Some))
                    .chain([None])
                    .chain(others(&repo.host).into_iter().map(Some));
                logins.into_iter().all(|login| {
                    let token = match &login {
                        Some(login) => match token(&path, &repo.host, login) {
                            Some(token) => Some(token),
                            None => return false,
                        },
                        None => None,
                    };
                    answer(&Gh::new(path.clone(), &repo.host, login, token), repo) == Some(404)
                })
            }
            // Signed out, GitLab answers 404 for a private project too.
            Kind::GitLab => {
                let get = |path: &str| gitlab::glab_json(&repo.host, "GET", path, None, GH_SECS);
                get(&format!("projects/{}", encode(&repo.path))).is_err_and(|why| missing(&why))
                    && get("user").is_ok()
            }
            Kind::Bitbucket => {
                bitbucket_auth::credential(&self.data, &repo.host, self.account.as_deref())
                    .is_some_and(|auth| {
                        let path = format!("repositories/{}", repo.path);
                        bitbucket_auth::api_raw(&auth, &repo.host, &path, GH_SECS)
                            .is_ok_and(|(status, _)| status == 404)
                    })
            }
            _ => false,
        }
    }
}

/// Whether a host's words say what was asked for isn't there.
fn missing(why: &str) -> bool {
    why.contains("Could not resolve to a Repository")
        || why.contains("404")
        || why.contains("Not Found")
}
