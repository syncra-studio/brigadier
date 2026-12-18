//! A passkey on a USB security key, through `webauthn-authenticator-rs`: waiting for the key, its PIN and its touch.

use super::ctap::{Asked, CREATE, GET, decode, encode, text};
use super::extensions::{Extras, INFO, Info};
use super::{failed, status, tell};
use brigadier::browser::passkeys::Refusal;
use futures::StreamExt;
use futures::stream::BoxStream;
use serde_cbor_2::Value as Cbor;
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex, mpsc};
use std::time::Duration;
use tokio::runtime::Runtime;
use webauthn_authenticator_rs::AuthenticatorBackendHashedClientData;
use webauthn_authenticator_rs::ctap2::CtapAuthenticator;
use webauthn_authenticator_rs::error::{CtapError, WebauthnCError};
use webauthn_authenticator_rs::transport::{Token, TokenEvent, Transport};
use webauthn_authenticator_rs::types::{CableRequestType, CableState, EnrollSampleStatus};
use webauthn_authenticator_rs::ui::UiCallback;
use webauthn_authenticator_rs::usb::{USBToken, USBTransport};
use webauthn_rs_proto::AuthenticatorTransport;

/// The time a second key already plugged in has to turn up beside the first.
const TOGETHER: Duration = Duration::from_millis(300);

/// The key, its requests and answers passing through here for what the library leaves out: asking for a passkey
/// that signs in by itself (`rk`), whose account an answer is for, and the site's extensions.
struct Key {
    token: USBToken,
    discoverable: Arc<AtomicBool>,
    reply: Arc<Mutex<Vec<u8>>>,
    extras: Arc<Mutex<Extras>>,
}

impl std::fmt::Debug for Key {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.token.fmt(f)
    }
}

fn lock<T>(held: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    held.lock().unwrap_or_else(|e| e.into_inner())
}

#[async_trait::async_trait]
impl Token for Key {
    type Id = <USBToken as Token>::Id;

    fn get_transport(&self) -> AuthenticatorTransport {
        self.token.get_transport()
    }

    async fn transmit_raw<U: UiCallback>(
        &mut self,
        cbor: &[u8],
        ui: &U,
    ) -> Result<Vec<u8>, WebauthnCError> {
        let number = cbor.first().copied().unwrap_or_default();
        let mut command = cbor.to_vec();
        let asks = matches!(number, CREATE | GET);
        if asks {
            let mut members = decode(&cbor[1..]).ok_or(WebauthnCError::Cbor)?;
            let probe = lock(&self.extras).probe(&members);
            if let Some(ask) = probe
                && let Ok(reply) = self.token.transmit_raw(&ask, ui).await
            {
                lock(&self.extras).probed(&reply);
            }
            let agreement = lock(&self.extras).agreement();
            // A key that won't share a key signs in all the same, without the PRF.
            if let Some(ask) = agreement
                && let Ok(reply) = self.token.transmit_raw(&ask, ui).await
            {
                lock(&self.extras).agreed(&reply);
            }
            if number == CREATE && self.discoverable.load(Relaxed) {
                let wants = (members.entry(Cbor::Integer(7)))
                    .or_insert_with(|| Cbor::Map(Default::default()));
                if let Cbor::Map(wants) = wants {
                    wants.insert(text("rk"), Cbor::Bool(true));
                }
            }
            lock(&self.extras).add(&mut members);
            command.truncate(1);
            command.extend(encode(members).map_err(|_| WebauthnCError::Cbor)?);
        }
        let reply = self.token.transmit_raw(&command, ui).await?;
        if number == INFO {
            lock(&self.extras).info = Info::new(&reply);
        }
        if asks {
            *lock(&self.reply) = reply.clone();
            lock(&self.extras).answered(&reply);
            let mut last = None;
            loop {
                let Some(ask) = lock(&self.extras).next(last.as_deref()) else {
                    break;
                };
                last = self.token.transmit_raw(&ask, ui).await.ok();
            }
        }
        Ok(reply)
    }

    async fn cancel(&mut self) -> Result<(), WebauthnCError> {
        self.token.cancel().await
    }

    async fn init(&mut self) -> Result<(), WebauthnCError> {
        self.token.init().await
    }

    async fn close(&mut self) -> Result<(), WebauthnCError> {
        self.token.close().await
    }
}

/// What the key needs from its owner, told once each time it changes.
struct Owner {
    pins: Mutex<mpsc::Receiver<String>>,
    /// Where the PIN given goes too, for a token that writes the key's blob store.
    extras: Arc<Mutex<Extras>>,
    /// Why the last PIN wasn't taken.
    wrong: Mutex<Option<&'static str>>,
    said: Mutex<&'static str>,
}

impl Owner {
    fn say(&self, now: &'static str) {
        let mut said = self.said.lock().unwrap_or_else(|e| e.into_inner());
        if std::mem::replace(&mut *said, now) != now {
            status(now);
        }
    }
}

impl std::fmt::Debug for Owner {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Owner")
    }
}

impl UiCallback for Owner {
    fn request_pin(&self) -> Option<String> {
        *self.said.lock().ok()? = "pin_required";
        let wrong = self.wrong.lock().ok()?.take();
        tell(json!({"event": "status", "status": "pin_required", "message": wrong}));
        let pin = self.pins.lock().ok()?.recv().ok();
        lock(&self.extras).pin.clone_from(&pin);
        self.say("touch_key");
        pin
    }

    fn request_touch(&self) {
        self.say("touch_key");
    }

    fn processing(&self) {}
    fn fingerprint_enrollment_feedback(&self, _: u32, _: Option<EnrollSampleStatus>) {}
    fn cable_qr_code(&self, _: CableRequestType, _: String) {}
    fn dismiss_qr_code(&self) {}
    fn cable_status_update(&self, _: CableState) {}
}

/// The one key to use: the first plugged in, once no other is beside it.
async fn plugged(
    transport: &USBTransport,
    events: &mut BoxStream<'_, TokenEvent<USBToken>>,
) -> Result<USBToken, WebauthnCError> {
    let mut found: Vec<USBToken> = vec![];
    loop {
        // shortcut: two keys at once can't be told apart by touch, do so when someone needs both plugged in.
        let event = match found.len() {
            1 => match tokio::time::timeout(TOGETHER, events.next()).await {
                Ok(event) => event,
                Err(_) => return found.pop().ok_or(WebauthnCError::NoSelectedToken),
            },
            _ => events.next().await,
        };
        match event.ok_or(WebauthnCError::Closed)? {
            TokenEvent::Added(token) => {
                found.push(token);
                if found.len() > 1 {
                    status("one_key");
                }
            }
            TokenEvent::Removed(_) => {
                found.clear();
                found = transport.tokens().await?;
                if found.is_empty() {
                    status("insert_key");
                }
            }
            TokenEvent::EnumerationComplete => {}
        }
    }
}

/// A PIN to ask for again, by what was wrong with the last one.
fn again(error: &WebauthnCError) -> Option<&'static str> {
    match error {
        WebauthnCError::Ctap(CtapError::Ctap2PinInvalid) => Some("That PIN isn't right."),
        WebauthnCError::PinTooShort => Some("That PIN is too short."),
        WebauthnCError::PinTooLong | WebauthnCError::PinContainsNull => {
            Some("That isn't a PIN this key could have.")
        }
        _ => None,
    }
}

fn refused(asked: &Asked, error: WebauthnCError) -> Refusal {
    use CtapError::*;
    match error {
        WebauthnCError::Ctap(status) => match status {
            Ctap2PinAuthBlocked => {
                failed("Too many wrong PINs. Unplug the key, plug it back in, then try again.")
            }
            Ctap2PinBlocked | Ctap2UserVerificationBlocked => failed(
                "This key is locked after too many wrong PINs. It has to be reset before it works again.",
            ),
            Ctap2UserVerificationInvalid => failed("The key didn't know that fingerprint."),
            Ctap2PinNotSet => no_pin(),
            status => asked.refused(u8::from(status)),
        },
        WebauthnCError::UserVerificationRequired => no_pin(),
        WebauthnCError::PermissionDenied | WebauthnCError::NoHidDevices => {
            failed("This computer didn't let Brigadier use the security key.")
        }
        WebauthnCError::HidError(_) | WebauthnCError::Closed => {
            failed("The key was unplugged, or stopped answering.")
        }
        other => failed(format!("The security key didn't work: {other}")),
    }
}

fn no_pin() -> Refusal {
    failed(
        "This site needs a key with a PIN, and this one has none yet. Set one with its maker's app.",
    )
}

pub fn answer(rt: &Runtime, asked: &Asked, pins: mpsc::Receiver<String>) -> Result<Value, Refusal> {
    let refused = |error| refused(asked, error);
    status("insert_key");
    let transport = rt.block_on(USBTransport::new()).map_err(refused)?;
    let mut events = rt.block_on(transport.watch()).map_err(refused)?;
    let token = (rt.block_on(plugged(&transport, &mut events))).map_err(refused)?;
    let reply = Arc::new(Mutex::new(vec![]));
    let rk = Arc::new(AtomicBool::new(false));
    let extras = Arc::new(Mutex::new(Extras::new(&asked.ask)?));
    let key = Key {
        token,
        discoverable: rk.clone(),
        reply: reply.clone(),
        extras: extras.clone(),
    };
    let owner = Owner {
        pins: Mutex::new(pins),
        extras: extras.clone(),
        wrong: Mutex::new(None),
        said: Mutex::new("insert_key"),
    };
    let mut key = (rt.block_on(CtapAuthenticator::new(key, &owner)))
        .ok_or_else(|| failed("This key is too old for passkeys."))?;
    let has = |name: &str| key.get_info().get_option(name).unwrap_or_default();
    // Where the site only prefers it, a key that can't keep such a passkey makes the other kind.
    let chosen = &asked.ask.options.authenticator_selection;
    let preferred = chosen.resident_key.as_deref() == Some("preferred");
    let discoverable = asked.discoverable() && (!preferred || has("rk"));
    rk.store(discoverable, Relaxed);
    // A key with neither PIN nor fingerprint can't check its owner: only asked where the site insists.
    let verification = match asked.ask.verification() {
        "required" => "required",
        _ if has("clientPin") || has("uv") => "preferred",
        _ => "discouraged",
    };
    owner.say(if has("uv") {
        "uv_required"
    } else {
        "touch_key"
    });
    let unread = |_| failed("The site sent a passkey request that can't be read.");
    let options = asked.json(verification);
    // The library waits for the key by itself, on this runtime's clock.
    let _clock = rt.enter();
    loop {
        // shortcut: a site naming more passkeys than the key takes at once is refused, send them in parts then.
        let done = match asked.ask.create {
            true => {
                let options = serde_json::from_value(options.clone()).map_err(unread)?;
                key.perform_register(asked.hash(), options, 0).map(drop)
            }
            false => {
                let options = serde_json::from_value(options.clone()).map_err(unread)?;
                key.perform_auth(asked.hash(), options, 0).map(drop)
            }
        };
        let raw = std::mem::take(&mut *lock(&reply));
        let results = lock(&extras).results.clone();
        match done {
            Err(e) => match again(&e) {
                Some(wrong) => *lock(&owner.wrong) = Some(wrong),
                // The library wants an answer to name its passkey; a key may leave out the only one asked for.
                None if raw.is_empty() => return Err(refused(e)),
                None => return asked.answer(&raw, &["usb"], discoverable, &results),
            },
            Ok(()) => return asked.answer(&raw, &["usb"], discoverable, &results),
        }
    }
}
