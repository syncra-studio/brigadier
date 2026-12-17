//! Start with adb when gRPC cannot open a stream, then upgrade when gRPC answers.

use super::{WATCHES, helper, lock, side, stop};
use crate::sim::{droid, simctl::Device};
use serde_json::Value;
use std::path::Path;
use std::thread;
use std::time::Duration;

fn watch(data: &Path, stream: &str, target: &Value, side: u32) -> Result<Value, String> {
    let mut req = target.clone();
    req["op"] = "watch".into();
    req["watch"] = stream.into();
    req["side"] = side.into();
    helper::call(data, &|| true, req, Duration::from_secs(20))
}

pub(super) fn start(
    data: &Path,
    d: &Device,
    stream: &str,
    target: &mut Value,
    shown: u32,
) -> Result<Value, String> {
    let reply = match watch(data, stream, target, shown) {
        Err(_) if target["grpc"].is_string() => {
            let adb = droid::adb_view(d)?;
            let reply = watch(data, stream, &adb, shown)?;
            retarget(stream, &adb);
            *target = adb;
            reply
        }
        result => result?,
    };
    if target["adb"].is_string() {
        later(data.to_path_buf(), d.clone(), stream.to_string());
    }
    Ok(reply)
}

fn retarget(stream: &str, target: &Value) -> bool {
    let mut all = lock(&WATCHES);
    let mut found = false;
    for w in all
        .get_or_insert_default()
        .values_mut()
        .filter(|w| w.stream == stream)
    {
        w.target = target.clone();
        found = true;
    }
    found
}

fn later(data: std::path::PathBuf, d: Device, stream: String) {
    thread::spawn(move || {
        loop {
            thread::sleep(Duration::from_secs(5));
            let shown = {
                let mut all = lock(&WATCHES);
                let map = all.get_or_insert_default();
                if !map.values().any(|w| w.stream == stream) {
                    return;
                }
                side(map, &stream)
            };
            let Ok(grpc) = droid::target(&data, &d) else {
                continue;
            };
            // The helper leaves the adb stream running until the gRPC stream opens.
            if watch(&data, &stream, &grpc, shown).is_ok() {
                if !retarget(&stream, &grpc) {
                    stop(&stream, grpc);
                }
                return;
            }
        }
    });
}
