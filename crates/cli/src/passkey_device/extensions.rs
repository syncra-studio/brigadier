//! The WebAuthn extensions a phone or a security key keeps for a site: a PRF and a large blob. A device that names
//! CTAP 2.2's own `prf` and `largeBlob` takes them as they are and answers beside its signature; an older one has
//! `hmac-secret`, its salts sealed with a key shared by its PIN protocol, and `largeBlobKey` with a store of blobs on
//! the device (`authenticatorLargeBlobs`). Either way a failed extension leaves the sign-in itself standing.

use super::ctap::{GET, Map, at, bytes, decode, int, map, named, request, text};
use super::large_blobs::Step;
use super::pin_protocol::{Shared, authenticate};
use brigadier::browser::passkeys::{Ask, Refusal, b64, prf_salts, unb64};
use serde_cbor_2::Value as Cbor;
use serde_json::{Value, json};

pub const INFO: u8 = 0x04;
const EXTENSION_DATA: u8 = 0x80;
const KEY_INCLUDED: u8 = 0x40;
/// The most a large blob may grow to, inflated.
pub const MOST_BLOB: usize = 1 << 20;

/// What a device tells of itself (`authenticatorGetInfo`).
#[derive(Default)]
pub struct Info {
    extensions: Vec<String>,
    options: Map,
    max_msg: usize,
    protocols: Vec<i128>,
    pub(super) max_blobs: usize,
}

impl Info {
    pub fn new(reply: &[u8]) -> Self {
        let Some(info) = decode(reply) else {
            return Self::default();
        };
        let list = |key| match at(&info, key) {
            Some(Cbor::Array(list)) => list.clone(),
            _ => vec![],
        };
        let number = |key| match at(&info, key) {
            Some(&Cbor::Integer(n)) => usize::try_from(n).ok(),
            _ => None,
        };
        let options = match at(&info, 4) {
            Some(Cbor::Map(options)) => options.clone(),
            _ => Map::new(),
        };
        Self {
            extensions: (list(2).into_iter())
                .filter_map(|e| if let Cbor::Text(e) = e { Some(e) } else { None })
                .collect(),
            options,
            max_msg: number(5).unwrap_or(1024),
            protocols: (list(6).into_iter())
                .filter_map(|p| {
                    if let Cbor::Integer(p) = p {
                        Some(p)
                    } else {
                        None
                    }
                })
                .collect(),
            max_blobs: number(0x0b).unwrap_or(0),
        }
    }

    fn has(&self, extension: &str) -> bool {
        self.extensions.iter().any(|e| e == extension)
    }

    pub fn option(&self, name: &str) -> bool {
        self.options.get(&text(name)) == Some(&Cbor::Bool(true))
    }

    pub(super) fn protocol(&self) -> Option<u8> {
        [2, 1]
            .into_iter()
            .find(|p| self.protocols.contains(&i128::from(*p)))
    }

    /// The most of the blob store one message carries.
    pub(super) fn fragment(&self) -> usize {
        self.max_msg.saturating_sub(64).max(64)
    }
}

/// The extensions in a device's authenticator data, after its new key on a new passkey.
fn signed_extensions(data: &[u8]) -> Option<Map> {
    let flags = *data.get(32)?;
    if flags & EXTENSION_DATA == 0 {
        return None;
    }
    let mut start = 37;
    if flags & KEY_INCLUDED != 0 {
        let length = data.get(53..55)?;
        start = 55 + usize::from(u16::from_be_bytes([length[0], length[1]]));
        let mut key =
            serde_cbor_2::Deserializer::from_slice(data.get(start..)?).into_iter::<Cbor>();
        key.next()?.ok()?;
        start += key.byte_offset();
    }
    decode(data.get(start..)?)
}

/// One request's extensions: what goes to the device, what the page gets back, and the blob store work between.
pub struct Extras {
    pub info: Info,
    pub(super) create: bool,
    pub(super) support: Option<String>,
    pub(super) read: bool,
    pub(super) write: Option<Vec<u8>>,
    /// The hashed PRF salts for `hmac-secret`, and the whole PRF input for `prf`.
    pub(super) salts: Option<Vec<Vec<u8>>>,
    pub(super) prf: Option<Cbor>,
    /// The PRF input, where the key must first say which of the allowed passkeys it holds to pick its salts.
    pick: Option<Value>,
    pub(super) wants_prf: bool,
    pub(super) shared: Option<Shared>,
    /// The PIN the key took, for a token that may write its blob store.
    pub pin: Option<String>,
    pub results: Value,
    pub(super) blob_key: Option<[u8; 32]>,
    pub(super) store: Vec<u8>,
    pub(super) new_store: Vec<u8>,
    pub(super) step: Step,
}

impl Extras {
    pub fn new(ask: &Ask) -> Result<Self, Refusal> {
        let blob = ask.large_blob();
        let prf = &ask.options.extensions["prf"];
        let only = match &ask.options.allow_credentials[..] {
            [only] => Some(only.id.trim_end_matches('=')),
            _ => None,
        };
        let salts_cbor = |input: &Value| -> Result<Option<Cbor>, Refusal> {
            let Some(salts) = prf_salts(input)? else {
                return Ok(None);
            };
            let names = ["first", "second"].into_iter().zip(salts);
            Ok(Some(Cbor::Map(
                names.map(|(n, s)| (text(n), Cbor::Bytes(s))).collect(),
            )))
        };
        let mut direct = Map::new();
        if let Some(eval) = salts_cbor(&prf["eval"])? {
            direct.insert(text("eval"), eval);
        }
        if let Some(by_id) = prf["evalByCredential"].as_object() {
            let mut each = Map::new();
            for (id, input) in by_id {
                if let Some(salts) = salts_cbor(input)? {
                    each.insert(Cbor::Bytes(unb64(id)?), salts);
                }
            }
            direct.insert(text("evalByCredential"), Cbor::Map(each));
        }
        let write = blob["write"].as_str().map(unb64).transpose()?;
        let own = prf["evalByCredential"]
            .as_object()
            .is_some_and(|m| !m.is_empty());
        let pick =
            (!ask.create && own && ask.options.allow_credentials.len() > 1).then(|| prf.clone());
        Ok(Self {
            info: Info::default(),
            create: ask.create,
            support: (blob.is_object() && ask.create)
                .then(|| blob["support"].as_str().unwrap_or("preferred").to_owned()),
            read: !ask.create && blob["read"] == true,
            write: write.filter(|_| !ask.create && blob["read"] != true),
            salts: match pick {
                Some(_) => None,
                None => ask.prf_salts(only)?,
            },
            prf: prf.is_object().then_some(Cbor::Map(direct)),
            pick,
            wants_prf: prf.is_object(),
            shared: None,
            pin: None,
            results: json!({}),
            blob_key: None,
            store: vec![],
            new_store: vec![],
            step: Step::Done,
        })
    }

    fn by_key(&self) -> bool {
        !self.info.has("largeBlob")
            && self.info.has("largeBlobKey")
            && self.info.option("largeBlobs")
    }

    fn by_hmac(&self) -> bool {
        self.wants_prf && !self.info.has("prf") && self.info.has("hmac-secret")
    }

    /// A silent `getAssertion` for which allowed passkey the key holds, where each has its own PRF salts.
    pub fn probe(&self, members: &Map) -> Option<Vec<u8>> {
        if self.pick.is_none() || !self.by_hmac() {
            return None;
        }
        let mut silent: Map = (1..=3)
            .filter_map(|k| Some((int(k), members.get(&int(k))?.clone())))
            .collect();
        silent.insert(int(5), Cbor::Map([(text("up"), Cbor::Bool(false))].into()));
        request(GET, silent)
    }

    /// The salts of the passkey the key named, or `eval` for one without its own; none where it named none.
    pub fn probed(&mut self, reply: &[u8]) {
        let Some(prf) = self.pick.take() else { return };
        let Some(id) =
            decode(reply).and_then(|r| bytes(named(at(&r, 1), "id")).map(<[u8]>::to_vec))
        else {
            return;
        };
        let own = (prf["evalByCredential"].as_object())
            .and_then(|m| m.iter().find(|(k, _)| unb64(k).ok().as_ref() == Some(&id)));
        self.salts = prf_salts(own.map_or(&prf["eval"], |(_, v)| v))
            .ok()
            .flatten();
    }

    /// The command for the device's half of a shared key, where a PRF needs one before a sign-in.
    pub fn agreement(&self) -> Option<Vec<u8>> {
        match self.by_hmac() && !self.create && self.salts.is_some() {
            true => Shared::ask(self.info.protocol()?),
            false => None,
        }
    }

    pub fn agreed(&mut self, reply: &[u8]) {
        self.shared = self.info.protocol().and_then(|p| Shared::new(p, reply));
    }

    /// Adds the extensions to a `makeCredential` or `getAssertion` command's members.
    pub fn add(&self, members: &mut Map) {
        let mut wanted = Map::new();
        let has = |name| self.info.has(name);
        // A large blob is only for a passkey that signs in by itself.
        let rk = !self.create || named(members.get(&int(7)), "rk") == Some(&Cbor::Bool(true));
        if let (Some(support), true) = (&self.support, has("largeBlob") && rk) {
            wanted.insert(
                text("largeBlob"),
                Cbor::Map([(text("support"), text(support))].into()),
            );
        }
        if self.read && has("largeBlob") {
            wanted.insert(
                text("largeBlob"),
                Cbor::Map([(text("read"), Cbor::Bool(true))].into()),
            );
        }
        if let (Some(data), true) = (&self.write, has("largeBlob")) {
            let compressed = miniz_oxide::deflate::compress_to_vec(data, 9);
            let size = (text("originalSize"), int(data.len() as u64));
            wanted.insert(
                text("largeBlob"),
                Cbor::Map([(text("write"), Cbor::Bytes(compressed)), size].into()),
            );
        }
        if (self.support.is_some() && rk || self.read || self.write.is_some()) && self.by_key() {
            wanted.insert(text("largeBlobKey"), Cbor::Bool(true));
        }
        if let (Some(prf), true) = (&self.prf, has("prf")) {
            wanted.insert(text("prf"), prf.clone());
        } else if self.by_hmac() && self.create {
            wanted.insert(text("hmac-secret"), Cbor::Bool(true));
        } else if let (Some(shared), Some(salts)) = (&self.shared, &self.salts) {
            let sealed = shared.encrypt(&salts.concat());
            let auth = sealed
                .as_ref()
                .and_then(|s| authenticate(shared.protocol, &shared.hmac, s));
            if let (Some(sealed), Some(auth)) = (sealed, auth) {
                let mut input = map([
                    (1, shared.ours.clone()),
                    (2, Cbor::Bytes(sealed)),
                    (3, Cbor::Bytes(auth)),
                ]);
                if shared.protocol != 1 {
                    input.insert(int(4), int(shared.protocol));
                }
                wanted.insert(text("hmac-secret"), Cbor::Map(input));
            }
        }
        if wanted.is_empty() {
            return;
        }
        let key = int(if self.create { 6 } else { 4 });
        match members.get_mut(&key) {
            Some(Cbor::Map(given)) => given.extend(wanted),
            _ => drop(members.insert(key, Cbor::Map(wanted))),
        }
    }

    /// Reads the extensions' outputs in the device's answer, and readies the blob store's work.
    pub fn answered(&mut self, reply: &[u8]) {
        self.step = Step::Done;
        let Some(reply) = decode(reply) else {
            return;
        };
        let signed = bytes(at(&reply, 2))
            .and_then(signed_extensions)
            .unwrap_or_default();
        let unsigned = at(&reply, if self.create { 6 } else { 8 });
        let blob = named(unsigned, "largeBlob");
        let prf = named(unsigned, "prf");
        // `{first, second}`, each 32 bytes.
        let outputs = |first: &[u8], second: Option<&[u8]>| {
            let mut out = json!({"first": b64(first)});
            if let Some(second) = second {
                out["second"] = json!(b64(second));
            }
            out
        };
        let given = named(prf, "results");
        let results =
            bytes(named(given, "first")).map(|first| outputs(first, bytes(named(given, "second"))));
        if self.create {
            if self.support.is_some() {
                let supported = named(blob, "supported") == Some(&Cbor::Bool(true))
                    || bytes(at(&reply, 5)).is_some();
                self.results["largeBlob"] = json!({"supported": supported});
            }
            if self.wants_prf {
                let enabled = named(prf, "enabled") == Some(&Cbor::Bool(true))
                    || signed.get(&text("hmac-secret")) == Some(&Cbor::Bool(true));
                self.results["prf"] = json!({"enabled": enabled});
                if let Some(out) = results {
                    self.results["prf"]["results"] = out;
                }
            }
            return;
        }
        let sealed = bytes(signed.get(&text("hmac-secret")));
        let opened =
            (self.shared.as_ref().zip(sealed)).and_then(|(shared, sealed)| shared.decrypt(sealed));
        let results = results.or_else(|| {
            let out = opened.filter(|o| o.len() >= 32)?;
            Some(outputs(&out[..32], out.get(32..64)))
        });
        if let Some(out) = results {
            self.results["prf"] = json!({"results": out});
        }
        if self.read {
            self.results["largeBlob"] = json!({});
            let size = match named(blob, "originalSize") {
                Some(&Cbor::Integer(n)) => usize::try_from(n).ok().filter(|n| *n <= MOST_BLOB),
                _ => None,
            };
            let inflated = (bytes(named(blob, "blob")).zip(size))
                .and_then(|(b, n)| miniz_oxide::inflate::decompress_to_vec_with_limit(b, n).ok());
            if let Some(data) = inflated {
                self.results["largeBlob"]["blob"] = json!(b64(&data));
            }
        }
        if self.write.is_some() {
            let written = named(blob, "written") == Some(&Cbor::Bool(true));
            self.results["largeBlob"] = json!({"written": written});
        }
        let key = bytes(at(&reply, 7)).and_then(|k| <[u8; 32]>::try_from(k).ok());
        if let (Some(key), true) = (key, (self.read || self.write.is_some()) && self.by_key()) {
            self.blob_key = Some(key);
            self.store.clear();
            self.step = Step::Start;
        }
    }
}
