//! The keys that open Chromium's encrypted cookies, on each OS.
//!
//! | Prefix | macOS | Windows | Linux |
//! |---|---|---|---|
//! | `v10` | AES-128-CBC, key from the Keychain password | AES-256-GCM, key from `Local State`, sealed with DPAPI | AES-128-CBC, key from the fixed password "peanuts" |
//! | `v11` | as `v10` | not used | AES-128-CBC, key from the keyring's password |
//! | `v20` | not used | App-Bound: never opened | not used |
//!
//! Chrome's `v20` App-Bound cookies are locked to the browser itself. This crate never tries to
//! open them, and never reads `os_crypt.app_bound_encrypted_key`: reaching that key means posing
//! as the browser, which is how cookie-stealing malware works. They count as `locked_to_browser`.
//!
//! The Linux logic ([`ChromiumKeys::from_linux_secret`] and the empty-password fallback in
//! `chromium.rs`) is ported from bb, `apps/desktop/src/browser-import/chromium-keys.ts` and
//! `chromium-cookies.ts` (<https://github.com/get-bb/bb>), under this notice:
//!
//! > MIT License
//! >
//! > Copyright (c) 2026 Michael Yong
//! >
//! > Permission is hereby granted, free of charge, to any person obtaining a copy of this software
//! > and associated documentation files (the "Software"), to deal in the Software without
//! > restriction, including without limitation the rights to use, copy, modify, merge, publish,
//! > distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
//! > Software is furnished to do so, subject to the following conditions:
//! >
//! > The above copyright notice and this permission notice shall be included in all copies or
//! > substantial portions of the Software.
//! >
//! > THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
//! > BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
//! > NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
//! > DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//! > OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

use crate::{Error, Family, Profile, SecretError};

/// PBKDF2 salt Chromium uses on macOS and Linux.
const SALT: &[u8] = b"saltysalt";
/// PBKDF2 iterations Chromium uses on macOS.
const MACOS_ITERATIONS: u32 = 1003;
/// PBKDF2 iterations Chromium uses on Linux.
const LINUX_ITERATIONS: u32 = 1;
/// The password Chromium on Linux uses for every `v10` value.
const LINUX_V10_PASSWORD: &[u8] = b"peanuts";

fn derive(password: &[u8], iterations: u32) -> [u8; 16] {
    pbkdf2::pbkdf2_hmac_array::<sha1::Sha1, 16>(password, SALT, iterations)
}

/// What opens a Chromium browser's cookies. Holds secrets, so its `Debug` shows none.
#[derive(Clone, Default)]
pub struct ChromiumKeys {
    pub(crate) cbc_v10: Option<[u8; 16]>,
    pub(crate) cbc_v11: Option<[u8; 16]>,
    /// Linux: Chromium seals with the empty password when it can't reach a keyring.
    pub(crate) cbc_empty: Option<[u8; 16]>,
    pub(crate) gcm_v10: Option<[u8; 32]>,
    /// The key Firefox and the browsers built on it seal card numbers with.
    pub(crate) firefox: Option<[u8; 16]>,
    /// Why `cbc_v11` is missing, for telling the user.
    v11_failure: Option<SecretError>,
}

impl std::fmt::Debug for ChromiumKeys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ChromiumKeys")
            .field("cbc_v10", &self.cbc_v10.is_some())
            .field("cbc_v11", &self.cbc_v11.is_some())
            .field("cbc_empty", &self.cbc_empty.is_some())
            .field("gcm_v10", &self.gcm_v10.is_some())
            .field("firefox", &self.firefox.is_some())
            .field("v11_failure", &self.v11_failure)
            .finish()
    }
}

impl ChromiumKeys {
    /// Keys from the browser's "Safe Storage" password in the macOS Keychain. `v11` there means
    /// another key, used only for a data folder the user moved, so those values stay closed.
    pub fn from_macos_password(password: &[u8]) -> Self {
        Self {
            cbc_v10: Some(derive(password, MACOS_ITERATIONS)),
            ..Self::default()
        }
    }

    /// Keys from the unsealed master key in Windows' `Local State`. `v20` values stay closed.
    pub fn from_windows_key(key: [u8; 32]) -> Self {
        Self {
            gcm_v10: Some(key),
            ..Self::default()
        }
    }

    /// The key of a browser built on Firefox, as its `OSKeyStore` keeps it.
    pub fn from_firefox_key(key: [u8; 16]) -> Self {
        Self {
            firefox: Some(key),
            ..Self::default()
        }
    }

    /// Keys for Linux, from the keyring lookup of the browser's password. `v10` values never need
    /// the keyring, so a keyring that is absent or has no entry still gives keys, with
    /// [`v11_failure`](Self::v11_failure) saying why `v11` values can't open. One the user has to
    /// unlock or allow is an error, because they can fix it and try again.
    pub fn from_linux_secret(secret: Result<&[u8], SecretError>) -> Result<Self, Error> {
        let mut keys = Self {
            cbc_v10: Some(derive(LINUX_V10_PASSWORD, LINUX_ITERATIONS)),
            cbc_empty: Some(derive(b"", LINUX_ITERATIONS)),
            ..Self::default()
        };
        match secret {
            Ok(secret) => keys.cbc_v11 = Some(derive(secret, LINUX_ITERATIONS)),
            Err(failure @ (SecretError::Locked | SecretError::Denied)) => {
                return Err(Error::Secret(failure));
            }
            Err(failure) => keys.v11_failure = Some(failure),
        }
        Ok(keys)
    }

    /// Whether there is no key here at all, so nothing encrypted was expected to open.
    pub(crate) fn is_empty(&self) -> bool {
        self.cbc_v10.is_none() && self.cbc_v11.is_none() && self.gcm_v10.is_none()
    }

    /// Why this browser's `v11` values can't be opened, when the keyring wouldn't help.
    pub fn v11_failure(&self) -> Option<&SecretError> {
        self.v11_failure.as_ref()
    }
}

/// Fetches the keys that open `profile`'s cookies from wherever this OS keeps them. macOS may ask
/// the user to allow it; Windows and Linux never ask. For the Firefox family it is the key of their
/// saved cards, the one thing they lock with the OS.
pub fn chromium_keys(profile: &Profile) -> Result<ChromiumKeys, Error> {
    if profile.family == Family::Firefox {
        return firefox_key(profile);
    }
    #[cfg(target_os = "macos")]
    {
        let service = profile
            .keychain_service
            .as_deref()
            .ok_or(Error::Secret(SecretError::NotFound))?;
        let password = crate::chromium_password(service, profile.keychain_account.as_deref())
            .map_err(|err| match err {
                Error::Keychain(err) => Error::Secret(err.into()),
                other => other,
            })?;
        Ok(ChromiumKeys::from_macos_password(&password))
    }
    #[cfg(windows)]
    {
        let path = profile
            .local_state
            .as_deref()
            .ok_or(Error::Secret(SecretError::NotFound))?;
        let state = std::fs::read(path).map_err(|err| crate::sqlite::io_error(path, err))?;
        let key = dpapi::unprotect(&windows_sealed_key(&state)?)?;
        let key: [u8; 32] = key
            .try_into()
            .map_err(|_| Error::Format("Local State key isn't 32 bytes".to_owned()))?;
        Ok(ChromiumKeys::from_windows_key(key))
    }
    #[cfg(target_os = "linux")]
    {
        // Never this crate's own engine's item, even to see whether it's there.
        if crate::key_off_limits(profile) {
            return Err(Error::Secret(SecretError::Denied));
        }
        let secret = (profile.linux_secret_application.as_deref())
            .ok_or(SecretError::NotFound)
            .and_then(linux_secret);
        ChromiumKeys::from_linux_secret(secret.as_deref().map_err(Clone::clone))
    }
    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    {
        let _ = profile;
        Err(Error::Secret(SecretError::NoStore))
    }
}

/// The key a browser built on Firefox seals its cards with, which macOS asks the user about as for any
/// other browser's. It is found by its account, `<app> Encrypted Storage`: Firefox gives it no service.
#[cfg(target_os = "macos")]
fn firefox_key(profile: &Profile) -> Result<ChromiumKeys, Error> {
    // Firefox's editions all go by the one name.
    let app = profile.browser.split(' ').next().unwrap_or_default();
    let account = format!("{app} Encrypted Storage");
    let key = crate::keychain_item(|search| _ = search.account(&account)).map_err(|e| match e {
        Error::Keychain(err) => Error::Secret(err.into()),
        other => other,
    })?;
    let key = (key.try_into()).map_err(|_| Error::Format("its card key isn't 16 bytes".into()))?;
    Ok(ChromiumKeys::from_firefox_key(key))
}

// shortcut: macOS only. Windows keeps this key in its Credential Manager and Linux in the keyring;
// read them there once someone needs their Firefox cards from those.
#[cfg(not(target_os = "macos"))]
fn firefox_key(_: &Profile) -> Result<ChromiumKeys, Error> {
    Err(Error::NotReadable("Firefox's cards on this system"))
}

/// The browser's Safe Storage password from the Secret Service, found by its `application`
/// attribute as Chromium saves it. A locked keyring is never unlocked here: that would prompt.
#[cfg(target_os = "linux")]
fn linux_secret(application: &str) -> Result<Vec<u8>, SecretError> {
    use secret_service::{EncryptionType, blocking::SecretService};
    let other = |e: secret_service::Error| SecretError::Other(e.to_string());
    let store = SecretService::connect(EncryptionType::Dh).map_err(|_| SecretError::NoStore)?;
    let attributes = std::collections::HashMap::from([("application", application)]);
    let found = store.search_items(attributes).map_err(other)?;
    match found.unlocked.first() {
        Some(item) => item.get_secret().map_err(other),
        None if found.locked.is_empty() => Err(SecretError::NotFound),
        None => Err(SecretError::Locked),
    }
}

/// The DPAPI-sealed master key from a `Local State` file: `os_crypt.encrypted_key`, base64 of
/// `DPAPI` and the sealed bytes. A browser with none has nothing this crate can open.
#[cfg(windows)]
pub(crate) fn windows_sealed_key(local_state: &[u8]) -> Result<Vec<u8>, Error> {
    use base64::Engine;

    let state: serde_json::Value = serde_json::from_slice(local_state)
        .map_err(|err| Error::Format(format!("Local State: {err}")))?;
    let encoded = state
        .pointer("/os_crypt/encrypted_key")
        .and_then(serde_json::Value::as_str)
        .ok_or(Error::Secret(SecretError::NotFound))?;
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|err| Error::Format(format!("Local State key: {err}")))?;
    decoded
        .strip_prefix(b"DPAPI")
        .map(<[u8]>::to_vec)
        .ok_or_else(|| Error::Format("Local State key has no DPAPI prefix".to_owned()))
}

/// Windows' Data Protection API, which seals data to the signed-in user.
#[cfg(windows)]
#[allow(unsafe_code)]
pub(crate) mod dpapi {
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Foundation::{ERROR_ACCESS_DENIED, GetLastError, LocalFree};
    use windows_sys::Win32::Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptUnprotectData,
    };

    use crate::{Error, SecretError};

    /// DPAPI's answer when the key was sealed for another user or machine.
    const NTE_BAD_KEY_STATE: u32 = 0x8009_000B;

    /// Opens data sealed for this user. Refuses rather than showing any prompt.
    pub(crate) fn unprotect(sealed: &[u8]) -> Result<Vec<u8>, Error> {
        let too_long = || Error::Format("sealed key too long".to_owned());
        let input = CRYPT_INTEGER_BLOB {
            cbData: u32::try_from(sealed.len()).map_err(|_| too_long())?,
            pbData: sealed.as_ptr().cast_mut(),
        };
        let mut output = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: null_mut(),
        };
        // SAFETY: `input` borrows `sealed`, which outlives the call and isn't written through.
        // `output` is an out-parameter the call fills on success.
        let ok = unsafe {
            CryptUnprotectData(
                &raw const input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &raw mut output,
            )
        };
        if ok == 0 {
            // SAFETY: only reads this thread's last error.
            let code = unsafe { GetLastError() };
            return Err(Error::Secret(match code {
                ERROR_ACCESS_DENIED | NTE_BAD_KEY_STATE => SecretError::Denied,
                code => SecretError::Other(format!("DPAPI error {code:#x}")),
            }));
        }
        // SAFETY: on success `output` points to `cbData` bytes that DPAPI allocated with
        // LocalAlloc; they are copied out, then freed once.
        let plain = unsafe {
            let plain = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
            LocalFree(output.pbData.cast());
            plain
        };
        Ok(plain)
    }
}
