//! The encrypted line to a phone (CTAP 2.2's hybrid transport): keys drawn from the QR code's secret, the handshake
//! `Noise_KNpsk0_P256_AESGCM_SHA256`, then numbered AES-GCM messages.

use super::{failed, random};
use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use brigadier::browser::passkeys::Refusal;
use hkdf::Hkdf;
use p256::{PublicKey, SecretKey};
use sha2::{Digest, Sha256};

const PROTOCOL: &[u8; 32] = b"Noise_KNpsk0_P256_AESGCM_SHA256\0";
/// An uncompressed P-256 point.
const POINT: usize = 65;
/// Messages are padded to a multiple of this, so their length says nothing.
const BLOCK: usize = 32;

fn broken() -> Refusal {
    failed("The phone's connection couldn't be trusted. Scan the code again.")
}

pub fn derive<const N: usize>(secret: &[u8], salt: &[u8], info: &[u8]) -> Result<[u8; N], Refusal> {
    let mut out = [0; N];
    (Hkdf::<Sha256>::new(Some(salt), secret).expand(info, &mut out)).map_err(|_| broken())?;
    Ok(out)
}

pub fn new_key() -> Result<SecretKey, Refusal> {
    // Nearly every 32 bytes are a key; the few that aren't are drawn again.
    loop {
        if let Ok(key) = SecretKey::from_slice(&random::<32>()?) {
            return Ok(key);
        }
    }
}

fn point(key: &SecretKey) -> Box<[u8]> {
    key.public_key().to_sec1_bytes()
}

fn seal(key: &[u8; 32], nonce: [u8; 12], aad: &[u8], msg: &[u8]) -> Result<Vec<u8>, Refusal> {
    (Aes256Gcm::new(key.into()).encrypt(&Nonce::from(nonce), Payload { msg, aad }))
        .map_err(|_| broken())
}

fn open(key: &[u8; 32], nonce: [u8; 12], aad: &[u8], msg: &[u8]) -> Option<Vec<u8>> {
    (Aes256Gcm::new(key.into()).decrypt(&Nonce::from(nonce), Payload { msg, aad })).ok()
}

/// Splits 64 derived bytes into two keys.
fn halves(bytes: [u8; 64]) -> ([u8; 32], [u8; 32]) {
    let (mut a, mut b) = ([0; 32], [0; 32]);
    a.copy_from_slice(&bytes[..32]);
    b.copy_from_slice(&bytes[32..]);
    (a, b)
}

/// Noise's running state: every step changes both the hash and the chained key.
struct Symmetric {
    chain: [u8; 32],
    hash: [u8; 32],
    /// Used once each, so its nonce is always zero.
    key: [u8; 32],
}

impl Symmetric {
    fn mix_hash(&mut self, data: &[u8]) {
        self.hash = Sha256::digest([&self.hash[..], data].concat()).into();
    }

    fn mix_key(&mut self, data: &[u8]) -> Result<(), Refusal> {
        (self.chain, self.key) = halves(derive(data, &self.chain, &[])?);
        Ok(())
    }

    /// The secret both sides draw from their own key and the other's.
    fn mix_shared(&mut self, ours: &SecretKey, theirs: &PublicKey) -> Result<(), Refusal> {
        self.mix_key(ours.diffie_hellman(theirs).raw_secret_bytes())
    }
}

/// The handshake between its two messages.
pub struct Handshake {
    state: Symmetric,
    once: SecretKey,
}

impl Handshake {
    /// The first message, for the phone that scanned `identity`'s code and whose signal gave `psk`.
    pub fn start(identity: &SecretKey, psk: &[u8; 32]) -> Result<(Self, Vec<u8>), Refusal> {
        let (chain, hash) = (*PROTOCOL, *PROTOCOL);
        let key = [0; 32];
        let mut state = Symmetric { chain, hash, key };
        state.mix_hash(&[1]);
        state.mix_hash(&point(identity));
        let mixed: [u8; 96] = derive(psk, &state.chain, &[])?;
        state.chain.copy_from_slice(&mixed[..32]);
        state.mix_hash(&mixed[32..64]);
        let once = new_key()?;
        let public = point(&once);
        state.mix_hash(&public);
        // Mixing in our own public point replaces the key the code's secret gave, as that message pattern has it.
        state.mix_key(&public)?;
        let tag = seal(&state.key, [0; 12], &state.hash, &[])?;
        state.mix_hash(&tag);
        Ok((Self { state, once }, [&public[..], &tag].concat()))
    }

    /// The phone's reply: only one that scanned this code can make it.
    pub fn finish(self, identity: &SecretKey, reply: &[u8]) -> Result<Line, Refusal> {
        let Self { mut state, once } = self;
        let (theirs, tag) = reply.split_at_checked(POINT).ok_or_else(broken)?;
        let phone = PublicKey::from_sec1_bytes(theirs).map_err(|_| broken())?;
        state.mix_hash(theirs);
        state.mix_key(theirs)?;
        state.mix_shared(&once, &phone)?;
        state.mix_shared(identity, &phone)?;
        match open(&state.key, [0; 12], &state.hash, tag) {
            Some(empty) if empty.is_empty() => {}
            _ => return Err(broken()),
        }
        let (write, read) = halves(derive(&[], &state.chain, &[])?);
        Ok(Line {
            write: (write, 0),
            read: (read, 0),
            old: true,
        })
    }
}

/// The open line: each way its own key, and a count that is the next message's nonce.
pub struct Line {
    write: ([u8; 32], u32),
    read: ([u8; 32], u32),
    /// Older phones number messages another way; the first one that arrives shows which.
    old: bool,
}

/// A message's nonce, and the data an older phone also signs.
fn numbered(count: u32, old: bool) -> ([u8; 12], &'static [u8]) {
    let mut nonce = [0; 12];
    match old {
        true => nonce[..4].copy_from_slice(&count.to_le_bytes()),
        false => nonce[8..].copy_from_slice(&count.to_be_bytes()),
    }
    (nonce, if old { &[2] } else { &[] })
}

impl Line {
    pub fn encrypt(&mut self, message: &[u8]) -> Result<Vec<u8>, Refusal> {
        let zeros = BLOCK - 1 - message.len() % BLOCK;
        let mut padded = message.to_vec();
        padded.resize(message.len() + zeros, 0);
        padded.push(zeros as u8);
        let (nonce, aad) = numbered(self.write.1, self.old);
        self.write.1 += 1;
        seal(&self.write.0, nonce, aad, &padded)
    }

    pub fn decrypt(&mut self, sealed: &[u8]) -> Result<Vec<u8>, Refusal> {
        let (key, count) = self.read;
        let read = |old| {
            let (nonce, aad) = numbered(count, old);
            open(&key, nonce, aad, sealed)
        };
        let mut plain = read(self.old);
        if plain.is_none() && self.old && count == 0 {
            self.old = false;
            plain = read(false);
        }
        let mut plain = plain.ok_or_else(broken)?;
        self.read.1 += 1;
        let zeros = plain.pop().ok_or_else(broken)?;
        let end = (plain.len().checked_sub(zeros.into())).ok_or_else(broken)?;
        plain.truncate(end);
        Ok(plain)
    }
}
