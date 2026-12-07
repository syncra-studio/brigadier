//! Share each stream with its visible native views, and handle a refused surface.

use super::{WATCHES, Watch, helper, lock, push};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

pub(super) fn start(
    data: &Path,
    target: &Value,
    id: &str,
    device: &str,
    shown: u32,
    service: &str,
) -> Result<Value, String> {
    let mut req = target.clone();
    req["op"] = "watch".into();
    req["watch"] = id.into();
    req["side"] = shown.into();
    req["device"] = device.into();
    req["services"] = json!([service]);
    req["encode"] = false.into();
    helper::call(data, &|| true, req, Duration::from_secs(20))
}

/// The app's ports `stream`'s screen goes to, and whether any of its views still takes frames.
pub(super) fn shared(map: &HashMap<String, Watch>, stream: &str) -> (Vec<String>, bool) {
    let views = || map.values().filter(|w| w.stream == stream);
    let mut ports: Vec<String> = (views().filter(|w| w.wanted))
        .filter_map(|w| w.native.clone())
        .collect();
    ports.sort();
    ports.dedup();
    (ports, views().any(|w| w.native.is_none()))
}

/// The helper's ask to share `stream` as its views now want, if that changed from `was`.
pub(super) fn reshared(
    map: &HashMap<String, Watch>,
    stream: &str,
    was: &(Vec<String>, bool),
) -> Option<Value> {
    let now = shared(map, stream);
    let w = map.values().find(|w| w.stream == stream)?;
    let mut req = w.target.clone();
    req["op"] = "share".into();
    req["watch"] = stream.into();
    req["services"] = json!(now.0);
    req["encode"] = now.1.into();
    (now != *was).then_some(req)
}

/// The helper couldn't hand the screen to an app's port: its views take frames instead, told why.
pub(super) fn refused(stream: &str, v: &Value) {
    let service = v["service"].as_str().unwrap_or_default();
    let said = json!({"ev": "native", "ok": false, "error": v["error"]});
    let post = {
        let mut all = lock(&WATCHES);
        let map = all.get_or_insert_default();
        let had = shared(map, stream);
        for (id, w) in map.iter_mut() {
            if w.stream == stream && w.native.as_deref() == Some(service) {
                // An Android native capture lasts until its view unwatches.
                if w.target.get("grpc").is_none() {
                    w.native = None;
                }
                push(w, id, said.clone());
            }
        }
        reshared(map, stream, &had)
    };
    if let Some(req) = post {
        let _ = helper::post(req);
    }
}
