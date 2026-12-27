//! Firefox's saved passwords: `logins.json`, or `logins.db` once a profile has moved to it, opened
//! with the keys in `key4.db`.
//!
//! The keys are sealed with the user's primary password, which is empty unless they set one, so
//! every other profile opens without asking anyone. The formats follow Mozilla's NSS
//! (`sftkpwd.c`, `pk11sdr.c`) and `application-services` (`logins`, `jwcrypto`) sources.

use std::path::{Path, PathBuf};

use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use cbc::cipher::block_padding::Pkcs7;
use cbc::cipher::{BlockModeDecrypt, KeyIvInit};
use pbkdf2::hmac::{Hmac, Mac};
use serde_json::Value;
use sha1::Sha1;
use sha2::{Digest, Sha256, Sha384, Sha512};

use crate::sqlite::{each_row, io_error, open_copy, text};
use crate::{Error, LeftOut, Passwords, SavedLogin, is_web};

/// Object identifiers, as their DER contents.
const PBES2: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x05, 0x0d];
const PBKDF2: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x05, 0x0c];
const HMAC_SHA256: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x02, 0x09];
const AES256_CBC: &[u8] = &[0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x01, 0x2a];
const SHA1_TRIPLE_DES: &[u8] = &[
    0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x0c, 0x05, 0x01, 0x03,
];
const TRIPLE_DES_CBC: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x03, 0x07];

const SEQUENCE: u8 = 0x30;
const OID: u8 = 0x06;
const OCTETS: u8 = 0x04;
const INTEGER: u8 = 0x02;

/// More rounds than this is a broken file, not a stronger key: Firefox uses 10,000.
const MAX_ROUNDS: u32 = 1_000_000;

/// The file a profile keeps its logins in. Firefox leaves `logins.json` behind when it moves a
/// profile to `logins.db`, and keeps writing both while it hasn't.
pub(super) fn store(dir: &Path) -> PathBuf {
    let moved = std::fs::read_to_string(dir.join("prefs.js")).is_ok_and(|prefs| {
        prefs.lines().any(|line| {
            line.strip_prefix(r#"user_pref("signon.storage.rust.active","#)
                .is_some_and(|value| value.trim_start().starts_with("true)"))
        })
    });
    if moved || (!dir.join("logins.json").is_file() && dir.join("logins.db").is_file()) {
        dir.join("logins.db")
    } else {
        dir.join("logins.json")
    }
}

/// A login whose name and password are still sealed.
struct Sealed {
    login: SavedLogin,
    secret: Secret,
}

enum Secret {
    /// `logins.json`: each its own base64 blob.
    Each { username: String, password: String },
    /// `logins.db`: both in one compact JWE.
    Both(String),
}

/// One key of `key4.db`, opened.
struct Key {
    id: Vec<u8>,
    label: Vec<u8>,
    value: Vec<u8>,
}

/// Reads and opens the saved logins of the profile at `dir`.
pub(crate) fn read(dir: &Path) -> Result<Passwords, Error> {
    let store = store(dir);
    let mut out = Passwords::default();
    let sealed = if store.ends_with("logins.db") {
        sealed_in_db(&store, &mut out.left)
    } else {
        sealed_in_json(&store, &mut out.left)
    };
    let sealed = match sealed {
        Ok(sealed) => sealed,
        Err(Error::NotFound(_)) => return Ok(out),
        Err(err) => return Err(err),
    };
    if sealed.is_empty() {
        return Ok(out);
    }
    let keys = keys(dir)?;
    for Sealed { mut login, secret } in sealed {
        match open(&secret, &keys) {
            Some((_, password)) if password.is_empty() => out.left.add("no_password", 1),
            Some((username, password)) => {
                login.username = username;
                login.password = password;
                out.logins.push(login);
            }
            None => out.left.add("unreadable", 1),
        }
    }
    Ok(out)
}

/// A login for `origin`, or `None`, counted, when it isn't for a website.
fn web_login(
    origin: &str,
    action: &str,
    changed: Option<i64>,
    left: &mut LeftOut,
) -> Option<SavedLogin> {
    if !is_web(origin) {
        // The user's own Mozilla account, kept among the logins, only works inside the browser.
        left.add(
            if origin.starts_with("chrome://") {
                "browser_account"
            } else {
                "not_web"
            },
            1,
        );
        return None;
    }
    Some(SavedLogin {
        origin: origin.to_owned(),
        action_url: action.to_owned(),
        username: String::new(),
        password: String::new(),
        notes: String::new(),
        otpauth: String::new(),
        changed_ms: changed.filter(|ms| *ms > 0),
    })
}

fn sealed_in_json(path: &Path, left: &mut LeftOut) -> Result<Vec<Sealed>, Error> {
    let data = std::fs::read(path).map_err(|err| io_error(path, err))?;
    let store: Value = serde_json::from_slice(&data)
        .map_err(|err| Error::Format(format!("logins.json: {err}")))?;
    let logins = store
        .get("logins")
        .and_then(Value::as_array)
        .ok_or_else(|| Error::Format("logins.json: no logins".to_owned()))?;
    let mut out = Vec::new();
    for login in logins {
        // A deleted login stays as a marker for sync.
        if login.get("deleted").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let field = |name: &str| login.get(name).and_then(Value::as_str);
        let (Some(origin), Some(username), Some(password)) = (
            field("hostname"),
            field("encryptedUsername"),
            field("encryptedPassword"),
        ) else {
            left.add("malformed", 1);
            continue;
        };
        let changed = login.get("timePasswordChanged").and_then(Value::as_i64);
        let action = field("formSubmitURL").unwrap_or_default();
        out.extend(
            web_login(origin, action, changed, left).map(|login| Sealed {
                login,
                secret: Secret::Each {
                    username: username.to_owned(),
                    password: password.to_owned(),
                },
            }),
        );
    }
    Ok(out)
}

fn sealed_in_db(path: &Path, left: &mut LeftOut) -> Result<Vec<Sealed>, Error> {
    let conn = open_copy(path)?;
    let mut out = Vec::new();
    // `loginsM` mirrors the sync server; a row there is overridden once `loginsL` has its own.
    each_row(
        &conn,
        "SELECT origin, formActionOrigin, timePasswordChanged, secFields FROM loginsL
         WHERE is_deleted = 0
         UNION ALL
         SELECT origin, formActionOrigin, timePasswordChanged, secFields FROM loginsM
         WHERE is_overridden = 0",
        left,
        |row, left| {
            let (origin, action) = (text(row, 0)?, text(row, 1)?);
            let (changed, secret) = (row.get(2)?, row.get(3)?);
            out.extend(
                web_login(&origin, &action, changed, left).map(|login| Sealed {
                    login,
                    secret: Secret::Both(secret),
                }),
            );
            Ok(())
        },
    )?;
    Ok(out)
}

/// The keys in the profile's `key4.db`; none when the file is gone.
fn keys(dir: &Path) -> Result<Vec<Key>, Error> {
    let conn = match open_copy(&dir.join("key4.db")) {
        Ok(conn) => conn,
        Err(Error::NotFound(_)) => return Ok(Vec::new()),
        Err(err) => return Err(err),
    };
    let (salt, check): (Vec<u8>, Vec<u8>) = conn.query_row(
        "SELECT item1, item2 FROM metaData WHERE id = 'password'",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let check = Blob::parse(&check, &salt)
        .ok_or_else(|| Error::Format("key4.db: unknown password check".to_owned()))?;
    // It only opens to this with the right primary password, here the empty one.
    if !check
        .open()
        .is_some_and(|plain| plain.starts_with(b"password-check"))
    {
        return Err(Error::PrimaryPassword);
    }
    let mut keys = Vec::new();
    // `a11` is the key's value, `a102` its id and `a3` its label (NSS's `CKA_*` numbers in hex).
    // Rows without them, or sealed another way, are certificates' keys; a login whose key is
    // missing counts as unreadable.
    each_row(
        &conn,
        "SELECT a11, a102, a3 FROM nssPrivate WHERE a11 IS NOT NULL",
        &mut LeftOut::default(),
        |row, _| {
            let bytes = |index| {
                let value = row.get_ref(index)?;
                Ok::<_, rusqlite::Error>(value.as_bytes_or_null()?.unwrap_or_default().to_vec())
            };
            if let Some(value) = Blob::parse(&bytes(0)?, &salt).and_then(|blob| blob.open()) {
                keys.push(Key {
                    id: bytes(1)?,
                    label: bytes(2)?,
                    value,
                });
            }
            Ok(())
        },
    )?;
    Ok(keys)
}

/// A login's name and password.
fn open(secret: &Secret, keys: &[Key]) -> Option<(String, String)> {
    match secret {
        Secret::Each { username, password } => {
            Some((open_field(username, keys)?, open_field(password, keys)?))
        }
        Secret::Both(jwe) => {
            let fields = open_jwe(jwe, keys)?;
            let field = |name: &str| fields.get(name)?.as_str().map(str::to_owned);
            Some((field("u")?, field("p")?))
        }
    }
}

/// Opens one `logins.json` field: the key's id, the cipher with its IV, and the ciphertext.
fn open_field(sealed: &str, keys: &[Key]) -> Option<String> {
    let sealed = STANDARD.decode(sealed).ok()?;
    let mut body = der(&mut sealed.as_slice(), SEQUENCE)?;
    let id = der(&mut body, OCTETS)?;
    let mut cipher = der(&mut body, SEQUENCE)?;
    let key_len = match der(&mut cipher, OID)? {
        TRIPLE_DES_CBC => 24,
        AES256_CBC => 32,
        _ => return None,
    };
    let iv = der(&mut cipher, OCTETS)?;
    let ciphertext = der(&mut body, OCTETS)?;
    let plain = keys
        .iter()
        .filter(|key| key.id == id && key.value.len() == key_len)
        .find_map(|key| decrypt(&key.value, iv, ciphertext))?;
    String::from_utf8(plain).ok()
}

/// Opens a `logins.db` row: a compact JWE sealed directly with the `as-logins-key`.
fn open_jwe(jwe: &str, keys: &[Key]) -> Option<Value> {
    let mut parts = jwe.split('.');
    let header = parts.next()?;
    let _wrapped_key = parts.next()?;
    let iv = URL_SAFE_NO_PAD.decode(parts.next()?).ok()?;
    let mut sealed = URL_SAFE_NO_PAD.decode(parts.next()?).ok()?;
    sealed.extend(URL_SAFE_NO_PAD.decode(parts.next()?).ok()?);
    let nonce = Nonce::try_from(iv.as_slice()).ok()?;
    keys.iter()
        .filter(|key| key.label == b"as-logins-key")
        .find_map(|key| {
            let payload = Payload {
                msg: &sealed,
                aad: header.as_bytes(),
            };
            let plain = Aes256Gcm::new_from_slice(&key.value)
                .ok()?
                .decrypt(&nonce, payload)
                .ok()?;
            serde_json::from_slice(&plain).ok()
        })
}

/// A value of `key4.db` with the key and IV that open it, both made from the primary password.
struct Blob {
    key: Vec<u8>,
    iv: Vec<u8>,
    ciphertext: Vec<u8>,
}

impl Blob {
    /// Reads `sealed`, for the empty primary password and the database's `salt`; `None` when it's
    /// sealed in a way Firefox hasn't used.
    fn parse(sealed: &[u8], salt: &[u8]) -> Option<Self> {
        let mut body = der(&mut &*sealed, SEQUENCE)?;
        let mut cipher = der(&mut body, SEQUENCE)?;
        let ciphertext = der(&mut body, OCTETS)?.to_vec();
        // The password would follow the salt. A newer database has a longer salt, and hashes it
        // with the hash of that length.
        let password = match salt.len() {
            32 => Sha256::digest(salt).to_vec(),
            48 => Sha384::digest(salt).to_vec(),
            64 => Sha512::digest(salt).to_vec(),
            _ => Sha1::digest(salt).to_vec(),
        };
        let scheme = der(&mut cipher, OID)?;
        let mut params = der(&mut cipher, SEQUENCE)?;
        let (key, iv) = match scheme {
            PBES2 => pbes2(&password, params)?,
            SHA1_TRIPLE_DES => {
                let salt = der(&mut params, OCTETS)?;
                sha1_triple_des(&password, salt, rounds(&mut params)?)?
            }
            _ => return None,
        };
        Some(Self {
            key,
            iv,
            ciphertext,
        })
    }

    fn open(&self) -> Option<Vec<u8>> {
        decrypt(&self.key, &self.iv, &self.ciphertext)
    }
}

/// The key and IV of a value sealed with AES-256.
fn pbes2(password: &[u8], mut params: &[u8]) -> Option<(Vec<u8>, Vec<u8>)> {
    let mut derivation = der(&mut params, SEQUENCE)?;
    let mut cipher = der(&mut params, SEQUENCE)?;
    if der(&mut derivation, OID)? != PBKDF2 || der(&mut cipher, OID)? != AES256_CBC {
        return None;
    }
    let mut derivation = der(&mut derivation, SEQUENCE)?;
    let salt = der(&mut derivation, OCTETS)?;
    let rounds = rounds(&mut derivation)?;
    let _key_len = der(&mut derivation, INTEGER)?;
    if der(&mut der(&mut derivation, SEQUENCE)?, OID)? != HMAC_SHA256 {
        return None;
    }
    let key = pbkdf2::pbkdf2_hmac_array::<Sha256, 32>(password, salt, rounds);
    // NSS writes 14 random bytes and decrypts with their whole DER encoding, 16 bytes, as the IV.
    Some((key.to_vec(), cipher.to_vec()))
}

/// The key and IV of a value sealed by an older Firefox, by NSS's own reading of PKCS #12.
fn sha1_triple_des(password: &[u8], salt: &[u8], rounds: u32) -> Option<(Vec<u8>, Vec<u8>)> {
    let mut hashed = Sha1::new()
        .chain_update(password)
        .chain_update(salt)
        .finalize();
    for _ in 1..rounds {
        hashed = Sha1::digest(hashed);
    }
    let hmac = |parts: [&[u8]; 2]| {
        let mut mac = Hmac::<Sha1>::new_from_slice(&hashed).ok()?;
        parts.iter().for_each(|part| mac.update(part));
        Some(mac.finalize().into_bytes().to_vec())
    };
    let mut padded = salt.to_vec();
    padded.resize(salt.len().max(20), 0);
    let mut derived = hmac([&padded, salt])?;
    derived.extend(hmac([&hmac([&padded, &[]])?, salt])?);
    Some((derived[..24].to_vec(), derived[32..].to_vec()))
}

/// CBC with PKCS #7 padding, by the cipher the key's length says.
fn decrypt(key: &[u8], iv: &[u8], ciphertext: &[u8]) -> Option<Vec<u8>> {
    match key.len() {
        24 => cbc::Decryptor::<des::TdesEde3>::new_from_slices(key, iv)
            .ok()?
            .decrypt_padded_vec::<Pkcs7>(ciphertext)
            .ok(),
        32 => cbc::Decryptor::<aes::Aes256>::new_from_slices(key, iv)
            .ok()?
            .decrypt_padded_vec::<Pkcs7>(ciphertext)
            .ok(),
        _ => None,
    }
}

/// Takes the next DER value off `data`, which must have this `tag`.
fn der<'a>(data: &mut &'a [u8], tag: u8) -> Option<&'a [u8]> {
    let (&[found, first], mut rest) = data.split_first_chunk::<2>()?;
    if found != tag {
        return None;
    }
    let len = if first < 0x80 {
        usize::from(first)
    } else {
        let (len, after) = rest.split_at_checked(usize::from(first & 0x7f))?;
        rest = after;
        number(len)?
    };
    let (value, rest) = rest.split_at_checked(len)?;
    *data = rest;
    Some(value)
}

/// A big-endian number of up to four bytes.
fn number(bytes: &[u8]) -> Option<usize> {
    (bytes.len() <= 4).then(|| {
        bytes
            .iter()
            .fold(0, |number, byte| number << 8 | usize::from(*byte))
    })
}

fn rounds(data: &mut &[u8]) -> Option<u32> {
    let rounds = u32::try_from(number(der(data, INTEGER)?)?).ok()?;
    (1..=MAX_ROUNDS).contains(&rounds).then_some(rounds)
}
