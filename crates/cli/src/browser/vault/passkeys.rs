//! The passkeys Brigadier Vault keeps: each key is made, kept and used here, and never leaves, not in a summary nor
//! an export. Main asks for Touch ID first and says whether it was given.

use super::{VAULT_LOCK, VaultData, load_unlocked, mutate, now_ms};
use crate::browser::passkeys::{
    Ask, Created, ES256, Refusal, b64, cose_es256, created, signed, spki, unb64,
};
use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io;
use std::path::Path;

const USER_PRESENT: u8 = 0x01;
const USER_VERIFIED: u8 = 0x04;
const KEY_INCLUDED: u8 = 0x40;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PasskeyItem {
    /// 32 random bytes, base64url, as are `user_id` and `private_key`.
    pub(super) credential_id: String,
    rp_id: String,
    rp_name: String,
    origin: String,
    user_id: String,
    user_name: String,
    user_display_name: String,
    /// The P-256 scalar. Kept encrypted with the vault and never in a summary.
    private_key: String,
    sign_count: u32,
    discoverable: bool,
    created_at_ms: i64,
    last_used_ms: i64,
}

impl PasskeyItem {
    pub(super) fn summary(&self) -> Value {
        json!({
            "id": self.credential_id, "rpId": self.rp_id, "rpName": self.rp_name, "origin": self.origin,
            "userName": self.user_name, "userDisplayName": self.user_display_name,
            "createdAtMs": self.created_at_ms, "lastUsedMs": self.last_used_ms,
        })
    }
}

/// The request as main passes it on: whether Touch ID was given, and for a sign-in the passkey the user picked.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultAsk {
    #[serde(flatten)]
    ask: Ask,
    #[serde(default)]
    user_verified: bool,
    #[serde(default)]
    credential_id: String,
}

fn random() -> io::Result<[u8; 32]> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| io::Error::other(format!("random key: {e}")))?;
    Ok(bytes)
}

fn auth_data(rp_id: &str, verified: bool, more: u8, count: u32) -> Vec<u8> {
    let verified = if verified { USER_VERIFIED } else { 0 };
    let mut out = Sha256::digest(rp_id.as_bytes()).to_vec();
    out.push(USER_PRESENT | verified | more);
    out.extend_from_slice(&count.to_be_bytes());
    out
}

/// The vault's passkeys that can answer a sign-in, newest use first.
fn matching<'a>(vault: &'a VaultData, ask: &Ask, rp_id: &str) -> Vec<&'a PasskeyItem> {
    let allowed = &ask.options.allow_credentials;
    let mut found: Vec<&PasskeyItem> = (vault.passkeys.iter())
        .filter(|p| p.rp_id == rp_id)
        .filter(|p| match allowed.is_empty() {
            true => p.discoverable,
            false => allowed.iter().any(|a| a.id == p.credential_id),
        })
        .collect();
    found.sort_by_key(|p| std::cmp::Reverse(p.last_used_ms));
    found
}

fn check_verified(given: &VaultAsk) -> Result<(), Refusal> {
    match given.ask.verification() == "required" && !given.user_verified {
        true => Err(Refusal::new(
            "NotAllowedError",
            "This site needs Touch ID, which isn't available here.",
        )),
        false => Ok(()),
    }
}

/// What a request calls for, before anything is asked of the user: its site, and the passkeys that answer it.
fn look(vault: &VaultData, given: &VaultAsk) -> Result<Value, Refusal> {
    let rp_id = given.ask.rp_id()?;
    let passkeys: Vec<Value> = match given.ask.create {
        true => vec![],
        false => (matching(vault, &given.ask, &rp_id).iter())
            .map(|p| p.summary())
            .collect(),
    };
    let vault = !given.ask.create || given.ask.algorithms().contains(&ES256);
    let required = given.ask.verification() == "required";
    Ok(json!({"rpId": rp_id, "passkeys": passkeys, "vault": vault, "verify": required}))
}

fn create(vault: &mut VaultData, given: &VaultAsk) -> io::Result<Result<Value, Refusal>> {
    let (ask, options) = (&given.ask, &given.ask.options);
    let checked = || {
        let rp_id = ask.rp_id()?;
        check_verified(given)?;
        if !ask.algorithms().contains(&ES256) {
            let why = "This site takes no kind of passkey Brigadier Vault can make.";
            return Err(Refusal::new("NotSupportedError", why));
        }
        let known = |p: &PasskeyItem| {
            p.rp_id == rp_id
                && (options.exclude_credentials.iter()).any(|e| e.id == p.credential_id)
        };
        if vault.passkeys.iter().any(known) {
            let why = "Brigadier Vault already has a passkey for this account.";
            return Err(Refusal::new("InvalidStateError", why));
        }
        let user = unb64(&options.user.id)?;
        if user.is_empty() || user.len() > 64 {
            let why = "The site named no account for this passkey.";
            return Err(Refusal::new("TypeError", why));
        }
        Ok((rp_id, b64(&user), ask.client_data()?))
    };
    let (rp_id, user_id, client_data) = match checked() {
        Ok(checked) => checked,
        Err(refusal) => return Ok(Err(refusal)),
    };
    let id = random()?;
    // Nearly every 32 bytes are a key; the few that aren't are drawn again.
    let (scalar, key) = loop {
        let scalar = random()?;
        if let Ok(key) = SigningKey::from_slice(&scalar) {
            break (scalar, key);
        }
    };
    let point = key.verifying_key().to_sec1_point(false);
    let point = point.as_bytes();
    let mut data = auth_data(&rp_id, given.user_verified, KEY_INCLUDED, 0);
    // No maker's id: 16 zero bytes, as `none` attestation has it.
    data.extend_from_slice(&[0; 16]);
    data.extend_from_slice(&(id.len() as u16).to_be_bytes());
    data.extend_from_slice(&id);
    data.extend_from_slice(&cose_es256(point));
    let now = now_ms();
    // One passkey an account, as an authenticator keeps it: a new one takes the old one's place.
    (vault.passkeys).retain(|p| p.rp_id != rp_id || p.user_id != user_id);
    vault.passkeys.push(PasskeyItem {
        credential_id: b64(&id),
        rp_id,
        rp_name: options.rp.name.clone(),
        origin: ask.origin.clone(),
        user_id,
        user_name: options.user.name.clone(),
        user_display_name: options.user.display_name.clone(),
        private_key: b64(&scalar),
        sign_count: 0,
        discoverable: true,
        created_at_ms: now,
        last_used_ms: now,
    });
    let new = Created {
        id: &id,
        auth_data: &data,
        alg: ES256,
        spki: spki(ES256, &point[1..33], Some(&point[33..])),
        transports: &["internal"],
        extensions: ask.created_extensions(true),
    };
    Ok(Ok(created(&new, &client_data)))
}

fn sign(vault: &mut VaultData, given: &VaultAsk) -> Result<Value, Refusal> {
    let rp_id = given.ask.rp_id()?;
    check_verified(given)?;
    let client_data = given.ask.client_data()?;
    let gone = || {
        Refusal::new(
            "NotAllowedError",
            "This passkey is no longer in Brigadier Vault.",
        )
    };
    if !(matching(vault, &given.ask, &rp_id).iter()).any(|p| p.credential_id == given.credential_id)
    {
        return Err(gone());
    }
    let passkey = (vault.passkeys.iter_mut())
        .find(|p| p.credential_id == given.credential_id)
        .ok_or_else(gone)?;
    let key = SigningKey::from_slice(&unb64(&passkey.private_key)?)
        .map_err(|_| Refusal::new("UnknownError", "This passkey's key can't be read."))?;
    passkey.sign_count = passkey.sign_count.saturating_add(1);
    passkey.last_used_ms = now_ms();
    let data = auth_data(&rp_id, given.user_verified, 0, passkey.sign_count);
    let covered = [&data[..], &Sha256::digest(&client_data)].concat();
    let signature: Signature = key.sign(&covered);
    Ok(signed(
        &unb64(&passkey.credential_id)?,
        &data,
        signature.to_der().as_bytes(),
        Some(&unb64(&passkey.user_id)?),
        &client_data,
        true,
    ))
}

/// A site turned down is an answer, for its page to hear, not a failure of the command.
fn answer(result: Result<Value, Refusal>) -> Value {
    match result {
        Ok(value) => json!({"ok": true, "answer": value}),
        Err(refusal) => json!({"ok": true, "refused": refusal.json()}),
    }
}

/// `passkey-list | passkey-look JSON | passkey-create JSON | passkey-get JSON | passkey-delete ID`
pub(super) fn run(data: &Path, verb: &str, args: &[String]) -> io::Result<Value> {
    if verb == "passkey-list" {
        let _guard = VAULT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let vault = load_unlocked(data)?;
        let passkeys: Vec<Value> = vault.passkeys.iter().map(PasskeyItem::summary).collect();
        return Ok(json!({"ok": true, "passkeys": passkeys}));
    }
    let given = crate::arg(args, 1)?;
    if verb == "passkey-delete" {
        let removed = mutate(data, |vault| {
            let before = vault.passkeys.len();
            vault.passkeys.retain(|p| p.credential_id != given);
            vault.passkeys.len() < before
        })?;
        return Ok(json!({"ok": true, "removed": removed}));
    }
    let Ok(given) = serde_json::from_str::<VaultAsk>(given) else {
        let why = "The site sent a passkey request that can't be read.";
        return Ok(answer(Err(Refusal::new("TypeError", why))));
    };
    match verb {
        "passkey-look" => {
            let _guard = VAULT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            Ok(answer(look(&load_unlocked(data)?, &given)))
        }
        "passkey-create" => Ok(answer(mutate(data, |vault| create(vault, &given))??)),
        "passkey-get" => Ok(answer(mutate(data, |vault| sign(vault, &given))?)),
        _ => Err(io::Error::other("No such passkey command.")),
    }
}
