//! `brigadier sim list`: all real devices on this machine, with who drives or leases each.

use crate::sim::holder;
use crate::sim::simctl::Device;
use serde_json::Value;
use std::path::Path;

pub(in crate::sim) fn list(
    data: &Path,
    me: &str,
    chat: &str,
    all: &[Device],
    rows: &[Value],
) -> String {
    let title = |id: &str| -> String {
        rows.iter()
            .find(|r| r["id"] == id)
            .and_then(|r| r["title"].as_str())
            .unwrap_or(id)
            .into()
    };
    let held = |d: &Device| {
        let owner = holder::holder(&d.udid).or_else(|| holder::active_lease(data, &d.udid));
        match owner {
            Some(h) if h == me || h == chat => " · yours".to_string(),
            Some(h) => format!(" · in use by \"{}\"", title(&h)),
            None => String::new(),
        }
    };
    let lines: Vec<String> = (all.iter())
        .map(|d| {
            format!(
                "{} · {} · {}{} · {}",
                d.name,
                d.os,
                match () {
                    _ if d.booting || crate::sim::create::booting(&d.udid).is_some() => "booting",
                    _ if d.booted => "booted",
                    _ => "shut down",
                },
                held(d),
                d.udid
            )
        })
        .collect();
    match lines.is_empty() {
        true => "No simulators or emulators: Extensions › Simulators installs them.".into(),
        false => lines.join("\n"),
    }
}
