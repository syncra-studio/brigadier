//! Agents' 30-day site grants and the log of their fills, kept inside the vault.

use super::{CredentialActivity, CredentialGrant, GRANT_TTL_MS, MAX_ACTIVITY, VAULT_LOCK};
use super::{load_unlocked, mutate, now_ms, site_of};
use brigadier_core as core;
use std::io;
use std::path::Path;

/// Whether `item_id` has an active site-wide grant on `site` (only allowed for logins, 30-day TTL).
pub(crate) fn has_site_grant(data: &Path, item_id: &str, site: &str) -> bool {
    let target = site_of(site);
    if target.is_empty() {
        return false;
    }
    let Ok(_guard) = VAULT_LOCK.lock() else {
        return false;
    };
    let Ok(vault) = load_unlocked(data) else {
        return false;
    };
    let Some(item) = vault.items.iter().find(|i| i.id == item_id) else {
        return false;
    };
    if item.kind != "login" {
        return false;
    }
    let now = now_ms();
    vault
        .grants
        .iter()
        .any(|g| g.item_id == item_id && g.site == target && now - g.last_used_ms < GRANT_TTL_MS)
}

pub(crate) fn add_site_grant(
    data: &Path,
    item_id: &str,
    label: &str,
    site: &str,
) -> io::Result<()> {
    let target = site_of(site);
    if target.is_empty() {
        return Ok(());
    }
    mutate(data, |vault| {
        let now = now_ms();
        if let Some(existing) = vault
            .grants
            .iter_mut()
            .find(|g| g.item_id == item_id && g.site == target)
        {
            existing.last_used_ms = now;
            return;
        }
        vault.grants.push(CredentialGrant {
            id: format!("grant-{}", &core::adapters::uuid()[..10]),
            item_id: item_id.to_owned(),
            label: label.to_owned(),
            site: target,
            created_at_ms: now,
            last_used_ms: now,
        });
    })
}

pub(crate) fn record_activity(
    data: &Path,
    agent: &str,
    item_id: &str,
    label: &str,
    site: &str,
    outcome: &str,
) {
    let target = site_of(site);
    let _ = mutate(data, |vault| {
        let now = now_ms();
        if outcome == "filled"
            && let Some(grant) = vault
                .grants
                .iter_mut()
                .find(|g| g.item_id == item_id && g.site == target)
        {
            grant.last_used_ms = now;
        }
        vault.activity.insert(
            0,
            CredentialActivity {
                at_ms: now,
                agent: agent.to_owned(),
                item_id: item_id.to_owned(),
                label: label.to_owned(),
                site: target,
                outcome: outcome.to_owned(),
            },
        );
        vault.activity.truncate(MAX_ACTIVITY);
    });
}
