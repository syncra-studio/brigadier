//! `brigadier sim list`: this project's devices and those no project has, with who has each.

use crate::sim::holder;
use crate::sim::simctl::Device;
use serde_json::Value;

pub(in crate::sim) fn list(me: &str, all: &[Device], rows: &dyn Fn() -> Vec<Value>) -> String {
    let rows = rows();
    let held = |d: &Device| match holder::holder(&d.udid) {
        Some(h) if h == me => " · yours".to_string(),
        Some(h) => {
            let t = rows
                .iter()
                .find(|r| r["id"] == h.as_str())
                .and_then(|r| r["title"].as_str());
            format!(" · in use by \"{}\"", t.unwrap_or(&h))
        }
        None => String::new(),
    };
    let lines: Vec<String> = (all.iter())
        .map(|d| {
            format!(
                "{} · {} · {}{} · {}",
                d.name,
                d.os,
                if d.booted { "booted" } else { "shut down" },
                held(d),
                d.udid
            )
        })
        .collect();
    match lines.is_empty() {
        true => "No simulators or emulators: Settings › Simulators installs them.".into(),
        false => lines.join("\n"),
    }
}
