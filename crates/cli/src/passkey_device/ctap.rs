//! CTAP2 as a phone and a security key both speak it: the request in CBOR, and the answer turned into WebAuthn's.

use super::extensions::Extras;
use super::failed;
use brigadier::browser::passkeys::{
    Ask, Created, ES256, Known, Refusal, created, signed, spki, unb64,
};
use serde_cbor_2::Value as Cbor;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub const CREATE: u8 = 1;
pub const GET: u8 = 2;
const VERIFIED: u8 = 0x04;
const KEY_INCLUDED: u8 = 0x40;

/// A request whose site is checked, with the client data its signature covers.
pub struct Asked {
    pub ask: Ask,
    pub rp_id: String,
    pub client_data: Vec<u8>,
}

pub type Map = BTreeMap<Cbor, Cbor>;

pub fn map<const N: usize>(members: [(i32, Cbor); N]) -> Map {
    members.into_iter().map(|(k, v)| (k.into(), v)).collect()
}

/// A map inside the request, its members named.
fn fields<const N: usize>(members: [(&str, Cbor); N]) -> Cbor {
    Cbor::Map(members.into_iter().map(|(k, v)| (text(k), v)).collect())
}

pub fn text(text: &str) -> Cbor {
    Cbor::Text(text.to_owned())
}

pub fn int(n: impl Into<i128>) -> Cbor {
    Cbor::Integer(n.into())
}

/// A command whose answer only an extension needs: none where its members can't be written.
pub fn request(number: u8, members: Map) -> Option<Vec<u8>> {
    Some([vec![number], encode(members).ok()?].concat())
}

pub fn encode(map: Map) -> Result<Vec<u8>, Refusal> {
    serde_cbor_2::to_vec(&Cbor::Map(map)).map_err(|e| failed(e.to_string()))
}

/// The map `bytes` starts with: what follows it (a phone's padding, a key's extensions) is left.
pub fn decode(bytes: &[u8]) -> Option<Map> {
    let mut values = serde_cbor_2::Deserializer::from_slice(bytes).into_iter::<Cbor>();
    match values.next()?.ok()? {
        Cbor::Map(map) => Some(map),
        _ => None,
    }
}

pub fn at(map: &Map, key: i128) -> Option<&Cbor> {
    map.get(&Cbor::Integer(key))
}

pub fn bytes(value: Option<&Cbor>) -> Option<&[u8]> {
    match value? {
        Cbor::Bytes(bytes) => Some(bytes),
        _ => None,
    }
}

pub fn named<'a>(value: Option<&'a Cbor>, name: &str) -> Option<&'a Cbor> {
    match value? {
        Cbor::Map(map) => map.get(&text(name)),
        _ => None,
    }
}

/// `{type, id}` for each credential the site named.
fn known(ids: &[Known]) -> Result<Vec<Cbor>, Refusal> {
    let one = |id: &str| {
        let id = Cbor::Bytes(unb64(id)?);
        Ok(fields([("id", id), ("type", text("public-key"))]))
    };
    ids.iter().map(|known| one(&known.id)).collect()
}

impl Asked {
    pub fn new(ask: Ask) -> Result<Self, Refusal> {
        let (rp_id, client_data) = (ask.rp_id()?, ask.client_data()?);
        Ok(Self {
            ask,
            rp_id,
            client_data,
        })
    }

    pub fn hash(&self) -> Vec<u8> {
        Sha256::digest(&self.client_data).to_vec()
    }

    /// Whether a new passkey should sign in without its account being named first.
    pub fn discoverable(&self) -> bool {
        let chosen = &self.ask.options.authenticator_selection;
        match chosen.resident_key.as_deref() {
            Some(kind) => matches!(kind, "required" | "preferred"),
            None => chosen.require_resident_key,
        }
    }

    /// The command for a phone, its first byte the command's number. `verify`: the phone can check its owner.
    pub fn command(&self, verify: bool, extras: &Extras) -> Result<Vec<u8>, Refusal> {
        let options = &self.ask.options;
        let hash = Cbor::Bytes(self.hash());
        let mut wants = Map::new();
        if verify && self.ask.verification() != "discouraged" {
            wants.insert(text("uv"), Cbor::Bool(true));
        }
        let (number, mut members) = match self.ask.create {
            true => {
                wants.insert(text("rk"), Cbor::Bool(self.discoverable()));
                let user = fields([
                    ("id", Cbor::Bytes(unb64(&options.user.id)?)),
                    ("name", text(&options.user.name)),
                    ("displayName", text(&options.user.display_name)),
                ]);
                let algorithm = |alg: i64| {
                    let alg = Cbor::Integer(alg.into());
                    fields([("alg", alg), ("type", text("public-key"))])
                };
                let algorithms = self.ask.algorithms().into_iter().map(algorithm);
                let rp = fields([("id", text(&self.rp_id)), ("name", text(&options.rp.name))]);
                let mut members = map([
                    (1, hash),
                    (2, rp),
                    (3, user),
                    (4, Cbor::Array(algorithms.collect())),
                ]);
                let exclude = known(&options.exclude_credentials)?;
                if !exclude.is_empty() {
                    members.insert(Cbor::Integer(5), Cbor::Array(exclude));
                }
                (CREATE, members)
            }
            false => {
                let mut members = map([(1, text(&self.rp_id)), (2, hash)]);
                let allow = known(&options.allow_credentials)?;
                if !allow.is_empty() {
                    members.insert(Cbor::Integer(3), Cbor::Array(allow));
                }
                (GET, members)
            }
        };
        if !wants.is_empty() {
            let key = if self.ask.create { 7 } else { 5 };
            members.insert(Cbor::Integer(key), Cbor::Map(wants));
        }
        extras.add(&mut members);
        Ok([vec![number], encode(members)?].concat())
    }

    /// The same request as the security key library takes it: WebAuthn's JSON form, its every field present.
    pub fn json(&self, verification: &str) -> Value {
        let options = &self.ask.options;
        let known = |ids: &[Known]| -> Vec<Value> {
            (ids.iter())
                .map(|k| json!({"type": "public-key", "id": k.id.trim_end_matches('=')}))
                .collect()
        };
        let challenge = options.challenge.trim_end_matches('=');
        if !self.ask.create {
            return json!({
                "challenge": challenge, "rpId": self.rp_id, "userVerification": verification,
                "allowCredentials": known(&options.allow_credentials),
            });
        }
        let algorithms: Vec<Value> = (self.ask.algorithms().iter())
            .map(|alg| json!({"type": "public-key", "alg": alg}))
            .collect();
        let user = &options.user;
        json!({
            "challenge": challenge, "rp": {"id": self.rp_id, "name": options.rp.name},
            "user": {"id": user.id.trim_end_matches('='), "name": user.name, "displayName": user.display_name},
            "pubKeyCredParams": algorithms,
            "excludeCredentials": known(&options.exclude_credentials),
            "authenticatorSelection": {"requireResidentKey": false, "userVerification": verification},
        })
    }

    /// The device's answer as the page gets it. `transports` are how the site can ask for the passkey again,
    /// `discoverable` whether a new one was asked to sign in by itself, and `extensions` what its extensions gave.
    pub fn answer(
        &self,
        reply: &[u8],
        transports: &[&str],
        discoverable: bool,
        extensions: &Value,
    ) -> Result<Value, Refusal> {
        let unread = || failed("The device's answer can't be read.");
        let reply = decode(reply).ok_or_else(unread)?;
        let mut data = bytes(at(&reply, 2)).ok_or_else(unread)?.to_vec();
        let flags = *data.get(32).ok_or_else(unread)?;
        if data[..32] != *Sha256::digest(self.rp_id.as_bytes()) {
            return Err(failed("The device answered for another site."));
        }
        if self.ask.verification() == "required" && flags & VERIFIED == 0 {
            return Err(failed(
                "The device didn't check who is using it, as this site needs.",
            ));
        }
        if !self.ask.create {
            let allowed = &self.ask.options.allow_credentials;
            // A device may leave out the one passkey it was asked for.
            let id = match (bytes(named(at(&reply, 1), "id")), &allowed[..]) {
                (Some(id), _) => id.to_vec(),
                (None, [only]) => unb64(&only.id)?,
                _ => return Err(unread()),
            };
            let signature = bytes(at(&reply, 3)).ok_or_else(unread)?;
            let user = bytes(named(at(&reply, 4), "id")).filter(|id| !id.is_empty());
            return Ok(signed(
                &id,
                &data,
                signature,
                user,
                &self.client_data,
                false,
                extensions.clone(),
            ));
        }
        // rpIdHash 32, flags 1, count 4, the maker's id 16, the id's length 2, the id, then its key.
        let head = data.get(53..55).ok_or_else(unread)?;
        let end = 55 + usize::from(u16::from_be_bytes([head[0], head[1]]));
        if flags & KEY_INCLUDED == 0 || data.len() <= end {
            return Err(unread());
        }
        let key = decode(&data[end..]).ok_or_else(unread)?;
        let Some(&Cbor::Integer(alg)) = at(&key, 3) else {
            return Err(unread());
        };
        let alg = i64::try_from(alg).map_err(|_| unread())?;
        let spki = bytes(at(&key, -2)).and_then(|x| {
            let y = bytes(at(&key, -3)).filter(|_| alg == ES256);
            spki(alg, x, y)
        });
        if transports == ["usb"] {
            // A key's model stays private, as the `none` attestation promises.
            data[37..53].fill(0);
        }
        let mut results = self.ask.created_extensions(discoverable);
        if let (Some(results), Some(given)) = (results.as_object_mut(), extensions.as_object()) {
            results.extend(given.clone());
        }
        let new = Created {
            id: &data[55..end],
            auth_data: &data,
            alg,
            spki,
            transports,
            extensions: results,
        };
        Ok(created(&new, &self.client_data))
    }

    /// A device's own refusal, by its CTAP status.
    pub fn refused(&self, status: u8) -> Refusal {
        match status {
            0x19 => Refusal::new(
                "InvalidStateError",
                "This device already has a passkey for this account.",
            ),
            0x26 => Refusal::new(
                "NotSupportedError",
                "This site takes no kind of passkey this device can make.",
            ),
            0x22 | 0x2e => failed(format!("This device has no passkey for {}.", self.rp_id)),
            0x27 | 0x2d => failed("The request was turned down on the device."),
            0x2f | 0x3a | 0x05 => failed("Nobody answered on the device in time."),
            0x28 => failed("This device has no room for another passkey."),
            other => failed(format!("The device couldn't do this (error {other:#04x}).")),
        }
    }
}
