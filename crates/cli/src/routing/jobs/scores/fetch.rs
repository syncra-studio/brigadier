//! Keyless HTTP fetchers for public benchmark sources (Terminal-Bench 4.1, Epoch Capabilities
//! Index, OSWorld 2.1, and LMArena agent/image boards). Every source fetches independently and fails
//! cleanly without affecting the others.

use super::super::*;
use super::{
    MAX_AGE_MS, ScoreRow, SourceBoard, SourceModel, canonical_key, extract_effort, norm_org,
    strip_parens,
};
use brigadier_frames::system;
use std::collections::BTreeMap;
use std::process::Command;

const TB_API: &str = "https://ofhuhcpkvzjlejydnvyd.supabase.co/functions/v1/leaderboard-read";
const TB_BODY: &str = r#"{"package":"terminal-bench/terminal-bench","name":"4-1-0"}"#;
const ECI_CSV: &str = "https://epoch.ai/data/eci_scores.csv";
const OSWORLD_API: &str =
    "https://api.zeroeval.com/leaderboard/benchmarks/osworld-2.1-partial/details";
const LMARENA_API: &str = "https://datasets-server.huggingface.co/filter";

const PAGE_SIZE: usize = 100;
const MAX_PAGES: usize = 6;
const MAX_BYTES: u64 = 2 << 20;
const FETCH_SECS: u64 = 10;

fn curl_bytes(url: &str, post_json: Option<&str>) -> Option<Vec<u8>> {
    let mut cmd = Command::new(brigadier_frames::curl());
    let (secs, bytes) = (FETCH_SECS.to_string(), MAX_BYTES.to_string());
    cmd.args(["-sSfL", "--max-time", &secs, "--max-filesize", &bytes]);
    if let Some(body) = post_json {
        cmd.args(["-H", "Content-Type: application/json", "-d", body]);
    }
    cmd.args(["--", url]);
    let run = |c: &mut Command| {
        let out = system::run(c, FETCH_SECS + 5).ok()?;
        out.status.success().then_some(out.stdout)
    };
    run(&mut cmd).or_else(|| run(&mut cmd))
}

struct RowInput {
    key: String,
    name: String,
    org: String,
    agent: String,
    effort: String,
    score: f64,
}

fn upsert_row(models: &mut BTreeMap<String, SourceModel>, row: RowInput) {
    let RowInput {
        key,
        name,
        org,
        agent,
        effort,
        score,
    } = row;
    if key.is_empty() || !score.is_finite() {
        return;
    }
    let entry = models.entry(key).or_default();
    if entry.name.is_empty() && !name.is_empty() {
        entry.name = name;
    }
    if entry.org.is_empty() && !org.is_empty() {
        entry.org = org;
    }
    if let Some(cur) = entry
        .rows
        .iter_mut()
        .find(|r| r.agent.eq_ignore_ascii_case(&agent) && r.effort.eq_ignore_ascii_case(&effort))
    {
        if score > cur.score {
            cur.score = score;
        }
    } else {
        entry.rows.push(ScoreRow {
            agent,
            effort,
            score,
        });
    }
}

fn norm_effort(raw: &str, model_label: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" => {
            raw.trim().to_ascii_lowercase()
        }
        _ => extract_effort(model_label).to_string(),
    }
}

/// Fetches Terminal-Bench 4.1 accuracy rows (0 to 100), skipping routers and non-display rows.
pub(super) fn fetch_tb() -> Option<SourceBoard> {
    let bytes = curl_bytes(TB_API, Some(TB_BODY))?;
    let v: Value = serde_json::from_slice(&bytes).ok()?;
    let rows = v["rows"].as_array()?;
    let mut models = BTreeMap::new();
    let mut published = String::new();
    for item in rows {
        if item["status"].as_str() != Some("display") {
            continue;
        }
        let meta = &item["metadata"];
        if meta["is_router"] == true {
            continue;
        }
        let Some(label) = meta["model_display"]["label"].as_str() else {
            continue;
        };
        let Some(acc) = item["metrics"]["accuracy"]
            .as_f64()
            .filter(|a| a.is_finite() && (0.0..=100.0).contains(a))
        else {
            continue;
        };
        let agent = meta["agent_display"]["label"]
            .as_str()
            .unwrap_or("")
            .trim()
            .to_string();
        let org = norm_org(meta["model_org"]["label"].as_str().unwrap_or(""));
        let effort = norm_effort(meta["reasoning_effort"].as_str().unwrap_or(""), label);
        if let Some(date) = meta["date"].as_str()
            && date > published.as_str()
        {
            published = date.to_string();
        }
        let name = strip_parens(label).trim().to_string();
        upsert_row(
            &mut models,
            RowInput {
                key: canonical_key(label),
                name,
                org,
                agent,
                effort,
                score: acc,
            },
        );
    }
    (!models.is_empty()).then(|| SourceBoard {
        fetched_ms: log::now_ms(),
        published,
        models,
    })
}

/// Parses RFC 4180 CSV text, handling quoted commas, escaped quotes (`""`), and CRLF endings.
fn parse_csv(text: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(c);
            }
        } else {
            match c {
                '"' if field.is_empty() => in_quotes = true,
                ',' => row.push(std::mem::take(&mut field)),
                '\n' => {
                    row.push(std::mem::take(&mut field));
                    if row.len() > 1 || !row[0].is_empty() {
                        rows.push(std::mem::take(&mut row));
                    } else {
                        row.clear();
                    }
                }
                '\r' => {}
                _ => field.push(c),
            }
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }
    rows
}

/// Fetches Epoch Capabilities Index (`eci_scores.csv`).
pub(super) fn fetch_eci() -> Option<SourceBoard> {
    let bytes = curl_bytes(ECI_CSV, None)?;
    let text = std::str::from_utf8(&bytes).ok()?;
    let rows = parse_csv(text);
    let header = rows.first()?;
    let col = |want: &str| {
        header.iter().position(|h| {
            h.trim_start_matches('\u{feff}')
                .trim()
                .eq_ignore_ascii_case(want)
        })
    };
    let (model_i, eci_i) = (col("Model")?, col("eci")?);
    let (org_i, date_i) = (col("Organization"), col("date"));
    let mut models = BTreeMap::new();
    let mut published = String::new();
    for row in rows.iter().skip(1) {
        let Some(raw) = row
            .get(model_i)
            .map(String::as_str)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let Some(score) = row
            .get(eci_i)
            .and_then(|s| s.trim().parse::<f64>().ok())
            .filter(|x| x.is_finite())
        else {
            continue;
        };
        let org = org_i
            .and_then(|i| row.get(i))
            .map(|s| norm_org(s))
            .unwrap_or_default();
        if let Some(date) = date_i.and_then(|i| row.get(i))
            && date.as_str() > published.as_str()
        {
            published = date.clone();
        }
        let name = strip_parens(raw).trim().to_string();
        let effort = extract_effort(raw).to_string();
        upsert_row(
            &mut models,
            RowInput {
                key: canonical_key(raw),
                name,
                org,
                agent: String::new(),
                effort,
                score,
            },
        );
    }
    (!models.is_empty()).then(|| SourceBoard {
        fetched_ms: log::now_ms(),
        published,
        models,
    })
}

/// Fetches OSWorld 2.1 partial scores (computer use, 0 to 1 as percent) from LLM Stats, which asks
/// for a visible credit: Settings > Routing links to it on Quick actions.
pub(super) fn fetch_osworld() -> Option<SourceBoard> {
    let v: Value = serde_json::from_slice(&curl_bytes(OSWORLD_API, None)?).ok()?;
    let mut models = BTreeMap::new();
    for item in v["models"].as_array()? {
        let raw = str_of(item, "model_name");
        let Some(score) = item["score"].as_f64().filter(|s| (0.0..=1.0).contains(s)) else {
            continue;
        };
        upsert_row(
            &mut models,
            RowInput {
                key: canonical_key(raw),
                name: strip_parens(raw).trim().to_string(),
                org: norm_org(str_of(item, "organization_name")),
                agent: String::new(),
                effort: extract_effort(raw).to_string(),
                score: score * 100.0,
            },
        );
    }
    (!models.is_empty()).then(|| SourceBoard {
        fetched_ms: log::now_ms(),
        published: str_of(&v, "updated_at").to_string(),
        models,
    })
}

/// Fetches one LMArena config/category via Hugging Face's keyless Datasets Server API.
pub(super) fn fetch_lmarena(cfg: &str, cat: &str, score_col: &str) -> Option<SourceBoard> {
    let mut models = BTreeMap::new();
    let mut published = String::new();
    let mut off = 0usize;
    for _ in 0..MAX_PAGES {
        let url = format!(
            "{LMARENA_API}?dataset=lmarena-ai%2Fleaderboard-dataset&config={cfg}&split=latest&where=%22category%22%3D%27{cat}%27&offset={off}&length={PAGE_SIZE}"
        );
        let page: Value = curl_bytes(&url, None)
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let Some(rows) = page["rows"].as_array() else {
            eprintln!("brigadierd: could not read benchmark scores for {cfg}/{cat} at {off}");
            return None;
        };
        for item in rows {
            let row = &item["row"];
            let raw = row["model_name"].as_str().unwrap_or("");
            let Some(score) = row[score_col]
                .as_f64()
                .or_else(|| row["rating"].as_f64())
                .or_else(|| row["index_score"].as_f64())
                .filter(|r| r.is_finite())
            else {
                continue;
            };
            if let Some(date) = row["leaderboard_publish_date"].as_str()
                && date > published.as_str()
            {
                published = date.to_string();
            }
            let org = norm_org(row["organization"].as_str().unwrap_or(""));
            let name = strip_parens(raw).trim().to_string();
            let effort = extract_effort(raw).to_string();
            upsert_row(
                &mut models,
                RowInput {
                    key: canonical_key(raw),
                    name,
                    org,
                    agent: String::new(),
                    effort,
                    score,
                },
            );
        }
        let total = page["num_rows_total"].as_u64().unwrap_or(0) as usize;
        off += rows.len();
        if rows.len() < PAGE_SIZE || (total > 0 && off >= total) {
            break;
        }
    }
    (!models.is_empty()).then(|| SourceBoard {
        fetched_ms: log::now_ms(),
        published,
        models,
    })
}

/// Carries forward fresh `text_to_image` scores from a v2 `benchmarks.json` so upgrading while
/// LMArena's API is unavailable never drops cached image rankings.
pub(super) fn migrate_v2_images(bytes: &[u8], now: u64) -> Option<SourceBoard> {
    let v: Value = serde_json::from_slice(bytes).ok()?;
    if v["version"].as_u64() != Some(2) {
        return None;
    }
    let fetched_ms = v["fetched_ms"].as_u64().filter(|&t| t > 0)?;
    if now.saturating_sub(fetched_ms) >= MAX_AGE_MS {
        return None;
    }
    let mut models = BTreeMap::new();
    for (k, m) in v["models"].as_object()? {
        let org = m["org"].as_str().unwrap_or("").to_string();
        for (eff, s) in m["variants"].as_object().into_iter().flatten() {
            if let Some(score) = s["text_to_image"].as_f64().filter(|x| x.is_finite()) {
                upsert_row(
                    &mut models,
                    RowInput {
                        key: k.clone(),
                        name: k.clone(),
                        org: org.clone(),
                        agent: String::new(),
                        effort: eff.clone(),
                        score,
                    },
                );
            }
        }
    }
    (!models.is_empty()).then(|| SourceBoard {
        fetched_ms,
        published: v["published"].as_str().unwrap_or("").to_string(),
        models,
    })
}

/// Fetches public model input token prices from `models.dev/api.json` into a compact map
/// (`{version, fetched_ms, models: {<norm_key>: input_usd_per_mtok}}`) for the helper picker.
pub(super) fn fetch_prices(now: u64) -> Option<Value> {
    let mut cmd = Command::new(brigadier_frames::curl());
    cmd.args([
        "-sSfL",
        "--max-time",
        "12",
        "--max-filesize",
        "8388608",
        "--",
        "https://models.dev/api.json",
    ]);
    let out = system::run(&mut cmd, 17).ok()?;
    if !out.status.success() {
        return None;
    }
    let v: Value = serde_json::from_slice(&out.stdout).ok()?;
    let mut buckets: BTreeMap<String, Vec<f64>> = BTreeMap::new();
    let mut put = |raw: &str, inp: f64| {
        let k = price_key(raw);
        if !k.is_empty() {
            buckets.entry(k).or_default().push(inp);
        }
    };
    for prov in v.as_object()?.values() {
        for (id, m) in prov["models"].as_object().into_iter().flatten() {
            let Some(inp) = m["cost"]["input"].as_f64().filter(|&x| x.is_finite() && x > 0.0) else {
                continue;
            };
            if let Some(name) = m["name"].as_str() {
                put(name, inp);
            }
            put(id, inp);
        }
    }
    let mut models = serde_json::Map::new();
    for (k, mut xs) in buckets {
        xs.sort_by(f64::total_cmp);
        models.insert(k, json!(xs[xs.len() / 2]));
    }
    (!models.is_empty()).then(|| json!({"version": 1, "fetched_ms": now, "models": models}))
}

fn price_key(s: &str) -> String {
    let tail = s.rsplit('/').next().unwrap_or(s);
    let mut out = String::with_capacity(tail.len());
    let mut space = false;
    for ch in tail.chars() {
        if ch.is_alphanumeric() {
            if space && !out.is_empty() {
                out.push(' ');
            }
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
            space = false;
        } else {
            space = true;
        }
    }
    out
}
