//! Apple's own passkey window, for the passkeys in iCloud Keychain. Only the app's process can open it, so main does
//! that with the request written here (crates/panel/src/passkeys.m) and hands back what macOS answered.

use super::ctap::{Asked, bytes, decode, encode, map, text};
use super::{failed, tell};
use brigadier::browser::passkeys::{ES256, Refusal, b64, unb64};
use serde_cbor_2::Value as Cbor;
use serde_json::{Value, json};
use std::sync::mpsc;

/// The card drops Apple's window, says why, and goes on with its other ways.
fn unavailable(why: &str) -> Refusal {
    Refusal::new("AppleUnavailable", why)
}

/// What the app's addon reads. macOS throws at bytes it can't take, so all of them are checked here.
fn request(asked: &Asked) -> Result<Value, Refusal> {
    let ask = &asked.ask;
    let options = &ask.options;
    let known = match ask.create {
        true => &options.exclude_credentials,
        false => &options.allow_credentials,
    };
    let known = (known.iter())
        .map(|k| unb64(&k.id).map(|id| b64(&id)))
        .collect::<Result<Vec<_>, _>>()?;
    let mut request = json!({
        "create": ask.create, "rpId": asked.rp_id, "origin": ask.origin,
        "challenge": b64(&unb64(&options.challenge)?),
        "verification": ask.verification(), "known": known,
    });
    if let Some(top) = &ask.top_origin {
        request["topOrigin"] = json!(top);
    }
    if ask.create {
        let user = unb64(&options.user.id)?;
        if user.is_empty() || user.len() > 64 {
            let why = "The site's account id must be 1 to 64 bytes long.";
            return Err(Refusal::new("TypeError", why));
        }
        request["userId"] = json!(b64(&user));
        request["userName"] = json!(options.user.name);
        request["displayName"] = json!(options.user.display_name);
    }
    let blob = ask.large_blob();
    if blob.is_object() {
        let write = blob["write"].as_str().map(unb64).transpose()?;
        request["largeBlob"] = json!({"support": blob["support"], "read": blob["read"] == true});
        if let Some(write) = write {
            request["largeBlob"]["write"] = json!(b64(&write));
        }
    }
    let prf = &options.extensions["prf"];
    if prf.is_object() {
        let salts = |given: &Value| -> Result<Value, Refusal> {
            let first = unb64(given["first"].as_str().unwrap_or_default())?;
            let mut salts = json!({"first": b64(&first)});
            if let Some(second) = given["second"].as_str() {
                salts["second"] = json!(b64(&unb64(second)?));
            }
            Ok(salts)
        };
        request["prf"] = json!({});
        if prf["eval"].is_object() {
            request["prf"]["eval"] = salts(&prf["eval"])?;
        }
        if let Some(own) = prf["evalByCredential"].as_object() {
            let own = (own.iter()).map(|(id, given)| Ok((id.clone(), salts(given)?)));
            request["prf"]["evalByCredential"] =
                Value::Object(own.collect::<Result<_, Refusal>>()?);
        }
    }
    Ok(request)
}

/// Why there is no passkey: the addon's own word, or an `ASAuthorizationError`'s code.
fn refused(asked: &Asked, said: &Value) -> Refusal {
    match (said["error"].as_str(), said["error"].as_i64()) {
        (Some("none"), _) => unavailable(&format!(
            "Apple Passwords has no passkey for {} on this Mac.",
            asked.rp_id
        )),
        (Some("denied"), _) => unavailable(
            "macOS doesn't let Brigadier use your passkeys. You can allow it in System Settings, under Privacy & Security.",
        ),
        (_, Some(1001)) => Refusal::new("AppleCancelled", "Apple's window was closed."),
        (_, Some(1006)) => Refusal::new(
            "InvalidStateError",
            "Apple Passwords already has a passkey for this account.",
        ),
        (_, Some(1010)) => {
            unavailable("This Mac isn't set up to save passkeys in Apple Passwords.")
        }
        _ => match said["message"].as_str().filter(|m| !m.is_empty()) {
            Some(why) => failed(why),
            None => failed("Apple's window couldn't finish this."),
        },
    }
}

pub fn answer(mut asked: Asked, answers: mpsc::Receiver<String>) -> Result<Value, Refusal> {
    if asked.ask.create && !asked.ask.algorithms().contains(&ES256) {
        return Err(unavailable(
            "This site doesn't take the kind of passkey Apple Passwords makes.",
        ));
    }
    tell(json!({"event": "apple", "request": request(&asked)?}));
    let unread = || failed("Apple's answer can't be read.");
    let said = answers.recv().map_err(|_| unread())?;
    let said: Value = serde_json::from_str(&said).map_err(|_| unread())?;
    if !said["error"].is_null() {
        return Err(refused(&asked, &said));
    }
    let part = |name: &str| unb64(said[name].as_str().unwrap_or_default());
    // The signature covers macOS's own client data, so the site gets those bytes, once they say what it asked.
    let given = part("clientData")?;
    let read = |data: &[u8]| serde_json::from_slice::<Value>(data).map_err(|_| unread());
    let (ours, theirs) = (read(&asked.client_data)?, read(&given)?);
    if ["type", "challenge", "origin"]
        .iter()
        .any(|name| ours[name] != theirs[name])
    {
        return Err(failed("Apple answered another request."));
    }
    asked.client_data = given;
    // From here it is a device's answer as any other.
    let id = |id: Vec<u8>| Cbor::Map([(text("id"), Cbor::Bytes(id))].into());
    let reply = match asked.ask.create {
        true => {
            let made = decode(&part("attestation")?).ok_or_else(unread)?;
            let data = bytes(made.get(&text("authData"))).ok_or_else(unread)?;
            map([(2, Cbor::Bytes(data.to_vec()))])
        }
        false => map([
            (1, id(part("id")?)),
            (2, Cbor::Bytes(part("authData")?)),
            (3, Cbor::Bytes(part("signature")?)),
            (4, id(part("user")?)),
        ]),
    };
    // iCloud Keychain's passkeys are on this Mac, and on the user's phone too.
    let transports = ["internal", "hybrid"];
    let mut answer = asked.answer(&encode(reply)?, &transports, true, &said["extensions"])?;
    answer["authenticatorAttachment"] = json!("platform");
    Ok(answer)
}
