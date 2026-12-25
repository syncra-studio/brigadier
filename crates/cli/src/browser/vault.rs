//! Brigadier's encrypted browser credential store, sealed by a single 32-byte key held inside
//! Brigadier's one Keychain item (`brigadier_core::library::secrets`, key `browser_vault_key`).
//! Secrets stay in Rust and travel only to Electron's main process when filling a page field;
//! agents see only opaque ids, labels, sites and usernames.

use super::imports::Tally;
use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use base64::Engine;
use brigadier_browser_data::SavedLogin;
use brigadier_core::{self as core, library::secrets};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const KEY_ENTRY: &str = "browser_vault_key";
const NONCE_LEN: usize = 12;
const GRANT_TTL_MS: i64 = 30 * 24 * 60 * 60 * 1_000;
const MAX_ACTIVITY: usize = 200;

mod cli;
mod grants;
mod passkeys;
mod totp;

pub(super) use cli::run;
pub(crate) use grants::{add_site_grant, has_site_grant, record_activity};

/// In-memory cache of the unlocked 32-byte vault key per data directory so page navigations don't
/// hit macOS Keychain on every origin change.
static KEY_CACHE: Mutex<Option<(PathBuf, [u8; 32])>> = Mutex::new(None);

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CredentialItem {
    pub(crate) id: String,
    /// `login`, `secret`, `card`, or `note`.
    pub(crate) kind: String,
    pub(crate) label: String,
    pub(crate) origin: String,
    pub(crate) username: String,
    pub(crate) secret: String,
    /// Kept encrypted with the secret and never in a summary: notes may hold recovery codes.
    #[serde(default)]
    pub(crate) notes: String,
    /// An `otpauth://totp/...` URI or a bare base32 key; empty when none.
    #[serde(default)]
    pub(crate) otpauth: String,
    pub(crate) source: String,
    pub(crate) created_at_ms: i64,
    pub(crate) updated_at_ms: i64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CredentialGrant {
    pub(crate) id: String,
    pub(crate) item_id: String,
    pub(crate) label: String,
    pub(crate) site: String,
    pub(crate) created_at_ms: i64,
    pub(crate) last_used_ms: i64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CredentialActivity {
    pub(crate) at_ms: i64,
    pub(crate) agent: String,
    pub(crate) item_id: String,
    pub(crate) label: String,
    pub(crate) site: String,
    pub(crate) outcome: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct VaultData {
    items: Vec<CredentialItem>,
    grants: Vec<CredentialGrant>,
    activity: Vec<CredentialActivity>,
    /// Sites whose sign-ins are never offered a save, as `site_of` writes them.
    never_save: Vec<String>,
    passkeys: Vec<passkeys::PasskeyItem>,
}

fn vault_file(data: &Path) -> PathBuf {
    data.join("browser").join("vault.enc")
}

fn now_ms() -> i64 {
    brigadier_frames::log::now_ms() as i64
}

/// Normalizes a URL or host string to its lowercase host for matching.
pub(crate) fn site_of(origin: &str) -> String {
    let trimmed = origin.trim();
    let rest = trimmed
        .split_once("://")
        .map_or(trimmed, |(_, after)| after);
    let host = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    let host = host.rsplit_once('@').map_or(host, |(_, h)| h);
    let host = if let Some(after) = host.strip_prefix('[') {
        after.split_once(']').map_or(host, |(ip, _)| ip)
    } else {
        host.split(':').next().unwrap_or(host)
    };
    host.trim_start_matches("www.").to_ascii_lowercase()
}

/// Reads the 32-byte vault key from Brigadier's one Keychain item; creates one when `create` is true.
fn vault_key(data: &Path, create: bool) -> io::Result<Option<[u8; 32]>> {
    if secrets::walled() {
        return Ok(None);
    }
    if let Some((cached_dir, cached_key)) =
        KEY_CACHE.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        && cached_dir == data
    {
        return Ok(Some(*cached_key));
    }
    let payload = secrets::read(data)?;
    if let Some(encoded) = payload
        .get(KEY_ENTRY)
        .and_then(|v| v.get("key"))
        .and_then(Value::as_str)
    {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .map_err(|_| io::Error::other("Brigadier's credential vault key is unreadable"))?;
        let key: [u8; 32] = bytes
            .try_into()
            .map_err(|_| io::Error::other("Brigadier's credential vault key has wrong length"))?;
        *KEY_CACHE.lock().unwrap_or_else(|e| e.into_inner()) = Some((data.to_path_buf(), key));
        return Ok(Some(key));
    }
    if !create {
        return Ok(None);
    }
    let mut key = [0u8; 32];
    getrandom::fill(&mut key).map_err(|e| io::Error::other(format!("random key: {e}")))?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(key);
    secrets::update(data, |map| {
        map.insert(KEY_ENTRY.to_owned(), json!({"key": encoded}));
    })?;
    *KEY_CACHE.lock().unwrap_or_else(|e| e.into_inner()) = Some((data.to_path_buf(), key));
    Ok(Some(key))
}

/// The vault as it is on disk. Every write replaces `vault.enc` whole, so a read needs no lock.
fn load_unlocked(data: &Path) -> io::Result<VaultData> {
    let raw = match fs::read(vault_file(data)) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(VaultData::default()),
        raw => raw?,
    };
    if raw.len() <= NONCE_LEN {
        return Err(io::Error::other(
            "Brigadier's credential store is damaged (too short); refusing to overwrite it",
        ));
    }
    let Some(key) = vault_key(data, false)? else {
        if secrets::walled() {
            return Ok(VaultData::default());
        }
        return Err(io::Error::other(
            "Brigadier's credential vault key is missing from Keychain; refusing to overwrite existing vault",
        ));
    };
    let (nonce_bytes, ciphertext) = raw.split_at(NONCE_LEN);
    let nonce = Nonce::try_from(nonce_bytes)
        .map_err(|_| io::Error::other("Invalid credential store nonce"))?;
    let plain = Aes256Gcm::new(&key.into())
        .decrypt(&nonce, ciphertext)
        .map_err(|_| io::Error::other("Could not decrypt Brigadier's credential store"))?;
    serde_json::from_slice(&plain)
        .map_err(|_| io::Error::other("Brigadier's credential store is malformed"))
}

fn save_unlocked(data: &Path, vault: &VaultData) -> io::Result<()> {
    let Some(key) = vault_key(data, true)? else {
        return Err(io::Error::other(
            "Credentials cannot be saved in an isolated test instance without BRIGADIER_KEYCHAIN.",
        ));
    };
    let plain = serde_json::to_vec(vault)?;
    let mut nonce_bytes = [0u8; NONCE_LEN];
    getrandom::fill(&mut nonce_bytes).map_err(|e| io::Error::other(format!("nonce: {e}")))?;
    let nonce = Nonce::try_from(nonce_bytes.as_slice())
        .map_err(|_| io::Error::other("Invalid credential store nonce"))?;
    let cipher = Aes256Gcm::new(&key.into())
        .encrypt(&nonce, plain.as_slice())
        .map_err(|_| io::Error::other("Could not encrypt Brigadier's credential store"))?;
    let mut out = Vec::with_capacity(NONCE_LEN + cipher.len());
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&cipher);
    // Made 0600 before it holds a byte, then renamed over the vault; `mutate`'s lock makes it ours alone.
    let path = vault_file(data);
    let tmp = path.with_extension("enc.tmp");
    let _ = fs::remove_file(&tmp);
    let wrote = brigadier_frames::private(OpenOptions::new().write(true).create_new(true))
        .open(&tmp)
        .and_then(|mut file| file.write_all(&out))
        .and_then(|()| fs::rename(&tmp, &path));
    if wrote.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    wrote
}

/// Changes the vault under `browser/vault.lock`, an flock every process and thread waits on in turn.
fn mutate<T>(data: &Path, f: impl FnOnce(&mut VaultData) -> T) -> io::Result<T> {
    let _held = core::projects::lock(&data.join("browser"), "vault.lock")?;
    let mut vault = load_unlocked(data)?;
    let now = now_ms();
    vault.grants.retain(|g| now - g.last_used_ms < GRANT_TTL_MS);
    let result = f(&mut vault);
    save_unlocked(data, &vault)?;
    Ok(result)
}

/// Public summary of a credential item — NEVER contains the secret value.
pub(crate) fn summary(item: &CredentialItem) -> Value {
    json!({
        "id": item.id,
        "kind": item.kind,
        "label": item.label,
        "origin": item.origin,
        "site": site_of(&item.origin),
        "username": item.username,
        "hasTotp": !item.otpauth.is_empty(),
        "source": item.source,
        "createdAtMs": item.created_at_ms,
        "updatedAtMs": item.updated_at_ms,
    })
}

/// Lists credential summaries, optionally filtered to a site/origin. Never includes secrets.
pub(crate) fn list_summaries(data: &Path, origin_filter: Option<&str>) -> io::Result<Vec<Value>> {
    let vault = load_unlocked(data)?;
    let want = origin_filter.filter(|o| !site_of(o).is_empty());
    Ok(vault
        .items
        .iter()
        .filter(|item| match want {
            None => true,
            Some(page) => item.origin.is_empty() || same_site(&item.origin, page),
        })
        .map(summary)
        .collect())
}

/// A URL's or host's scheme and port: a bare host is https, a port left out its scheme's default.
fn scheme_port(origin: &str) -> Option<(String, u16)> {
    let trimmed = origin.trim();
    let (scheme, rest) = trimmed
        .split_once("://")
        .map_or(("https".to_owned(), trimmed), |(s, r)| {
            (s.to_ascii_lowercase(), r)
        });
    let host = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    let host = host.rsplit_once('@').map_or(host, |(_, h)| h);
    let port = match host.strip_prefix('[') {
        Some(after) => after.split_once("]:").map(|(_, p)| p),
        None => host.split_once(':').map(|(_, p)| p),
    };
    let port = match (port, scheme.as_str()) {
        (Some(p), _) => p.parse().ok()?,
        (None, "http") => 80,
        (None, "https") => 443,
        (None, _) => return None,
    };
    Some((scheme, port))
}

/// What agents may do with the vault, from Settings › Brigadier Vault: `grants`, `always-ask` or `off`.
pub(crate) fn access(data: &Path) -> &'static str {
    let settings = crate::settings::read(data);
    match settings["vault_agent_access"].as_str() {
        _ if settings["vault_enabled"] == false => "off",
        Some("off") => "off",
        Some("always-ask") => "always-ask",
        _ => "grants",
    }
}

/// Whether a login saved for `saved` belongs on `page`: the same scheme and port, and `same_host`.
fn same_site(saved: &str, page: &str) -> bool {
    let at = scheme_port(saved);
    at.is_some() && at == scheme_port(page) && same_host(&site_of(saved), &site_of(page))
}

/// Whether a login saved for host `host` belongs on host `want`: the same host or one under it.
/// Never a parent's, and never under an IP, `localhost` or a public suffix.
pub(crate) fn same_host(host: &str, want: &str) -> bool {
    // `psl` finds no registrable domain in a public suffix or a bare name like `localhost`.
    !host.is_empty()
        && (host == want
            || want.ends_with(&format!(".{host}"))
                && host.parse::<IpAddr>().is_err()
                && psl::domain_str(host).is_some())
}

/// Logins for a tab's page, for the user's own autofill: never one without a site.
pub(crate) fn for_origin(data: &Path, origin: &str) -> io::Result<Vec<Value>> {
    Ok(load_unlocked(data)?
        .items
        .iter()
        .filter(|i| i.kind == "login" && same_site(&i.origin, origin))
        .map(summary)
        .collect())
}

/// Every item with its secret, for the user's own export.
fn all_items(data: &Path) -> io::Result<Vec<CredentialItem>> {
    Ok(load_unlocked(data)?.items)
}

/// Adds browser or exported logins. One for the same site, port and username is already here: its password
/// changes only when the source's is known to be newer, and one that differs otherwise is said.
pub(crate) fn import_logins(
    data: &Path,
    source_name: &str,
    logins: &[SavedLogin],
) -> io::Result<Tally> {
    let mut tally = Tally::default();
    if logins.is_empty() {
        return Ok(tally);
    }
    mutate(data, |vault| {
        let key = |at: &str, user: &str| (scheme_port(at), site_of(at), user.to_ascii_lowercase());
        let mut known: HashMap<_, usize> = HashMap::new();
        for (at, item) in vault.items.iter().enumerate() {
            if item.kind == "login" {
                known.entry(key(&item.origin, &item.username)).or_insert(at);
            }
        }
        let had = vault.items.len();
        let now = now_ms();
        for login in logins {
            let site = site_of(&login.origin);
            if site.is_empty() || login.password.is_empty() {
                let why = if site.is_empty() {
                    "no_site"
                } else {
                    "no_password"
                };
                tally.left.add(why, 1);
                continue;
            }
            let changed = login.changed_ms.unwrap_or(now);
            let key = key(&login.origin, &login.username);
            if let Some(&at) = known.get(&key) {
                let item = &mut vault.items[at];
                let same = item.secret == login.password;
                let newer = login.changed_ms.is_some_and(|ms| ms > item.updated_at_ms);
                if !same && newer {
                    item.secret = login.password.clone();
                    item.updated_at_ms = changed;
                }
                match (at < had, same || newer) {
                    (true, true) => tally.already += 1,
                    (true, false) => tally.left.add("kept_yours", 1),
                    // The source has it twice.
                    (false, _) => tally.left.add("duplicate", 1),
                }
                continue;
            }
            known.insert(key, vault.items.len());
            vault.items.push(CredentialItem {
                id: format!("cred-{}", &core::adapters::uuid()[..12]),
                kind: "login".to_owned(),
                label: label_for("", &login.origin, &login.username),
                origin: login.origin.clone(),
                username: login.username.clone(),
                secret: login.password.clone(),
                notes: login.notes.clone(),
                otpauth: login.otpauth.clone(),
                source: source_name.to_owned(),
                created_at_ms: now,
                // When it last changed there, so a newer one from another browser still wins.
                updated_at_ms: changed.min(now),
            });
            tally.added += 1;
        }
        tally
    })
}

fn str_of<'a>(body: &'a Value, key: &str) -> Option<&'a str> {
    body.get(key).and_then(Value::as_str)
}

fn clean_kind(kind: &str) -> &str {
    match kind {
        "login" | "secret" | "card" | "note" => kind,
        _ => "secret",
    }
}

/// A label for an item left without one: its site and username, else its site.
fn label_for(label: &str, origin: &str, username: &str) -> String {
    let site = site_of(origin);
    match (label.trim(), site.is_empty(), username.trim()) {
        ("", false, "") => site,
        ("", false, user) => format!("{site} ({user})"),
        ("", true, _) => "Saved secret".to_owned(),
        (label, _, _) => label.to_owned(),
    }
}

/// Saves one new credential (from secure-form or manual entry) and returns its safe summary.
pub(crate) fn save_item(data: &Path, body: &Value) -> io::Result<Value> {
    let field = |key| str_of(body, key).unwrap_or("").trim().to_owned();
    let (origin, username) = (field("origin"), field("username"));
    let item = mutate(data, |vault| {
        let now = now_ms();
        let item = CredentialItem {
            id: format!("cred-{}", &core::adapters::uuid()[..12]),
            kind: clean_kind(str_of(body, "kind").unwrap_or("secret")).to_owned(),
            label: label_for(&field("label"), &origin, &username),
            origin,
            username,
            secret: str_of(body, "secret").unwrap_or("").to_owned(),
            notes: field("notes"),
            otpauth: field("otpauth"),
            source: str_of(body, "source").unwrap_or("Brigadier").to_owned(),
            created_at_ms: now,
            updated_at_ms: now,
        };
        vault.items.push(item.clone());
        item
    })?;
    Ok(summary(&item))
}

/// What a sign-in that just worked calls for: `ignore`, `save`, or `update` with the login it changes. Never a secret.
fn offer_check(data: &Path, body: &Value) -> io::Result<Value> {
    let vault = load_unlocked(data)?;
    let origin = str_of(body, "origin").unwrap_or("");
    let site = site_of(origin);
    let username = str_of(body, "username").unwrap_or("").trim();
    let secret = str_of(body, "secret").unwrap_or("");
    let same_user = |i: &CredentialItem| i.username.eq_ignore_ascii_case(username);
    let mut logins = vault.items.iter().filter(|i| i.kind == "login");
    // A page that names no one (a "confirm your password" step) is known by its password alone.
    let known = logins.clone().any(|i| {
        same_site(&i.origin, origin) && i.secret == secret && (username.is_empty() || same_user(i))
    });
    if site.is_empty() || secret.is_empty() || known || vault.never_save.contains(&site) {
        return Ok(json!({"ok": true, "status": "ignore", "site": site}));
    }
    // Only the very same host and port updates: a subdomain's login may be another account with the same name.
    Ok(
        match logins
            .find(|i| site_of(&i.origin) == site && same_site(&i.origin, origin) && same_user(i))
        {
            Some(i) => json!({"ok": true, "status": "update", "itemId": i.id, "site": site}),
            None => json!({"ok": true, "status": "save", "site": site}),
        },
    )
}

/// Changes the fields `body` names on item `id`; its summary, or `None` when there's no such item.
pub(crate) fn edit_item(data: &Path, id: &str, body: &Value) -> io::Result<Option<Value>> {
    mutate(data, |vault| {
        let item = vault.items.iter_mut().find(|i| i.id == id)?;
        if let Some(kind) = str_of(body, "kind") {
            item.kind = clean_kind(kind).to_owned();
        }
        for (key, slot) in [
            ("origin", &mut item.origin),
            ("username", &mut item.username),
            ("notes", &mut item.notes),
            ("otpauth", &mut item.otpauth),
        ] {
            if let Some(value) = str_of(body, key) {
                *slot = value.trim().to_owned();
            }
        }
        if let Some(secret) = str_of(body, "secret").filter(|s| !s.is_empty()) {
            item.secret = secret.to_owned();
        }
        if let Some(label) = str_of(body, "label") {
            item.label = label_for(label, &item.origin, &item.username);
        }
        item.updated_at_ms = now_ms();
        Some(summary(item))
    })
}

/// Internal lookup returning the item (including secret) ONLY for the trusted fill path in main.
pub(crate) fn get_item(data: &Path, id: &str) -> io::Result<Option<CredentialItem>> {
    let vault = load_unlocked(data)?;
    Ok(vault.items.into_iter().find(|i| i.id == id))
}
