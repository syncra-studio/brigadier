//! CTAP's PIN/UV auth protocols, 1 and 2: a key shared with a device, for its `hmac-secret` salts and for a token
//! that lets its blob store change.

use super::ctap::{at, bytes, decode, int, map, request};
use super::noise::{derive, new_key};
use super::random;
use aes_gcm::aes::cipher::{BlockCipherDecrypt, BlockCipherEncrypt, KeyInit};
use aes_gcm::aes::{Aes256, Block};
use hkdf::hmac::{Hmac, Mac};
use p256::PublicKey;
use serde_cbor_2::Value as Cbor;
use sha2::{Digest, Sha256};

pub const CLIENT_PIN: u8 = 0x06;

/// A key shared with the device by its PIN/UV auth protocol, 1 or 2.
pub struct Shared {
    pub protocol: u8,
    pub hmac: [u8; 32],
    aes: [u8; 32],
    /// Our half, as the COSE key the device takes.
    pub ours: Cbor,
}

impl Shared {
    pub fn ask(protocol: u8) -> Option<Vec<u8>> {
        request(CLIENT_PIN, map([(1, int(protocol)), (2, int(2))]))
    }

    /// From the device's half, in its `getKeyAgreement` answer.
    pub fn new(protocol: u8, reply: &[u8]) -> Option<Self> {
        let reply = decode(reply)?;
        let Some(Cbor::Map(theirs)) = at(&reply, 1) else {
            return None;
        };
        let point = [&[4][..], bytes(at(theirs, -2))?, bytes(at(theirs, -3))?].concat();
        let theirs = PublicKey::from_sec1_bytes(&point).ok()?;
        let key = new_key().ok()?;
        let secret = key.diffie_hellman(&theirs);
        let z = secret.raw_secret_bytes();
        let (hmac, aes) = match protocol {
            1 => (Sha256::digest(z).into(), Sha256::digest(z).into()),
            _ => (
                derive(z, &[0; 32], b"CTAP2 HMAC key").ok()?,
                derive(z, &[0; 32], b"CTAP2 AES key").ok()?,
            ),
        };
        let mine = key.public_key().to_sec1_bytes();
        let ours = Cbor::Map(map([
            (1, int(2)),
            (3, int(-25)),
            (-1, int(1)),
            (-2, Cbor::Bytes(mine.get(1..33)?.to_vec())),
            (-3, Cbor::Bytes(mine.get(33..65)?.to_vec())),
        ]));
        Some(Self {
            protocol,
            hmac,
            aes,
            ours,
        })
    }

    pub fn encrypt(&self, plain: &[u8]) -> Option<Vec<u8>> {
        if self.protocol == 1 {
            return cbc(&self.aes, [0; 16], plain, true);
        }
        let iv = random::<16>().ok()?;
        Some([&iv[..], &cbc(&self.aes, iv, plain, true)?].concat())
    }

    pub fn decrypt(&self, sealed: &[u8]) -> Option<Vec<u8>> {
        if self.protocol == 1 {
            return cbc(&self.aes, [0; 16], sealed, false);
        }
        let (iv, sealed) = sealed.split_at_checked(16)?;
        cbc(&self.aes, iv.try_into().ok()?, sealed, false)
    }
}

/// AES-256-CBC without padding, as the PIN protocols use it.
fn cbc(key: &[u8; 32], iv: [u8; 16], data: &[u8], encrypt: bool) -> Option<Vec<u8>> {
    if !data.len().is_multiple_of(16) {
        return None;
    }
    let cipher = Aes256::new_from_slice(key).ok()?;
    let mut last = iv;
    let mut out = Vec::with_capacity(data.len());
    for chunk in data.chunks(16) {
        let given: [u8; 16] = chunk.try_into().ok()?;
        let mut block = given;
        if encrypt {
            block.iter_mut().zip(last).for_each(|(b, l)| *b ^= l);
        }
        let mut done = Block::from(block);
        match encrypt {
            true => cipher.encrypt_block(&mut done),
            false => cipher.decrypt_block(&mut done),
        }
        let mut done: [u8; 16] = done.into();
        if !encrypt {
            done.iter_mut().zip(last).for_each(|(b, l)| *b ^= l);
        }
        last = if encrypt { done } else { given };
        out.extend(done);
    }
    Some(out)
}

/// The PIN protocols' `authenticate`: all of the HMAC in the second, its first 16 bytes in the first.
pub fn authenticate(protocol: u8, key: &[u8], message: &[u8]) -> Option<Vec<u8>> {
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(key).ok()?;
    mac.update(message);
    let mut out = mac.finalize().into_bytes().to_vec();
    out.truncate(if protocol == 1 { 16 } else { 32 });
    Some(out)
}
