//! PR attachment persistence and repository-scoped resolution [D169].

use super::super::prs::{Key, kept, key_for_repo, row_ref};
use super::super::view::{keep, read_kept};
use super::super::{Kind, Pr, Repo, err, hosted_slug, qualified, slug};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

impl Pr {
    /// Ties PR `at#number` to the session, so its card lists it, or unties it (Undo) [D169]. Only a
    /// PR on the session's own server can be attached: its card reads one server.
    pub fn attach(&self, at: &str, number: u64, on: bool) -> io::Result<()> {
        let full = at.trim().to_ascii_lowercase();
        if number == 0 || !hosted_slug(&full) {
            return err("A PR is named host/owner/name#n.");
        }
        if on {
            let Some(repo) = self.repo.as_ref() else {
                return err("This remote's host isn't one Brigadier knows.");
            };
            let host = full.split_once('/').map_or("", |(h, _)| h);
            if !host.eq_ignore_ascii_case(&repo.host) {
                return err(format!("Only a PR on {} can be attached here.", repo.host));
            }
        }
        let one = self.one();
        let _held = one.lock().unwrap_or_else(|e| e.into_inner());
        let mut all = attached(&self.dir);
        let explicit = all.iter().any(|(r, n)| {
            *n == number
                && r.as_deref()
                    .is_some_and(|s| s.trim().eq_ignore_ascii_case(&full))
        });
        let need_kept = !on || (!explicit && all.iter().any(|(_, n)| *n == number));
        let mut prs = if need_kept {
            kept(&self.dir)
        } else {
            Value::Null
        };
        let before = all.len();
        all.retain(|k| {
            k.1 != number
                || !match k.0.as_deref().map(str::trim) {
                    Some(r) if r.eq_ignore_ascii_case(&full) => true,
                    _ => !explicit && resolve_attached(k, &prs).as_deref() == Some(full.as_str()),
                }
        });
        if on {
            all.push((Some(full), number));
        } else {
            // Its row goes with it; the next read brings it back only if the session touched it.
            let scope = kept_repo(&prs);
            let target = format!("{full}#{number}");
            let changed = prs["prs"].as_array_mut().is_some_and(|rows| {
                let before_rows = rows.len();
                rows.retain(|r| row_ref(r, scope.as_ref()).as_deref() != Some(target.as_str()));
                rows.len() != before_rows
            });
            if changed {
                self.save(&prs);
            }
        }
        if on || all.len() != before {
            keep(&self.dir.join("attached.json"), &json!(all));
        }
        Ok(())
    }
}

/// The PRs tied to a session by Attach [D169].
fn attached(dir: &Path) -> Vec<Key> {
    serde_json::from_value(read_kept(dir.join("attached.json"))).unwrap_or_default()
}

/// Attached PRs resolved to lowercase `host/path` keys without writing upgrades to disk; safe
/// for discovery before taking the per-session lock.
pub(in super::super) fn peek_resolved_attached(dir: &Path, kept: &Value) -> Vec<Key> {
    attached(dir)
        .iter()
        .filter_map(|k| resolve_attached(k, kept).map(|full| (Some(full), k.1)))
        .collect()
}

/// Attached PRs resolved to lowercase `host/path` keys; confidently resolved legacy keys are
/// upgraded on disk once while unresolved legacy keys are preserved untouched. Callers must hold
/// `Pr::one()`.
pub(in super::super) fn resolved_attached(dir: &Path, kept: &Value) -> Vec<Key> {
    let all = attached(dir);
    if all.is_empty() {
        return Vec::new();
    }
    let mut upgraded: Vec<Key> = Vec::with_capacity(all.len());
    let mut changed = false;
    let mut resolved = Vec::new();
    let has_full = |list: &[Key], full: &str, num: u64| {
        list.iter().any(|(r, n)| {
            *n == num
                && r.as_deref()
                    .is_some_and(|s| s.trim().eq_ignore_ascii_case(full))
        })
    };
    for (i, k) in all.iter().enumerate() {
        if let Some(full) = resolve_attached(k, kept) {
            let same =
                k.0.as_deref()
                    .is_some_and(|s| s.trim().eq_ignore_ascii_case(&full));
            if same {
                upgraded.push(k.clone());
            } else {
                changed = true;
                if !has_full(&upgraded, &full, k.1) && !has_full(&all[i + 1..], &full, k.1) {
                    upgraded.push((Some(full.clone()), k.1));
                }
            }
            resolved.push((Some(full), k.1));
        } else {
            upgraded.push(k.clone());
        }
    }
    if changed {
        keep(&dir.join("attached.json"), &json!(upgraded));
    }
    resolved
}

/// Attached PRs scoped to `repo`; legacy keys resolve only from kept `prs.json` evidence.
pub(in super::super) fn attached_for(
    dir: &Path,
    repo: &Repo,
    chat: bool,
    kept: &Value,
) -> Vec<Key> {
    resolved_attached(dir, kept)
        .into_iter()
        .filter_map(|k| key_for_repo(k, repo, chat))
        .collect()
}

fn kept_repo(kept: &Value) -> Option<Repo> {
    let s = kept["repo"].as_str()?.trim();
    let (host, path) = s.split_once('/').unwrap_or((s, ""));
    (!host.is_empty()).then(|| Repo {
        kind: Kind::GitHub,
        host: host.into(),
        path: path.into(),
    })
}

/// Resolves an attachment to lowercase `host/path`; legacy keys need unambiguous kept rows.
fn resolve_attached((other, n): &Key, kept: &Value) -> Option<String> {
    if *n == 0 {
        return None;
    }
    let (want, hosted) = match other.as_deref().map(str::trim) {
        None => (None, false),
        Some(r) if hosted_slug(r) && !slug(r) => return Some(r.to_ascii_lowercase()),
        Some(r) if slug(r) => (Some(r), hosted_slug(r)),
        _ => return None,
    };
    let scope = kept_repo(kept);
    let mut found: Option<String> = None;
    let mut ambiguous = false;
    for row in kept["prs"].as_array().into_iter().flatten() {
        let Some((full, rn)) = row_ref(row, scope.as_ref()).and_then(|r| qualified(&r)) else {
            continue;
        };
        if rn != *n {
            continue;
        }
        match want {
            None => {
                if !row["repo"].is_null() {
                    continue;
                }
                if let Some(s) = scope.as_ref()
                    && (s.path.is_empty() || !full.eq_ignore_ascii_case(&s.key()))
                {
                    continue;
                }
            }
            Some(p) => {
                if hosted && full.eq_ignore_ascii_case(p) {
                    return Some(full);
                }
                if !full
                    .split_once('/')
                    .is_some_and(|(_, rp)| rp.eq_ignore_ascii_case(p))
                {
                    continue;
                }
            }
        }
        if found
            .as_ref()
            .is_some_and(|prev| prev.as_str() != full.as_str())
        {
            ambiguous = true;
            continue;
        }
        found = Some(full);
    }
    if ambiguous {
        return None;
    }
    found.or_else(|| {
        hosted
            .then_some(want)
            .flatten()
            .map(str::to_ascii_lowercase)
    })
}
