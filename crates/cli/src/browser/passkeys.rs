//! What every passkey answer is made of, wherever its key lives: who may ask (the site's real origin, which only
//! Electron's main process names), the client data a signature covers, and the WebAuthn shapes a site reads.
//! The vault's own keys are in `vault/passkeys.rs`; a phone's and a security key's in the `passkey_device` command.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::net::IpAddr;

/// ES256, the one algorithm the vault signs with.
pub const ES256: i64 = -7;
/// `SubjectPublicKeyInfo` up to a P-256 key's uncompressed point.
const P256_SPKI: [u8; 26] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
    0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];
/// `SubjectPublicKeyInfo` up to an Ed25519 key.
const ED25519_SPKI: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];

/// Why a site is turned down, by the `DOMException` its page gets.
#[derive(Debug)]
pub struct Refusal {
    pub name: &'static str,
    pub message: String,
}

impl Refusal {
    pub fn new(name: &'static str, message: impl Into<String>) -> Self {
        let message = message.into();
        Self { name, message }
    }

    pub fn json(&self) -> Value {
        json!({"name": self.name, "message": self.message})
    }
}

/// One page's request. Main fills in the origins; `options` is the page's, in WebAuthn's own JSON form.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub create: bool,
    pub origin: String,
    /// The tab's own origin, when the asking frame is inside another site's page.
    #[serde(default)]
    pub top_origin: Option<String>,
    pub options: Options,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub challenge: String,
    /// `create` names its site here, `get` in `rp_id`.
    #[serde(default)]
    pub rp: Rp,
    #[serde(default)]
    pub rp_id: Option<String>,
    #[serde(default)]
    pub user: User,
    #[serde(default)]
    pub pub_key_cred_params: Vec<Param>,
    #[serde(default)]
    pub exclude_credentials: Vec<Known>,
    #[serde(default)]
    pub allow_credentials: Vec<Known>,
    #[serde(default)]
    pub user_verification: Option<String>,
    #[serde(default)]
    pub authenticator_selection: Selection,
    #[serde(default)]
    pub extensions: Value,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Rp {
    pub id: Option<String>,
    pub name: String,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct User {
    pub id: String,
    pub name: String,
    pub display_name: String,
}

#[derive(Deserialize)]
pub struct Param {
    pub alg: i64,
    #[serde(rename = "type")]
    pub kind: String,
}

/// A credential the site already knows, by its base64url id.
#[derive(Deserialize)]
pub struct Known {
    pub id: String,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Selection {
    pub user_verification: Option<String>,
    pub resident_key: Option<String>,
    pub require_resident_key: bool,
}

pub fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn unb64(text: &str) -> Result<Vec<u8>, Refusal> {
    (URL_SAFE_NO_PAD.decode(text.trim_end_matches('='))).map_err(|_| unreadable())
}

fn unreadable() -> Refusal {
    Refusal::new(
        "DataError",
        "The site sent a passkey request that can't be read.",
    )
}

impl Ask {
    /// The site a passkey is for: the one asked for, where the page's origin may ask for it.
    pub fn rp_id(&self) -> Result<String, Refusal> {
        let asked = match self.create {
            true => self.options.rp.id.as_deref(),
            false => self.options.rp_id.as_deref(),
        };
        rp_id(&self.origin, asked)
    }

    /// The exact bytes the signature covers, in the order WebAuthn fixes them.
    pub fn client_data(&self) -> Result<Vec<u8>, Refusal> {
        let kind = match self.create {
            true => "webauthn.create",
            false => "webauthn.get",
        };
        let challenge = b64(&unb64(&self.options.challenge)?);
        let origin = json!(self.origin);
        let top = match &self.top_origin {
            Some(top) => format!("true,\"topOrigin\":{}", json!(top)),
            None => "false".to_owned(),
        };
        Ok(format!(
            "{{\"type\":\"{kind}\",\"challenge\":\"{challenge}\",\"origin\":{origin},\"crossOrigin\":{top}}}"
        )
        .into_bytes())
    }

    pub fn verification(&self) -> &str {
        let options = &self.options;
        let chosen = match self.create {
            true => &options.authenticator_selection.user_verification,
            false => &options.user_verification,
        };
        chosen.as_deref().unwrap_or("preferred")
    }

    /// The algorithms the site takes; WebAuthn's own two when it names none.
    pub fn algorithms(&self) -> Vec<i64> {
        let params = &self.options.pub_key_cred_params;
        if params.is_empty() {
            return vec![ES256, -257];
        }
        (params.iter().filter(|p| p.kind == "public-key"))
            .map(|p| p.alg)
            .collect()
    }

    /// What a new passkey's `getClientExtensionResults()` holds, for the extensions the site asked about: none of
    /// a large blob or a PRF until the device says it has them.
    pub fn created_extensions(&self, discoverable: bool) -> Value {
        let asked = &self.options.extensions;
        let mut results = json!({});
        if asked["credProps"] == true {
            results["credProps"] = json!({"rk": discoverable});
        }
        if asked["largeBlob"].is_object() {
            results["largeBlob"] = json!({"supported": false});
        }
        if asked["prf"].is_object() {
            results["prf"] = json!({"enabled": false});
        }
        results
    }

    /// The `largeBlob` extension's input: `support` on a new passkey, `read` or `write` on a sign-in.
    pub fn large_blob(&self) -> &Value {
        &self.options.extensions["largeBlob"]
    }

    /// The PRF salts for a passkey, by its base64url id: its own where the site named them, else everyone's.
    pub fn prf_salts(&self, credential: Option<&str>) -> Result<Option<Vec<Vec<u8>>>, Refusal> {
        let prf = &self.options.extensions["prf"];
        let by_id = credential.and_then(|id| prf["evalByCredential"].get(id));
        prf_salts(by_id.unwrap_or(&prf["eval"]))
    }
}

/// One `{first, second}` PRF input, each salt hashed as WebAuthn has it, `SHA-256("WebAuthn PRF" 0 input)`, so a site
/// never picks an authenticator's raw salt.
pub fn prf_salts(input: &Value) -> Result<Option<Vec<Vec<u8>>>, Refusal> {
    if !input.is_object() {
        return Ok(None);
    }
    let salt = |input: &str| -> Result<Vec<u8>, Refusal> {
        Ok(Sha256::digest([&b"WebAuthn PRF\0"[..], &unb64(input)?].concat()).to_vec())
    };
    let first = input["first"].as_str().ok_or_else(unreadable)?;
    let mut salts = vec![salt(first)?];
    if let Some(second) = input["second"].as_str() {
        salts.push(salt(second)?);
    }
    Ok(Some(salts))
}

/// `asked`, or the origin's own host: never a site the origin isn't part of, nor one many owners share (`co.uk`).
/// shortcut: a site listing its other domains in `/.well-known/webauthn` is refused, add that list when one needs it.
fn rp_id(origin: &str, asked: Option<&str>) -> Result<String, Refusal> {
    let refused = |why: &str| Err(Refusal::new("SecurityError", why));
    let insecure = "Passkeys work only on secure (https) pages.";
    let Some((scheme, rest)) = origin.split_once("://") else {
        return refused(insecure);
    };
    // Main hands over an origin as the browser writes it: no path, no user, the host in lower-case ASCII.
    let host = match rest.strip_prefix('[') {
        Some(v6) => v6.split_once(']').map_or("", |(ip, _)| ip),
        None => rest.split(':').next().unwrap_or_default(),
    };
    let local = matches!(host, "localhost" | "127.0.0.1" | "::1");
    if host.is_empty()
        || host.contains(['/', '@', '?', '#'])
        || !(scheme == "https" || scheme == "http" && local)
    {
        return refused(insecure);
    }
    let Some(asked) = asked.filter(|a| !a.is_empty()) else {
        return Ok(host.to_owned());
    };
    let asked = asked.to_ascii_lowercase();
    if asked == host {
        return Ok(asked);
    }
    let plain = asked.split('.').all(|label| {
        !label.is_empty() && (label.bytes()).all(|b| b.is_ascii_alphanumeric() || b == b'-')
    });
    let within = host.ends_with(&format!(".{asked}"));
    let ip = host.parse::<IpAddr>().is_ok();
    // `psl` finds no registrable domain in a public suffix.
    if !plain || !within || ip || psl::domain_str(&asked).is_none() {
        return refused(&format!(
            "{host} can't use passkeys that belong to {asked}."
        ));
    }
    Ok(asked)
}

/// A P-256 public key as COSE, its members in CTAP2's order. `point` is uncompressed: `04 x y`.
pub fn cose_es256(point: &[u8]) -> Vec<u8> {
    let mut out = vec![0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20];
    out.extend_from_slice(&point[1..33]);
    out.extend_from_slice(&[0x22, 0x58, 0x20]);
    out.extend_from_slice(&point[33..65]);
    out
}

/// The DER key `getPublicKey()` answers: none for a kind this can't write, as the spec has it.
pub fn spki(alg: i64, x: &[u8], y: Option<&[u8]>) -> Option<Vec<u8>> {
    match (alg, x.len(), y) {
        (ES256, 32, Some(y)) if y.len() == 32 => Some([&P256_SPKI[..], &[4], x, y].concat()),
        (-8, 32, None) => Some([&ED25519_SPKI[..], x].concat()),
        _ => None,
    }
}

/// `{fmt: "none", attStmt: {}, authData}`: which maker's device or app holds the key stays private.
pub fn attestation(auth_data: &[u8]) -> Vec<u8> {
    let mut out = b"\xa3\x63fmt\x64none\x67attStmt\xa0\x68authData\x59".to_vec();
    out.extend_from_slice(&(auth_data.len() as u16).to_be_bytes());
    out.extend_from_slice(auth_data);
    out
}

/// A new passkey's public half, as `created` needs it.
pub struct Created<'a> {
    pub id: &'a [u8],
    pub auth_data: &'a [u8],
    pub alg: i64,
    pub spki: Option<Vec<u8>>,
    /// `internal`, `hybrid` or `usb`.
    pub transports: &'a [&'a str],
    pub extensions: Value,
}

/// WebAuthn's `RegistrationResponseJSON`.
pub fn created(new: &Created, client_data: &[u8]) -> Value {
    let id = b64(new.id);
    let attachment = match new.transports.contains(&"internal") && new.transports.len() == 1 {
        true => "platform",
        false => "cross-platform",
    };
    json!({
        "id": id, "rawId": id, "type": "public-key", "authenticatorAttachment": attachment,
        "clientExtensionResults": new.extensions,
        "response": {
            "clientDataJSON": b64(client_data),
            "attestationObject": b64(&attestation(new.auth_data)),
            "authenticatorData": b64(new.auth_data),
            "publicKey": new.spki.as_deref().map(b64),
            "publicKeyAlgorithm": new.alg,
            "transports": new.transports,
        },
    })
}

/// WebAuthn's `AuthenticationResponseJSON`.
pub fn signed(
    id: &[u8],
    auth_data: &[u8],
    signature: &[u8],
    user: Option<&[u8]>,
    client_data: &[u8],
    platform: bool,
    extensions: Value,
) -> Value {
    let id = b64(id);
    let mut response = json!({
        "clientDataJSON": b64(client_data),
        "authenticatorData": b64(auth_data),
        "signature": b64(signature),
    });
    if let Some(user) = user {
        response["userHandle"] = json!(b64(user));
    }
    json!({
        "id": id, "rawId": id, "type": "public-key",
        "authenticatorAttachment": if platform { "platform" } else { "cross-platform" },
        "clientExtensionResults": extensions,
        "response": response,
    })
}
