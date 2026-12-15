//! Browser audit, screenshot, and preview-URL evidence verification for Overnight receipts.

use super::{png, tree};
use crate::{sessions::servers, workers};
use brigadier_core::{self as core, images, overnight::Overnight};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub(crate) struct BrowserEvidence {
    pub(crate) hero: Option<Value>,
    pub(crate) viewport_shots: Vec<Value>,
    pub(crate) audit: Value,
    pub(crate) screenshots: Value,
    pub(crate) tested_urls: Vec<String>,
    pub(crate) url_matched: bool,
    pub(crate) blockers: Vec<String>,
    pub(crate) warnings: Vec<String>,
}

pub(crate) fn inspect_browser(
    data: &Path,
    id: &str,
    dir: &Path,
    o: &Overnight,
    wm: &tree::Watermark,
    started_urls: &[String],
    started_ports: &BTreeSet<u16>,
) -> BrowserEvidence {
    let mut blockers = vec![];
    let mut warnings = vec![];
    let mut tested_set = BTreeSet::new();
    let mut url_matched = true;

    let mut dirs = vec![dir.join("browser")];
    for w in workers::below(data, id) {
        if w.at >= o.since {
            dirs.push(core::session_dir(data, &w.wid).join("browser"));
        }
    }

    let mut audits: Vec<(u64, Value)> = vec![];
    let mut shots: Vec<(u64, Value)> = vec![];
    let mut raw_pngs: Vec<(u64, PathBuf)> = vec![];
    let mut stamped_png_paths = BTreeSet::new();

    for bdir in &dirs {
        let Ok(entries) = fs::read_dir(bdir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with("audit-") && name.ends_with(".json") {
                if let Ok(raw) = fs::read(&path)
                    && let Ok(v) = serde_json::from_slice::<Value>(&raw)
                    && v["at"].as_u64().unwrap_or(0) >= o.since
                {
                    let at = v["at"].as_u64().unwrap_or(0);
                    for vp in v["viewports"].as_array().into_iter().flatten() {
                        if let Some(s) = vp["screenshot"].as_str() {
                            stamped_png_paths.insert(s.to_string());
                        }
                    }
                    audits.push((at, v));
                }
            } else if name.starts_with("shot-") && name.ends_with(".json") {
                if let Ok(raw) = fs::read(&path)
                    && let Ok(v) = serde_json::from_slice::<Value>(&raw)
                    && v["at"].as_u64().unwrap_or(0) >= o.since
                {
                    if let Some(s) = v["path"].as_str() {
                        stamped_png_paths.insert(s.to_string());
                    }
                    shots.push((v["at"].as_u64().unwrap_or(0), v));
                }
            } else if name.ends_with(".png") {
                let mt = fs::metadata(&path)
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map_or(0, |d| d.as_millis() as u64);
                if mt >= o.since {
                    raw_pngs.push((mt, path));
                }
            }
        }
    }
    audits.sort_by_key(|(at, _)| *at);
    shots.sort_by_key(|(at, _)| *at);
    raw_pngs.sort_by_key(|(at, _)| *at);

    let mut hero: Option<Value> = None;
    let mut viewport_shots: Vec<Value> = vec![];
    let mut audit_json = Value::Null;
    let mut valid_shots = 0u64;
    let mut blank_shots = 0u64;
    let mut stale_shots = 0u64;
    let mut latest_audit_at = 0u64;

    if let Some((at, latest)) = audits.last() {
        latest_audit_at = *at;
        let url = latest["url"].as_str().unwrap_or("").to_string();
        if !url.is_empty() {
            tested_set.insert(url.clone());
            if !started_ports.is_empty()
                && let Some(p) = local_port(&url)
                && !started_ports.contains(&p)
            {
                url_matched = false;
                blockers.push(format!(
                    "Tested URL {url} does not match started preview server ({}).",
                    started_urls.join(", ")
                ));
            }
        }
        let fresh = tree::is_fresh(
            latest["head"].as_str(),
            latest["tree_hash"].as_str(),
            *at,
            wm,
        );
        if let Err(why) = &fresh {
            blockers.push(format!("Browser audit is stale ({why})."));
        }

        let mut broken = latest["broken"].as_u64().unwrap_or(0);
        let weak = latest["weak"].as_u64().unwrap_or(0);
        let mut defect_kinds = BTreeSet::new();
        let mut vp_summaries = vec![];

        for vp in latest["viewports"].as_array().into_iter().flatten() {
            let vp_name = vp["name"].as_str().unwrap_or("vp");
            for d in vp["defects"].as_array().into_iter().flatten() {
                if d["severity"] == "broken"
                    && let Some(k) = d["kind"].as_str()
                {
                    defect_kinds.insert(k.to_string());
                }
            }
            if let Some(shot_path) = vp["screenshot"].as_str() {
                let p = Path::new(shot_path);
                let check = png::inspect_file(p);
                if !check.valid || check.blank {
                    blank_shots += 1;
                    broken = broken.max(1);
                    let why = check
                        .reason
                        .unwrap_or_else(|| "blank or single-color PNG".into());
                    blockers.push(format!(
                        "Audit screenshot for {vp_name} failed PNG check ({why})."
                    ));
                } else {
                    valid_shots += 1;
                    let hash8 = &check.sha256[..check.sha256.len().min(8)];
                    let att_id = images::plain(&format!("night-{}-{vp_name}-{hash8}", o.since));
                    if images::keep(dir, &att_id, p).is_ok() {
                        let entry = json!({
                            "viewport": vp_name,
                            "width": check.width,
                            "height": check.height,
                            "attachment": att_id,
                            "broken": vp["broken"],
                            "weak": vp["weak"],
                        });
                        if hero.is_none() || vp_name == "laptop" || vp_name == "desktop" {
                            hero = Some(entry.clone());
                        }
                        viewport_shots.push(entry);
                    }
                }
            } else {
                blank_shots += 1;
                blockers.push(format!("Audit screenshot missing for viewport {vp_name}."));
            }
            vp_summaries.push(json!({
                "name": vp_name,
                "width": vp["width"],
                "height": vp["height"],
                "broken": vp["broken"],
                "weak": vp["weak"],
                "blank": vp["blank"],
                "ms": vp["ms"],
            }));
        }

        if broken > 0 {
            let kinds: Vec<String> = defect_kinds.into_iter().collect();
            let detail = if kinds.is_empty() {
                String::new()
            } else {
                format!(" ({})", kinds.join(", "))
            };
            blockers.push(format!(
                "Browser audit found {broken} broken defect(s){detail}."
            ));
        } else if weak > 0 {
            warnings.push(format!(
                "Browser audit reported {weak} weak layout issue(s)."
            ));
        }

        audit_json = json!({
            "at": at,
            "url": url,
            "fresh": fresh.is_ok(),
            "stale_reason": fresh.err(),
            "broken": broken,
            "weak": weak,
            "timings": latest["timings"],
            "viewports": vp_summaries,
        });
    }

    // Evaluate the latest stamped screenshot only if no newer browser audit superseded it.
    let mut latest_shot_at = latest_audit_at;
    if let Some((at, shot)) = shots.last()
        && *at >= latest_audit_at
    {
        latest_shot_at = *at;
        let url = shot["url"].as_str().unwrap_or("");
        if !url.is_empty() {
            tested_set.insert(url.to_string());
            if !started_ports.is_empty()
                && let Some(p) = local_port(url)
                && !started_ports.contains(&p)
            {
                url_matched = false;
                blockers.push(format!(
                    "Screenshot URL {url} does not match started preview server ({}).",
                    started_urls.join(", ")
                ));
            }
        }
        let fresh = tree::is_fresh(shot["head"].as_str(), shot["tree_hash"].as_str(), *at, wm);
        if let Err(why) = &fresh {
            stale_shots += 1;
            if audits.is_empty() {
                blockers.push(format!("Screenshot is stale ({why})."));
            }
        }
        if let Some(path) = shot["path"].as_str() {
            let p = Path::new(path);
            let check = png::inspect_file(p);
            if !check.valid || check.blank {
                blank_shots += 1;
                let why = check
                    .reason
                    .unwrap_or_else(|| "blank or single-color PNG".into());
                blockers.push(format!(
                    "Screenshot {} failed PNG check ({why}).",
                    p.file_name().unwrap_or_default().to_string_lossy()
                ));
            } else {
                valid_shots += 1;
                if hero.is_none() && fresh.is_ok() {
                    let hash8 = &check.sha256[..check.sha256.len().min(8)];
                    let att_id = images::plain(&format!("night-{}-hero-{hash8}", o.since));
                    if images::keep(dir, &att_id, p).is_ok() {
                        hero = Some(
                            json!({"viewport": "screenshot", "width": check.width, "height": check.height, "attachment": att_id}),
                        );
                    }
                }
            }
        }
    }

    // Evaluate the latest unstamped raw PNG only if no newer stamped audit or screenshot exists.
    if let Some((mt, path)) = raw_pngs
        .iter()
        .rev()
        .find(|(_, p)| !stamped_png_paths.contains(&p.display().to_string()))
        && *mt >= latest_shot_at
    {
        let check = png::inspect_file(path);
        if !check.valid || check.blank {
            blank_shots += 1;
            let why = check
                .reason
                .unwrap_or_else(|| "blank or single-color PNG".into());
            blockers.push(format!(
                "Screenshot {} failed PNG check ({why}).",
                path.file_name().unwrap_or_default().to_string_lossy()
            ));
        } else {
            if let Err(why) = tree::is_fresh(None, None, *mt, wm) {
                stale_shots += 1;
                if audits.is_empty() && shots.is_empty() {
                    blockers.push(format!("Screenshot is stale ({why})."));
                }
            } else if hero.is_none() {
                let hash8 = &check.sha256[..check.sha256.len().min(8)];
                let att_id = images::plain(&format!("night-{}-shot-{hash8}", o.since));
                if images::keep(dir, &att_id, path).is_ok() {
                    hero = Some(
                        json!({"viewport": "screenshot", "width": check.width, "height": check.height, "attachment": att_id}),
                    );
                }
            }
            valid_shots += 1;
        }
    }

    let expects_web =
        !started_urls.is_empty() || o.report.as_ref().and_then(|r| r.url.as_ref()).is_some();
    if expects_web && valid_shots == 0 && blank_shots == 0 {
        blockers.push(
            "Web preview/URL present, but no verified screenshot or browser audit was captured."
                .into(),
        );
    }

    BrowserEvidence {
        hero,
        viewport_shots,
        audit: audit_json,
        screenshots: json!({"valid": valid_shots, "blank": blank_shots, "stale": stale_shots}),
        tested_urls: tested_set.into_iter().collect(),
        url_matched,
        blockers,
        warnings,
    }
}

pub(crate) fn collect_started_urls(data: &Path, id: &str, since: u64) -> Vec<String> {
    let mut urls = BTreeSet::new();
    let mut sids = vec![id.to_string()];
    for w in workers::below(data, id) {
        if w.at >= since {
            sids.push(w.wid);
        }
    }
    for sid in sids {
        let pdir = core::background::tmp(&core::session_dir(data, &sid)).join("previews");
        if let Ok(raw) = fs::read_to_string(pdir.join("history.jsonl")) {
            for line in raw.lines() {
                if let Ok(v) = serde_json::from_str::<Value>(line)
                    && v["at"].as_u64().unwrap_or(0) >= since
                {
                    if let Some(u) = v["url"].as_str().filter(|s| !s.is_empty()) {
                        urls.insert(u.to_string());
                    } else if let Some(port) = v["port"].as_u64() {
                        urls.insert(format!("http://localhost:{port}"));
                    }
                }
            }
        }
        if let Ok(entries) = fs::read_dir(&pdir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let ext = path.extension().and_then(|e| e.to_str());
                if ext == Some("json") {
                    if let Ok(raw) = fs::read(&path)
                        && let Ok(v) = serde_json::from_slice::<Value>(&raw)
                        && let Some(port) = v["port"].as_u64()
                    {
                        urls.insert(format!("http://localhost:{port}"));
                    }
                } else if ext == Some("log") {
                    let mt = fs::metadata(&path)
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map_or(0, |d| d.as_millis() as u64);
                    if mt >= since
                        && let Ok(raw) = fs::read(&path)
                    {
                        for addr in servers::addresses(&String::from_utf8_lossy(&raw)) {
                            urls.insert(addr);
                        }
                    }
                }
            }
        }
    }
    urls.into_iter().collect()
}

pub(crate) fn local_port(url: &str) -> Option<u16> {
    let (scheme, rest) = url.split_once("://")?;
    let https = match scheme.to_ascii_lowercase().as_str() {
        "http" => false,
        "https" => true,
        _ => return None,
    };
    let authority = rest.split(['/', '?', '#']).next()?;
    let at = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    let (host, port) = match at.rsplit_once(':') {
        Some((h, p)) if !p.contains(']') => (h, Some(p)),
        _ => (at, None),
    };
    if !matches!(
        host.to_ascii_lowercase().as_str(),
        "localhost" | "127.0.0.1" | "[::1]"
    ) {
        return None;
    }
    port.map_or(Some(if https { 443 } else { 80 }), |p| p.parse().ok())
}
