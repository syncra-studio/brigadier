//! One-command multi-viewport layout and runtime audit (`brigadier browser audit`).
//! Drives Electron's offscreen auditor across responsive viewports, verifies every PNG in Rust,
//! stamps screenshots and a structured audit record usable by Overnight receipts.

use super::keys::web_address;
use super::{Words, call, owner, who};
use crate::agent::{cap, refuse};
use crate::overnight::{png, tree};
use brigadier_core as core;
use brigadier_frames::log;
use serde_json::{Value, json};
use std::fs;
use std::path::Path;

const DEFAULT_VIEWPORTS: &str = "phone-se,tablet,laptop,ultrawide";
const DEFAULT_SETTLE_MS: u64 = 250;
const DEFAULT_TIMEOUT_MS: u64 = 8_000;

struct Preset {
    name: &'static str,
    width: u32,
    height: u32,
    mobile: bool,
}

const PRESETS: &[Preset] = &[
    Preset {
        name: "phone-se",
        width: 375,
        height: 667,
        mobile: true,
    },
    Preset {
        name: "phone",
        width: 393,
        height: 852,
        mobile: true,
    },
    Preset {
        name: "tablet",
        width: 768,
        height: 1024,
        mobile: true,
    },
    Preset {
        name: "laptop",
        width: 1280,
        height: 800,
        mobile: false,
    },
    Preset {
        name: "desktop",
        width: 1440,
        height: 900,
        mobile: false,
    },
    Preset {
        name: "ultrawide",
        width: 2560,
        height: 1080,
        mobile: false,
    },
];

pub(super) fn handle(data: &Path, me: &str, w: &Words, here: &dyn Fn() -> bool) -> Option<Value> {
    if w.action != "audit" {
        return None;
    }
    Some(run(data, me, w, here))
}

fn parse_viewports(raw: &str) -> Result<Vec<Value>, Value> {
    let mut out = vec![];
    for part in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        if part.eq_ignore_ascii_case("all") {
            for p in PRESETS {
                out.push(json!({"name": p.name, "width": p.width, "height": p.height, "mobile": p.mobile}));
            }
            continue;
        }
        if let Some(p) = PRESETS.iter().find(|p| p.name.eq_ignore_ascii_case(part)) {
            out.push(
                json!({"name": p.name, "width": p.width, "height": p.height, "mobile": p.mobile}),
            );
            continue;
        }
        if let Some((ws, hs)) = part.split_once('x').or_else(|| part.split_once('X'))
            && let (Ok(w), Ok(h)) = (ws.parse::<u32>(), hs.parse::<u32>())
            && (200..=3840).contains(&w)
            && (200..=2160).contains(&h)
        {
            out.push(
                json!({"name": format!("{w}x{h}"), "width": w, "height": h, "mobile": w <= 768}),
            );
            continue;
        }
        return Err(refuse(&format!(
            "Unknown viewport `{part}`. Use phone-se, phone, tablet, laptop, desktop, ultrawide, all, or WxH."
        )));
    }
    if out.is_empty() {
        return Err(refuse("--viewports needs at least one preset or WxH size."));
    }
    Ok(out)
}

fn run(data: &Path, me: &str, w: &Words, here: &dyn Fn() -> bool) -> Value {
    let url = match w.rest.as_slice() {
        [u] => match web_address(u) {
            Ok(u) => u,
            Err(e) => return e,
        },
        _ => {
            return refuse(
                "`brigadier browser audit` takes a web address: `brigadier browser audit <url>`.",
            );
        }
    };
    let vp_arg = w
        .values
        .get("--viewports")
        .copied()
        .unwrap_or(DEFAULT_VIEWPORTS);
    let viewports = match parse_viewports(vp_arg) {
        Ok(v) => v,
        Err(e) => return e,
    };
    let settle_ms = match w.values.get("--settle").map(|s| s.parse::<u64>()) {
        None => DEFAULT_SETTLE_MS,
        Some(Ok(n)) if n <= 5_000 => n,
        Some(_) => return refuse("--settle takes milliseconds, 5000 at most."),
    };
    let timeout_ms = match w.values.get("--timeout").map(|s| s.parse::<u64>()) {
        None => DEFAULT_TIMEOUT_MS,
        Some(Ok(n)) if (500..=30_000).contains(&n) => n,
        Some(_) => return refuse("--timeout takes 500 to 30000 ms."),
    };

    let own = owner(data, me);
    let label = who(data, me);
    let call_wait_ms = (viewports.len() as u64 * timeout_ms + 15_000).max(50_000);
    let op = json!({
        "op": "audit",
        "url": url,
        "viewports": viewports,
        "settleMs": settle_ms,
        "timeoutMs": timeout_ms,
        "callWaitMs": call_wait_ms,
    });
    let raw = call(&own, me, &label, &op, here);
    if raw["result"] != "audit" {
        let msg = raw["message"]
            .as_str()
            .filter(|m| !m.is_empty())
            .unwrap_or("The browser audit failed.");
        return refuse(msg);
    }

    let now = log::now_ms();
    let own_dir = core::session_dir(data, &own);
    let my_dir = core::session_dir(data, me);
    let cwd = core::load(data, &own).map(|s| s.cwd).unwrap_or_default();
    let wm = if cwd.is_empty() {
        tree::Watermark::default()
    } else {
        tree::watermark(&cwd)
    };
    let shot_dir = my_dir.join("browser");
    let _ = fs::create_dir_all(&shot_dir);

    let mut total_broken = 0u64;
    let mut total_weak = 0u64;
    let mut saved_vps = vec![];
    let mut hero_path: Option<String> = None;

    for vp in raw["viewports"].as_array().into_iter().flatten() {
        let name = vp["name"].as_str().unwrap_or("vp");
        let safe_name: String = name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let mut defects: Vec<Value> = vp["defects"].as_array().cloned().unwrap_or_default();
        let mut blank = vp["blank"] == true;
        let mut path_str: Option<String> = None;
        let mut png_info = png::PngCheck::default();

        if let Some(b64) = vp["png"].as_str().filter(|s| !s.is_empty()) {
            if let Some(bytes) = brigadier_frames::unbase64(b64) {
                png_info = png::inspect(&bytes);
                let path = shot_dir.join(format!("audit-{now}-{safe_name}.png"));
                if fs::write(&path, &bytes).is_ok() {
                    path_str = Some(path.display().to_string());
                    if png_info.valid
                        && !png_info.blank
                        && (hero_path.is_none() || name == "laptop" || name == "desktop")
                    {
                        hero_path = path_str.clone();
                    }
                }
            } else {
                png_info.blank = true;
                png_info.reason = Some("unreadable screenshot encoding".into());
            }
        } else {
            png_info.blank = true;
            png_info.reason = Some("missing screenshot".into());
        }

        if (!png_info.valid || png_info.blank)
            && !defects
                .iter()
                .any(|d| d["kind"] == "blank_screen" || d["kind"] == "viewport_timeout")
        {
            blank = true;
            defects.push(json!({
                "kind": if png_info.valid { "blank_screen" } else { "invalid_png" },
                "severity": "broken",
                "selector": "document",
                "tag": "document",
                "text": "",
                "rect": {"x": 0, "y": 0, "w": vp["width"], "h": vp["height"]},
                "detail": png_info.reason.clone().unwrap_or_else(|| "screenshot is blank or single-color".into()),
            }));
        }

        let broken = defects.iter().filter(|d| d["severity"] == "broken").count() as u64;
        let weak = defects.iter().filter(|d| d["severity"] == "weak").count() as u64;
        total_broken += broken;
        total_weak += weak;

        saved_vps.push(json!({
            "name": name,
            "width": vp["width"],
            "height": vp["height"],
            "mobile": vp["mobile"],
            "ok": broken == 0 && !blank && png_info.valid,
            "blank": blank,
            "png_valid": png_info.valid,
            "sha256": png_info.sha256,
            "screenshot": path_str,
            "broken": broken,
            "weak": weak,
            "ms": vp["ms"],
            "defects": defects,
        }));
    }

    let record = json!({
        "kind": "browser_audit",
        "at": now,
        "by": me,
        "url": url,
        "head": wm.head,
        "tree_hash": wm.tree_hash,
        "dirty": wm.dirty,
        "broken": total_broken,
        "weak": total_weak,
        "hero": hero_path,
        "timings": raw["timings"],
        "viewports": saved_vps,
    });

    let own_browser = own_dir.join("browser");
    let _ = fs::create_dir_all(&own_browser);
    let record_path = own_browser.join(format!("audit-{now}.json"));
    let _ = core::write_atomic(
        &record_path,
        &serde_json::to_vec_pretty(&record).unwrap_or_default(),
    );

    if w.flags.contains("--json") {
        return json!({
            "ok": true,
            "action": "audit",
            "record": record_path.display().to_string(),
            "broken": total_broken,
            "weak": total_weak,
            "result": record,
        });
    }

    let mut lines = vec![format!(
        "Audit {url} · {total_broken} broken, {total_weak} weak · {} ms",
        raw["timings"]["total_ms"].as_u64().unwrap_or(0)
    )];
    for vp in &saved_vps {
        let name = vp["name"].as_str().unwrap_or("");
        let (w, h) = (
            vp["width"].as_u64().unwrap_or(0),
            vp["height"].as_u64().unwrap_or(0),
        );
        let (b, wk, ms) = (
            vp["broken"].as_u64().unwrap_or(0),
            vp["weak"].as_u64().unwrap_or(0),
            vp["ms"].as_u64().unwrap_or(0),
        );
        let status = if b == 0 && wk == 0 {
            "clean".into()
        } else {
            format!("{b} broken, {wk} weak")
        };
        let shot = vp["screenshot"].as_str().unwrap_or("none");
        lines.push(format!("  {name} ({w}x{h}): {status} ({ms} ms) · {shot}"));
        for d in vp["defects"].as_array().into_iter().flatten().take(6) {
            lines.push(format!(
                "    [{}] {} {} — {}",
                d["severity"].as_str().unwrap_or(""),
                d["kind"].as_str().unwrap_or(""),
                d["selector"].as_str().unwrap_or(""),
                d["detail"].as_str().unwrap_or("")
            ));
        }
    }
    lines.push(format!("Stamped audit record: {}", record_path.display()));
    json!({"ok": true, "text": cap(&lines.join("\n"))})
}
