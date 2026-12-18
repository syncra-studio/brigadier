//! A security key's own store of large blobs (CTAP 2.1's `authenticatorLargeBlobs`), for a key that has
//! `largeBlobKey` rather than CTAP 2.2's `largeBlob`: one array of every site's blobs, each sealed with its passkey's
//! key, read whole and written back whole.

use super::ctap::{at, bytes, decode, int, map, request};
use super::extensions::{Extras, MOST_BLOB};
use super::pin_protocol::{CLIENT_PIN, Shared, authenticate};
use super::random;
use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use brigadier::browser::passkeys::b64;
use serde_cbor_2::Value as Cbor;
use serde_json::json;
use sha2::{Digest, Sha256};

const LARGE_BLOBS: u8 = 0x0c;
/// A PIN/UV token's permission to write large blobs.
const LBW: i128 = 0x10;

/// The blob store between the answer and its end: read whole, then on a write a token to change it, then written.
pub enum Step {
    Start,
    Reading,
    Agreeing,
    Token(Shared),
    Writing {
        offset: usize,
        token: Option<(u8, Vec<u8>)>,
    },
    Done,
}

impl Extras {
    fn get(&self) -> Option<Vec<u8>> {
        let offset = int(self.store.len() as u64);
        request(
            LARGE_BLOBS,
            map([(1, int(self.info.fragment() as u64)), (3, offset)]),
        )
    }

    /// The next command for the blob store, given the answer to the last; none once it's done.
    pub fn next(&mut self, reply: Option<&[u8]>) -> Option<Vec<u8>> {
        let next = self.step(reply);
        if next.is_none() {
            self.step = Step::Done;
        }
        next
    }

    fn step(&mut self, reply: Option<&[u8]>) -> Option<Vec<u8>> {
        match std::mem::replace(&mut self.step, Step::Done) {
            Step::Done => None,
            Step::Start => {
                self.step = Step::Reading;
                self.get()
            }
            Step::Reading => {
                let chunk = bytes(at(&decode(reply?)?, 1))?.to_vec();
                self.store.extend(&chunk);
                if chunk.len() >= self.info.fragment() {
                    self.step = Step::Reading;
                    return self.get();
                }
                self.stored()
            }
            Step::Agreeing => {
                let protocol = self.info.protocol()?;
                let shared = Shared::new(protocol, reply?)?;
                let mut members =
                    map([(1, int(protocol)), (3, shared.ours.clone()), (9, int(LBW))]);
                match &self.pin {
                    Some(pin) => {
                        let hash = &Sha256::digest(pin.as_bytes())[..16];
                        members.insert(int(2), int(9));
                        members.insert(int(6), Cbor::Bytes(shared.encrypt(hash)?));
                    }
                    None => drop(members.insert(int(2), int(6))),
                }
                self.step = Step::Token(shared);
                request(CLIENT_PIN, members)
            }
            Step::Token(shared) => {
                let token = shared.decrypt(bytes(at(&decode(reply?)?, 2))?)?;
                self.step = Step::Writing {
                    offset: 0,
                    token: Some((shared.protocol, token)),
                };
                self.set(0)
            }
            Step::Writing { offset, token } => {
                let sent = self.new_store.len().min(offset + self.info.fragment());
                reply?;
                if sent >= self.new_store.len() {
                    self.results["largeBlob"] = json!({"written": true});
                    return None;
                }
                self.step = Step::Writing {
                    offset: sent,
                    token,
                };
                self.set(sent)
            }
        }
    }

    /// The whole store is read: the page's blob found in it, or the store with the new blob sent back.
    fn stored(&mut self) -> Option<Vec<u8>> {
        let key = self.blob_key?;
        let cipher = Aes256Gcm::new_from_slice(&key).ok()?;
        let split = (self.store.len().checked_sub(16)).map(|n| self.store.split_at(n));
        let entries = match split.map(|(array, sum)| (serde_cbor_2::from_slice(array), array, sum))
        {
            Some((Ok(Cbor::Array(entries)), array, sum)) if Sha256::digest(array)[..16] == *sum => {
                entries
            }
            // A store that doesn't add up counts as empty, as CTAP has it.
            _ => vec![],
        };
        let open = |entry: &Cbor| -> Option<Vec<u8>> {
            let Cbor::Map(entry) = entry else { return None };
            let Some(&Cbor::Integer(size)) = at(entry, 3) else {
                return None;
            };
            let size = u64::try_from(size).ok()?;
            let nonce = <[u8; 12]>::try_from(bytes(at(entry, 2))?).ok()?;
            let aad = [&b"blob"[..], &size.to_le_bytes()].concat();
            let msg = bytes(at(entry, 1))?;
            let plain = cipher
                .decrypt(&Nonce::from(nonce), Payload { msg, aad: &aad })
                .ok()?;
            let size = usize::try_from(size).ok().filter(|s| *s <= MOST_BLOB)?;
            miniz_oxide::inflate::decompress_to_vec_with_limit(&plain, size).ok()
        };
        let Some(data) = &self.write else {
            if let Some(found) = entries.iter().find_map(open) {
                self.results["largeBlob"]["blob"] = json!(b64(&found));
            }
            return None;
        };
        let size = data.len() as u64;
        let nonce = random::<12>().ok()?;
        let aad = [&b"blob"[..], &size.to_le_bytes()].concat();
        let msg = miniz_oxide::deflate::compress_to_vec(data, 9);
        let sealed = cipher
            .encrypt(
                &Nonce::from(nonce),
                Payload {
                    msg: &msg,
                    aad: &aad,
                },
            )
            .ok()?;
        let mut kept: Vec<Cbor> = entries.into_iter().filter(|e| open(e).is_none()).collect();
        kept.push(Cbor::Map(map([
            (1, Cbor::Bytes(sealed)),
            (2, Cbor::Bytes(nonce.to_vec())),
            (3, int(size)),
        ])));
        let array = serde_cbor_2::to_vec(&Cbor::Array(kept)).ok()?;
        self.new_store = [&array[..], &Sha256::digest(&array)[..16]].concat();
        if self.new_store.len() > self.info.max_blobs {
            return None;
        }
        // A key that checks its owner wants a token to change its store; the PIN it took, or its own check again.
        let checks = ["clientPin", "uv", "alwaysUv"]
            .iter()
            .any(|o| self.info.option(o));
        if !checks {
            self.step = Step::Writing {
                offset: 0,
                token: None,
            };
            return self.set(0);
        }
        if self.pin.is_none() && !(self.info.option("uv") && self.info.option("pinUvAuthToken")) {
            return None;
        }
        self.step = Step::Agreeing;
        Shared::ask(self.info.protocol()?)
    }

    /// One part of the new store, from `offset`.
    fn set(&self, offset: usize) -> Option<Vec<u8>> {
        let end = self.new_store.len().min(offset + self.info.fragment());
        let part = &self.new_store[offset..end];
        let mut members = map([(2, Cbor::Bytes(part.to_vec())), (3, int(offset as u64))]);
        if offset == 0 {
            members.insert(int(4), int(self.new_store.len() as u64));
        }
        if let Step::Writing {
            token: Some((protocol, token)),
            ..
        } = &self.step
        {
            let message = [
                &[0xff; 32][..],
                &[LARGE_BLOBS, 0],
                &(offset as u32).to_le_bytes(),
                &Sha256::digest(part),
            ]
            .concat();
            members.insert(
                int(5),
                Cbor::Bytes(authenticate(*protocol, token, &message)?),
            );
            members.insert(int(6), int(*protocol));
        }
        request(LARGE_BLOBS, members)
    }
}
