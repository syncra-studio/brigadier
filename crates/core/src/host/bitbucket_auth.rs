//! Bitbucket Cloud authentication (Brigadier's own Keychain item + `bkt` CLI fallback) and
//! curl-based REST API 2.0 transport [D1030, D2043].

use super::{GH_SECS, accounts, cache};
use crate::adapters::{fill_random, setup};
use crate::library::secrets;
use crate::repos::{failed, tool};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;

const SECRET_KEY: &str = "forge:bitbucket";
pub(super) const HOST: &str = "bitbucket.org";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BbAccount {
    pub login: String,
    pub email: String,
    pub token: String,
    pub display_name: String,
    pub account_id: String,
    pub uuid: String,
    pub avatar: String,
    pub host: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct BbStore {
    #[serde(default)]
    accounts: Vec<BbAccount>,
    #[serde(default)]
    active: Option<String>,
}

#[derive(Clone, Debug)]
pub(super) enum BbAuth {
    Token(BbAccount),
    Bkt(String, Option<String>),
}

impl BbAuth {
    pub(super) fn viewer(&self) -> Option<&str> {
        match self {
            Self::Token(a) if !a.login.is_empty() => Some(&a.login),
            Self::Bkt(_, Some(l)) if !l.is_empty() => Some(l),
            _ => None,
        }
    }
}

/// RAII 0600 temp file for curl `-K` config; deleted immediately on drop.
struct TempConfig {
    path: PathBuf,
}

impl TempConfig {
    fn create(content: &str) -> Result<Self, String> {
        let mut bytes = [0u8; 12];
        fill_random(&mut bytes);
        let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        let path =
            std::env::temp_dir().join(format!("brigadier-bb-{}-{hex}.cfg", std::process::id()));
        let mut f = brigadier_frames::private(OpenOptions::new().write(true).create_new(true))
            .open(&path)
            .map_err(|e| format!("Couldn't write Bitbucket auth config: {e}"))?;
        if let Err(e) = f.write_all(content.as_bytes()) {
            let _ = fs::remove_file(&path);
            return Err(format!("Couldn't write Bitbucket auth config: {e}"));
        }
        drop(f);
        Ok(Self { path })
    }
}

impl Drop for TempConfig {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn escape_cfg(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\r' | '\n' | '\0' => {}
            c => out.push(c),
        }
    }
    out
}

fn read_store(data: &Path) -> BbStore {
    if secrets::walled() {
        return BbStore::default();
    }
    secrets::read(data)
        .ok()
        .and_then(|map| map.get(SECRET_KEY).cloned())
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

/// Signed-in Bitbucket accounts stored in Brigadier's Keychain, active account first.
pub fn accounts(data: &Path) -> Vec<BbAccount> {
    let mut store = read_store(data);
    if let Some(active) = &store.active
        && let Some(pos) = store
            .accounts
            .iter()
            .position(|a| a.login.eq_ignore_ascii_case(active))
        && pos > 0
    {
        let first = store.accounts.remove(pos);
        store.accounts.insert(0, first);
    }
    store.accounts
}

/// Every Bitbucket login known from Keychain and `bkt` CLI config (deduplicated).
pub fn logins(data: &Path) -> Vec<String> {
    let mut out: Vec<String> = accounts(data).into_iter().map(|a| a.login).collect();
    for login in accounts::logins(&accounts::BKT, HOST) {
        if !out.iter().any(|x| x.eq_ignore_ascii_case(&login)) {
            out.push(login);
        }
    }
    out
}

/// Whether the `bkt` CLI binary is available on PATH.
pub fn has_bkt() -> bool {
    cache::find_cli("bkt").is_some()
}

pub(super) fn no_bb() -> String {
    "Bitbucket isn't signed in. Add a Bitbucket API token in Settings > Git forges, or sign in with bkt.".into()
}

/// Picks a Keychain credential for `host`, else falls back to `bkt` CLI if signed in.
pub(super) fn credential(data: &Path, host: &str, pick: Option<&str>) -> Option<BbAuth> {
    let list = accounts(data);
    let picked = match pick {
        Some(who) => list.into_iter().find(|a| {
            a.host.eq_ignore_ascii_case(host)
                && (a.login.eq_ignore_ascii_case(who) || a.email.eq_ignore_ascii_case(who))
        }),
        None => list.into_iter().find(|a| a.host.eq_ignore_ascii_case(host)),
    };
    if let Some(acc) = picked {
        return Some(BbAuth::Token(acc));
    }
    if pick.is_none()
        && let Some(bkt) = cache::find_cli("bkt")
    {
        let bkt_logins = accounts::logins(&accounts::BKT, host);
        if let Some(first) = bkt_logins.into_iter().next() {
            return Some(BbAuth::Bkt(bkt, Some(first)));
        }
    }
    None
}

/// Validates an Atlassian / Bitbucket API token against `/2.0/user` and stores it in Keychain.
pub fn sign_in(data: &Path, email: &str, token: &str) -> io::Result<Value> {
    let (email, token) = (email.trim(), token.trim());
    if token.is_empty() {
        return Err(io::Error::other("A Bitbucket API token is required."));
    }
    if email.contains(['\r', '\n', '\0']) || token.contains(['\r', '\n', '\0']) {
        return Err(io::Error::other("Invalid characters in credentials."));
    }
    let probe = BbAuth::Token(BbAccount {
        login: String::new(),
        email: email.to_string(),
        token: token.to_string(),
        display_name: String::new(),
        account_id: String::new(),
        uuid: String::new(),
        avatar: String::new(),
        host: HOST.to_string(),
    });
    let user = api_json(&probe, HOST, "GET", "user", None, GH_SECS).map_err(io::Error::other)?;
    let login = user["username"]
        .as_str()
        .filter(|s| !s.is_empty())
        .or_else(|| user["nickname"].as_str().filter(|s| !s.is_empty()))
        .unwrap_or(if email.is_empty() { "bitbucket" } else { email })
        .to_string();
    let display_name = user["display_name"].as_str().unwrap_or(&login).to_string();
    let account_id = user["account_id"].as_str().unwrap_or("").to_string();
    let uuid = user["uuid"].as_str().unwrap_or("").to_string();
    let avatar = user["links"]["avatar"]["href"]
        .as_str()
        .unwrap_or("")
        .to_string();
    let entry = BbAccount {
        login: login.clone(),
        email: email.to_string(),
        token: token.to_string(),
        display_name: display_name.clone(),
        account_id,
        uuid,
        avatar,
        host: HOST.to_string(),
    };
    secrets::update(data, |map| {
        let mut store: BbStore = map
            .get(SECRET_KEY)
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        store.accounts.retain(|a| {
            !a.login.eq_ignore_ascii_case(&entry.login)
                && (entry.email.is_empty() || !a.email.eq_ignore_ascii_case(&entry.email))
        });
        store.accounts.insert(0, entry);
        store.active = Some(login.clone());
        if let Ok(val) = serde_json::to_value(&store) {
            map.insert(SECRET_KEY.into(), val);
        }
    })?;
    Ok(json!({"login": login, "display_name": display_name, "email": email}))
}

/// Removes `account` (or all accounts when None) from Brigadier's Keychain Bitbucket item.
pub fn sign_out(data: &Path, account: Option<&str>) -> io::Result<()> {
    secrets::update(data, |map| {
        let Some(val) = map.get(SECRET_KEY).cloned() else {
            return;
        };
        let Some(mut store) = serde_json::from_value::<BbStore>(val).ok() else {
            map.remove(SECRET_KEY);
            return;
        };
        match account {
            Some(who) => {
                store.accounts.retain(|a| {
                    !a.login.eq_ignore_ascii_case(who) && !a.email.eq_ignore_ascii_case(who)
                });
            }
            None => store.accounts.clear(),
        }
        if store.accounts.is_empty() {
            map.remove(SECRET_KEY);
            return;
        }
        if store.active.as_deref().is_none_or(|act| {
            !store
                .accounts
                .iter()
                .any(|a| a.login.eq_ignore_ascii_case(act))
        }) {
            store.active = Some(store.accounts[0].login.clone());
        }
        if let Ok(next) = serde_json::to_value(&store) {
            map.insert(SECRET_KEY.into(), next);
        }
    })
}

fn api_url(host: &str, path: &str) -> String {
    if path.starts_with("https://") || path.starts_with("http://") {
        return path.to_string();
    }
    let clean = path.trim_start_matches('/');
    let base = if host.eq_ignore_ascii_case(HOST) {
        "https://api.bitbucket.org/2.0".to_string()
    } else {
        format!("https://{host}/2.0")
    };
    format!("{base}/{clean}")
}

/// Executes one Bitbucket REST 2.0 call via curl `-K` (Keychain token) or `bkt api` fallback.
pub(super) fn curl_api(
    auth: &BbAuth,
    host: &str,
    method: &str,
    path: &str,
    body: Option<&str>,
    secs: u64,
    json_accept: bool,
) -> Result<(u16, String), String> {
    match auth {
        BbAuth::Token(acc) => {
            let cfg_text = if !acc.email.is_empty() {
                format!(
                    "user = \"{}:{}\"\n",
                    escape_cfg(&acc.email),
                    escape_cfg(&acc.token)
                )
            } else {
                format!(
                    "header = \"Authorization: Bearer {}\"\n",
                    escape_cfg(&acc.token)
                )
            };
            let cfg = TempConfig::create(&cfg_text)?;
            let url = api_url(host, path);
            let mut cmd = Command::new(brigadier_frames::curl());
            cmd.arg("-K").arg(&cfg.path).args([
                "--silent",
                "--show-error",
                "--location",
                "--max-time",
                &secs.to_string(),
                "--write-out",
                "\n%{http_code}",
                "-X",
                method,
                "-H",
                if json_accept {
                    "Accept: application/json"
                } else {
                    "Accept: */*"
                },
            ]);
            if body.is_some() {
                cmd.args([
                    "-H",
                    "Content-Type: application/json",
                    "--data-binary",
                    "@-",
                ]);
            }
            cmd.arg("--").arg(&url);
            let out = setup::run_fed(&mut cmd, secs + 5, &AtomicBool::new(false), body)?;
            if !out.status.success() && out.stdout.is_empty() {
                return Err(failed(&out));
            }
            let text = String::from_utf8_lossy(&out.stdout);
            let (resp_body, code_str) = text.rsplit_once('\n').unwrap_or(("", text.trim()));
            let status: u16 = code_str.trim().parse().unwrap_or(0);
            if status == 429 {
                cache::note_rate_limit(host);
            }
            if status == 0 {
                return Err(failed(&out));
            }
            Ok((status, resp_body.to_string()))
        }
        BbAuth::Bkt(bkt_path, _) => {
            let clean = path.trim_start_matches('/');
            let mut cmd = tool(bkt_path);
            cmd.args(["api", "--method", method, clean]);
            if body.is_some() {
                cmd.args(["-H", "Content-Type: application/json", "--input", "-"]);
            }
            let out = setup::run_fed(&mut cmd, secs, &AtomicBool::new(false), body).inspect_err(
                |_| {
                    cache::invalidate_cli_if_missing("bkt", bkt_path);
                },
            )?;
            let combined = format!(
                "{}\n{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
            if cache::is_rate_limit(&combined) {
                cache::note_rate_limit(host);
            }
            if out.status.success() {
                Ok((200, String::from_utf8_lossy(&out.stdout).into_owned()))
            } else {
                Err(failed(&out))
            }
        }
    }
}

fn format_bb_error(status: u16, body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<Value>(body)
        && let Some(msg) = v["error"]["message"].as_str().filter(|s| !s.is_empty())
    {
        let detail = v["error"]["detail"].as_str().unwrap_or("");
        return if detail.is_empty() {
            format!("Bitbucket ({status}): {msg}")
        } else {
            format!("Bitbucket ({status}): {msg} ({detail})")
        };
    }
    let trimmed = body.trim();
    if trimmed.is_empty() {
        format!("Bitbucket API error (HTTP {status}).")
    } else {
        format!(
            "Bitbucket ({status}): {}",
            &trimmed[..trimmed.len().min(300)]
        )
    }
}

pub(super) fn api_json(
    auth: &BbAuth,
    host: &str,
    method: &str,
    path: &str,
    body: Option<&str>,
    secs: u64,
) -> Result<Value, String> {
    let (status, text) = curl_api(auth, host, method, path, body, secs, true)?;
    if !(200..300).contains(&status) {
        return Err(format_bb_error(status, &text));
    }
    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&text).map_err(|e| format!("Invalid JSON from Bitbucket: {e}"))
}

pub(super) fn api_raw(
    auth: &BbAuth,
    host: &str,
    path: &str,
    secs: u64,
) -> Result<(u16, String), String> {
    curl_api(auth, host, "GET", path, None, secs, false)
}

/// Lists Bitbucket repositories the signed-in user is a member of.
pub fn repos(data: &Path) -> io::Result<Value> {
    let Some(auth) = credential(data, HOST, None) else {
        return Ok(json!({"bitbucket": "signed-out"}));
    };
    let res = api_json(
        &auth,
        HOST,
        "GET",
        "repositories?role=member&sort=-updated_on&pagelen=100",
        None,
        GH_SECS,
    )
    .map_err(io::Error::other)?;
    let account = auth.viewer().map(String::from);
    let repos: Vec<Value> = res["values"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| {
            json!({
                "name": r["full_name"],
                "description": r["description"].as_str().filter(|d| !d.is_empty()),
                "private": r["is_private"],
                "account": account,
                "host": HOST
            })
        })
        .collect();
    Ok(json!({"repos": repos}))
}
