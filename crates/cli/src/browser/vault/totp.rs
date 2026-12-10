//! RFC 6238 one-time codes from a saved `otpauth://totp/...` URI or a bare base32 key, with
//! RFC 2104 HMAC over the SHA-1 and SHA-2 the crate already has.

use serde_json::{Value, json};
use sha1::Sha1;
use sha2::{Digest, Sha256, Sha512};

fn hmac<D: Digest>(key: &[u8], msg: &[u8], block: usize) -> Vec<u8> {
    let mut key = if key.len() > block {
        D::digest(key).to_vec()
    } else {
        key.to_vec()
    };
    key.resize(block, 0);
    let pad = |byte: u8| key.iter().map(|k| k ^ byte).collect::<Vec<u8>>();
    let inner = D::new()
        .chain_update(pad(0x36))
        .chain_update(msg)
        .finalize();
    D::new()
        .chain_update(pad(0x5c))
        .chain_update(inner)
        .finalize()
        .to_vec()
}

/// RFC 4648 base32, any case, spaces, dashes and padding ignored.
fn base32(text: &str) -> Option<Vec<u8>> {
    let (mut bits, mut held, mut out) = (0u32, 0u32, Vec::new());
    for c in text
        .chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '=' | '-'))
    {
        let value = match c.to_ascii_uppercase() {
            up @ 'A'..='Z' => up as u32 - 'A' as u32,
            digit @ '2'..='7' => digit as u32 - '2' as u32 + 26,
            _ => return None,
        };
        bits = (bits << 5 | value) & 0xffff;
        held += 5;
        if held >= 8 {
            held -= 8;
            out.push((bits >> held) as u8);
        }
    }
    (!out.is_empty()).then_some(out)
}

/// `{code, remaining, period}` at `unix_secs`, or `None` for a key that isn't a TOTP one.
pub(crate) fn code(otpauth: &str, unix_secs: u64) -> Option<Value> {
    let otpauth = otpauth.trim();
    let (mut secret, mut period, mut digits, mut algorithm) = (otpauth, 30u64, 6u32, "SHA1");
    if let Some(rest) = otpauth.strip_prefix("otpauth://") {
        if !rest.to_ascii_lowercase().starts_with("totp") {
            return None;
        }
        secret = "";
        for (key, value) in rest
            .split_once('?')?
            .1
            .split('&')
            .filter_map(|p| p.split_once('='))
        {
            match key.to_ascii_lowercase().as_str() {
                "secret" => secret = value,
                "period" => period = value.parse().ok().filter(|p| *p > 0)?,
                "digits" => digits = value.parse().ok().filter(|d| (6..=10).contains(d))?,
                "algorithm" => algorithm = value,
                _ => {}
            }
        }
    }
    let key = base32(&secret.replace("%3D", "="))?;
    let counter = (unix_secs / period).to_be_bytes();
    let mac = match algorithm.to_ascii_uppercase().as_str() {
        "SHA1" => hmac::<Sha1>(&key, &counter, 64),
        "SHA256" => hmac::<Sha256>(&key, &counter, 64),
        "SHA512" => hmac::<Sha512>(&key, &counter, 128),
        _ => return None,
    };
    let at = usize::from(mac.last()? & 0x0f);
    let word = u32::from_be_bytes(mac.get(at..at + 4)?.try_into().ok()?) & 0x7fff_ffff;
    let code = u64::from(word) % 10u64.pow(digits);
    Some(json!({
        "code": format!("{code:0width$}", width = digits as usize),
        "remaining": period - unix_secs % period,
        "period": period,
    }))
}
