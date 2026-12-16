//! Brigadier Android: the daemon's Android emulator helper, one binary on macOS, Linux and Windows,
//! inside the Brigadier Simulator download. It reaches each emulator through its own gRPC, secured by
//! the token from `-grpc-use-token`. It speaks Brigadier Simulator's lines (crates/cli/src/sim/live.rs):
//! one JSON request per line on stdin, answered by `id` on stdout, and `ev` lines of its own for a
//! view's frames and its end. A request with a null `id` gets no answer.

// Each platform's H.264 encoder, one `Encoder` interface and `wanted()`; PNG when it's off or refuses
// (D27, D40, D60, D91).
mod adb;
mod device;
mod frames;
#[cfg(target_os = "macos")]
mod h264;
#[cfg(target_os = "linux")]
#[path = "h264_linux.rs"]
mod h264;
#[cfg(windows)]
#[path = "mf.rs"]
mod h264;
mod input;
mod keys;
mod quiet;
#[cfg(target_os = "macos")]
mod surface;
mod wire;
#[cfg(any(windows, target_os = "linux"))]
mod yuv;
#[allow(clippy::all)]
mod pb {
    tonic::include_proto!("android.emulation.control");
}

use base64::Engine;
use frames::{capped_side, next_frame, stream, update_view, valid_rgb};
use input::{combo, key, partly, text, touch};
use pb::emulator_controller_client::EmulatorControllerClient;
use pb::{
    image_format::ImgFormat, keyboard_event::KeyEventType, physical_model_value::PhysicalType,
};
use quiet::{quiet, settle};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::task::AbortHandle;
use tonic::metadata::{Ascii, MetadataValue};
use tonic::service::interceptor::InterceptedService;
use tonic::transport::Channel;
use wire::{line, reply};

#[derive(Clone)]
struct Auth(Option<MetadataValue<Ascii>>);

impl tonic::service::Interceptor for Auth {
    fn call(&mut self, mut req: tonic::Request<()>) -> Result<tonic::Request<()>, tonic::Status> {
        if let Some(token) = &self.0 {
            req.metadata_mut().insert("authorization", token.clone());
        }
        Ok(req)
    }
}

type Client = EmulatorControllerClient<InterceptedService<Channel, Auth>>;

/// A `touch` on a screen turned from the panel's frame: the daemon sends it by adb instead (droid.rs).
pub(crate) const TURNED: &str = "turned";

/// One emulator: its client, its panel in pixels in its natural frame (the agent's touches are in it),
/// the part of it the pictures show (a foldable's folded is less: device.rs reads it again; the
/// owner's presses are on it), and the turns Rotate made.
struct Emu {
    key: String,
    client: Client,
    size: Mutex<(f64, f64)>,
    view: Mutex<(f64, f64)>,
    turns: Mutex<u32>,
    input: Arc<Mutex<Option<tokio::sync::mpsc::UnboundedSender<pb::InputEvent>>>>,
}

static EMUS: Mutex<Option<HashMap<String, Arc<Emu>>>> = Mutex::new(None);
/// Each view's stream, its call for a key frame, and the longest side its views show (0: the stream's own).
type Watch = (
    AbortHandle,
    Arc<tokio::sync::Notify>,
    tokio::sync::watch::Sender<u32>,
);
static WATCHES: Mutex<Option<HashMap<String, Watch>>> = Mutex::new(None);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn words(s: tonic::Status) -> String {
    match s.code() {
        tonic::Code::Unavailable => {
            "The emulator's gRPC isn't answering: is it still running?".into()
        }
        tonic::Code::Unauthenticated | tonic::Code::PermissionDenied => {
            "The emulator refused its token.".into()
        }
        _ => format!("The emulator said: {}", s.message()),
    }
}

pub(crate) fn evict(e: &Emu) {
    if let Some(emus) = lock(&EMUS).as_mut() {
        emus.remove(&e.key);
    }
    *lock(&e.input) = None;
}

async fn emu(req: &Value) -> Result<Arc<Emu>, String> {
    let at = req["grpc"].as_str().ok_or("No emulator given.")?;
    let token = req["token"].as_str().ok_or("No gRPC token given.")?;
    // By token too: an emulator started again on the port has a new one.
    let key = format!("{at} {token}");
    if let Some(e) = lock(&EMUS).get_or_insert_default().get(&key) {
        return Ok(e.clone());
    }
    // Empty for an emulator started with `-grpc` and no token (droid.rs `grpc`).
    let auth = (!token.is_empty())
        .then(|| MetadataValue::try_from(format!("Bearer {token}")))
        .transpose()
        .map_err(|_| "A bad gRPC token.")?;
    let channel = (Channel::from_shared(format!("http://{at}")).map_err(|e| e.to_string())?)
        // Room for a raw frame in flight (Expo's serve-emu uses 8 MiB windows).
        .initial_stream_window_size(8 << 20)
        .initial_connection_window_size(16 << 20)
        .tcp_nodelay(true)
        .connect_timeout(std::time::Duration::from_secs(5))
        .http2_keep_alive_interval(std::time::Duration::from_secs(10))
        .keep_alive_timeout(std::time::Duration::from_secs(5))
        .keep_alive_while_idle(true)
        .connect()
        .await
        .map_err(|e| format!("The emulator's gRPC at {at} didn't connect: {e}"))?;
    let mut client = EmulatorControllerClient::with_interceptor(channel, Auth(auth))
        .max_decoding_message_size(64 << 20);
    let status = client.get_status(()).await.map_err(words)?.into_inner();
    // Emulator 37.3.10 leaves platform_config empty: the hardware config has the same keys.
    #[allow(deprecated)]
    let hardware = status.hardware_config.map(|h| h.entry).unwrap_or_default();
    let px = |k: &str| {
        (status.platform_config.get(k))
            .or_else(|| hardware.iter().find(|e| e.key == k).map(|e| &e.value))
            .and_then(|v| v.parse::<f64>().ok())
    };
    let size = (
        px("hw.lcd.width").unwrap_or(1080.0),
        px("hw.lcd.height").unwrap_or(2400.0),
    );
    let e = Arc::new(Emu {
        key: key.clone(),
        client,
        size: Mutex::new(size),
        view: Mutex::new(size),
        turns: Mutex::new(0),
        input: Arc::new(Mutex::new(None)),
    });
    let mut emus = lock(&EMUS);
    let emus = emus.get_or_insert_default();
    // The port's last emulator went with its token.
    emus.retain(|k, _| !k.starts_with(&format!("{at} ")));
    emus.insert(key, e.clone());
    Ok(e)
}

/// A view's frames, until unwatched or the stream ends. Raw frames encoded to H.264 as the iOS helper
/// does; PNG at half size where H.264 is off or the encoder refuses.
async fn watch(id: String, e: Arc<Emu>, shown: u32) -> Result<(), String> {
    let mut raw = h264::wanted();
    let (sized, mut resized) = tokio::sync::watch::channel(shown);
    let mut active_side = capped_side(&e, shown);
    let format = |raw| {
        if raw {
            ImgFormat::Rgb888
        } else {
            ImgFormat::Png
        }
    };
    let mut frames = stream(&e, format(raw), shown).await?;
    let key = Arc::new(tokio::sync::Notify::new());
    let (for_task, asked) = (id.clone(), key.clone());
    let mut watches = lock(&WATCHES);
    let task = tokio::spawn(async move {
        let id = for_task;
        let mut enc: Option<h264::Encoder> = None;
        let mut last: Option<pb::Image> = None;
        let mut seen = (0, 0, 0);
        let error = loop {
            // A key frame asked for on a still screen is the last frame again.
            let (img, key) = tokio::select! {
                got = next_frame(&mut frames) => match got {
                    Ok(Some(img)) => (img, false),
                    Ok(None) => break "The emulator ended the stream.".to_string(),
                    Err(s) => {
                        evict(&e);
                        break words(s);
                    }
                },
                () = asked.notified(), if raw => match last.take() {
                    Some(img) => (img, true),
                    None => continue,
                },
                // Another size: reopen the stream only if the capped size changed; otherwise emit a fresh key frame.
                Ok(()) = resized.changed() => {
                    let side = *resized.borrow_and_update();
                    let next_side = capped_side(&e, side);
                    if next_side == active_side {
                        let Some(img) = last.take() else { continue };
                        (img, true)
                    } else {
                        active_side = next_side;
                        (last, enc) = (None, None);
                        match stream(&e, format(raw), side).await {
                            Ok(s) => frames = s,
                            Err(err) => break err,
                        }
                        continue;
                    }
                }
            };
            let f = img.format.clone().unwrap_or_default();
            if f.width == 0 || f.height == 0 || (raw && !valid_rgb(f.width, f.height, &img.image)) {
                continue;
            }
            let rot = f.rotation.map_or(0, |r| r.rotation);
            // Frames of another shape than the view's, as a fold opens or closes from the emulator's own
            // controls: the view again, so the owner's presses land on the screen shown.
            if seen != (f.width, f.height, rot) {
                seen = (f.width, f.height, rot);
                update_view(&e, seen);
            }
            if raw {
                if enc.as_ref().is_none_or(|x| x.size != (f.width, f.height)) {
                    enc = h264::Encoder::new(&id, f.width, f.height);
                }
                if enc.as_mut().is_some_and(|x| x.encode(&img.image, rot, key)) {
                    last = Some(img);
                    continue;
                }
                eprintln!(
                    "frames {id}: no H.264 for {:?}, PNG instead",
                    (f.width, f.height)
                );
                (raw, enc) = (false, None);
                let side = *resized.borrow();
                match stream(&e, ImgFormat::Png, side).await {
                    Ok(s) => frames = s,
                    Err(err) => break err,
                }
                continue;
            }
            let _ = key; // Every PNG is whole.
            let data = base64::engine::general_purpose::STANDARD.encode(&img.image);
            line(
                &json!({"ev": "frame", "watch": id, "codec": "png", "key": true,
                "w": f.width, "h": f.height, "rot": rot, "data": data}),
            );
        };
        end_watch(&id, &asked, error);
    });
    if let Some((old, _, _)) = watches
        .get_or_insert_default()
        .insert(id, (task.abort_handle(), key, sized))
    {
        old.abort();
    }
    Ok(())
}

fn end_watch(id: &str, key: &Arc<tokio::sync::Notify>, error: String) {
    let mut all = lock(&WATCHES);
    let watches = all.get_or_insert_default();
    if watches.get(id).is_some_and(|w| Arc::ptr_eq(&w.1, key)) {
        watches.remove(id);
        line(&json!({"ev": "ended", "watch": id, "error": error}));
    }
}

async fn start_watch(req: &Value) -> Result<Value, String> {
    let id = req["watch"].as_str().ok_or("No watch id.")?;
    let e = emu(req).await?;
    let side = req["side"].as_u64().unwrap_or(0) as u32;
    #[cfg(target_os = "macos")]
    let native = surface::start(id, &e, side, req)?;
    #[cfg(not(target_os = "macos"))]
    let native = false;
    if !native {
        watch(id.into(), e.clone(), side).await?;
    }
    let size = *lock(&e.view);
    Ok(json!({"w": size.0, "h": size.1}))
}

async fn handle(req: &Value) -> Result<Value, String> {
    let op = req["op"].as_str().unwrap_or("");
    #[cfg(target_os = "macos")]
    if surface::update(op, req) {
        return Ok(json!({}));
    }
    if op == "version" {
        return Ok(json!({"helper": "android", "version": env!("CARGO_PKG_VERSION")}));
    }
    if op == "unwatch" {
        if let Some(task) = lock(&WATCHES)
            .get_or_insert_default()
            .remove(req["watch"].as_str().unwrap_or(""))
        {
            task.0.abort();
        }
        return Ok(json!({}));
    }
    if op == "size" {
        if let Some(w) = lock(&WATCHES)
            .get_or_insert_default()
            .get(req["watch"].as_str().unwrap_or(""))
        {
            w.2.send_replace(req["side"].as_u64().unwrap_or(0) as u32);
        }
        return Ok(json!({}));
    }
    if op == "keyframe" {
        if let Some(w) = lock(&WATCHES)
            .get_or_insert_default()
            .get(req["watch"].as_str().unwrap_or(""))
        {
            w.1.notify_one();
        }
        return Ok(json!({}));
    }
    match op {
        "quiet" => return quiet(req).await,
        "settle" => return settle(req).await,
        _ => {}
    }
    if op == "watch" {
        if req["adb"].is_string() {
            return adb::watch(req["watch"].as_str().ok_or("No watch id.")?.into(), req).await;
        }
        return tokio::time::timeout(std::time::Duration::from_secs(5), start_watch(req))
            .await
            .map_err(|_| "The emulator's gRPC didn't open a stream.")?;
    }
    let e = emu(req).await?;
    if device::OPS.contains(&op) || req["name"] == "shake" {
        return device::op(&e, op, req).await;
    }
    match op {
        "press" => {
            let size = *lock(&e.view);
            let at = |k: &str, n: f64| (req[k].as_f64().unwrap_or(0.0).clamp(0.0, 1.0) * n) as i32;
            touch(
                &e,
                at("x", size.0),
                at("y", size.1),
                req["phase"] != "up",
                true,
            )
            .await?;
        }
        // An agent's tap or swipe, in pixels of the screen as it read (`screen`).
        "touch" => {
            let points = device::pixels(&e, req, &req["points"])?;
            let (Some(first), Some(last)) = (points.first(), points.last()) else {
                return Err("No points.".into());
            };
            let step = req["ms"].as_f64().unwrap_or(0.0) / (points.len().max(2) - 1) as f64;
            touch(&e, first.0, first.1, true, false).await?;
            let rest = async {
                for p in &points[1..] {
                    tokio::time::sleep(std::time::Duration::from_millis(step as u64)).await;
                    touch(&e, p.0, p.1, true, false).await?;
                }
                touch(&e, last.0, last.1, false, false).await
            };
            rest.await.map_err(partly)?;
        }
        // The owner's text goes on their live stream, in order with their keys and touches.
        "keys" if req["text"].is_string() => {
            text(&e, req["text"].as_str().unwrap_or(""), req["owner"] == true).await?
        }
        "keys" => {
            let combo_ = req["combo"].as_str().unwrap_or("");
            let keys: Option<Vec<String>> = combo_.split('+').map(keys::w3c).collect();
            let keys = keys.ok_or(format!(
                "Not sent: there's no {combo_} key on Android: brigadier sim --help."
            ))?;
            combo(&e, &keys, false).await?;
        }
        "key" => {
            let k = req["key"].as_str().ok_or("No key given.")?;
            // Shift is already in a printable key's value; the rest are held around it.
            let mut keys: Vec<String> = (req["mods"].as_array().into_iter().flatten())
                .filter_map(|m| match m.as_str()? {
                    "ctrl" => Some("Control".into()),
                    "alt" => Some("Alt".into()),
                    "meta" => Some("Meta".into()),
                    "shift" if k.chars().count() > 1 => Some("Shift".into()),
                    _ => None,
                })
                .collect();
            keys.push(k.into());
            combo(&e, &keys, true).await?;
        }
        "button" => match req["name"].as_str().unwrap_or("") {
            "home" => key(&e, "GoHome", KeyEventType::Keypress, false).await?,
            "back" => key(&e, "GoBack", KeyEventType::Keypress, false).await?,
            name @ ("rotate" | "rotate-left") => {
                let turns = {
                    let mut t = lock(&e.turns);
                    *t = (*t + if name == "rotate" { 3 } else { 1 }) % 4;
                    *t
                };
                // Counted in quarter turns left: Rotate is a quarter right, as the emulator's ⌘→; rotate-left its ⌘←.
                let value = pb::ParameterValue {
                    data: vec![0.0, 0.0, 90.0 * turns as f32],
                };
                let model = pb::PhysicalModelValue {
                    target: PhysicalType::Rotation as i32,
                    value: Some(value),
                    ..Default::default()
                };
                e.client
                    .clone()
                    .set_physical_model(model)
                    .await
                    .map_err(words)?;
            }
            other => {
                let k = keys::w3c(other).ok_or(format!(
                    "Not sent: there's no {other} key on Android: brigadier sim --help."
                ))?;
                // A body's button goes down at the press and up at the lift, so a hold is held (live.rs).
                let kind = match req["phase"].as_str() {
                    Some("down") => KeyEventType::Keydown,
                    Some("up") => KeyEventType::Keyup,
                    _ => KeyEventType::Keypress,
                };
                key(&e, &k, kind, false).await?
            }
        },
        // The Device menu's clipboard, through the emulator's own (simulator.md "Controls").
        "clipboard" => {
            let got = e.client.clone().get_clipboard(()).await.map_err(words)?;
            return Ok(json!({"text": got.into_inner().text}));
        }
        "setClipboard" => {
            let text = req["text"].as_str().unwrap_or("").to_string();
            (e.client.clone().set_clipboard(pb::ClipData { text }).await).map_err(words)?;
        }
        other => return Err(format!("No helper op `{other}`.")),
    }
    Ok(json!({}))
}

#[tokio::main]
async fn main() {
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    // Input for one emulator goes in the order it came; each emulator's calls run one at a time.
    let mut queues: HashMap<String, tokio::sync::mpsc::UnboundedSender<Value>> = HashMap::new();
    while let Ok(Some(text)) = lines.next_line().await {
        let Ok(mut req) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        input::came(&mut req);
        // The owner pressed outside the view's stream (the menus' Volume rows): only marked.
        if req["op"] == "take" {
            continue;
        }
        // A settle waits beside the input it times, never behind it.
        if req["op"] == "quiet" || req["op"] == "settle" {
            tokio::spawn(async move { reply(&req, handle(&req).await) });
            continue;
        }
        // Stream control ops never wait behind an agent's swipe or slow RPC.
        let fast = matches!(
            req["op"].as_str(),
            Some("keyframe" | "size" | "share" | "unwatch")
        );
        let at = match fast {
            true => "control".into(),
            false => (req["grpc"].as_str().or(req["serial"].as_str()))
                .unwrap_or("")
                .to_string(),
        };
        let queue = queues.entry(at).or_insert_with(|| {
            let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
            tokio::spawn(input::run_queue(rx));
            tx
        });
        let _ = queue.send(req);
    }
    // The daemon closed the pipe: it's gone, and so is this.
    std::process::exit(0);
}
