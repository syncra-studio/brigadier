//! The user's takeover of an agent's tab, what the agent hears as it comes back, and what each
//! permission level lets an agent do by itself on a page. The app shows it (pause.ts, sign-in.ts).

use super::super::vault;
use super::{HUB, lock};
use brigadier_core as core;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

/// Pauses `tab` or lets it go on; whose calls waited on it.
pub(super) fn set_paused(tab: &str, paused: bool) -> Vec<String> {
    let mut set = lock(&HUB.paused);
    let (changed, waiting) = match paused {
        true => (
            !set.contains_key(tab),
            set.entry(tab.to_string()).or_default().clone(),
        ),
        false => {
            HUB.let_go.fetch_add(1, Ordering::Relaxed);
            set.remove(tab).map_or((false, vec![]), |w| (true, w))
        }
    };
    if changed {
        HUB.pause_changed.notify_all();
    }
    waiting
}

/// Whether the user took `tab` over and hasn't pressed Continue.
pub fn paused(tab: &str) -> bool {
    lock(&HUB.paused).contains_key(tab)
}

/// Waits until `tab` isn't paused, `until` at the latest, or agent `me` went; false if it still is.
pub(super) fn unpaused(tab: &str, me: &str, until: Instant, here: &dyn Fn() -> bool) -> bool {
    let mut set = lock(&HUB.paused);
    while let Some(waiting) = set.get_mut(tab) {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() || !here() {
            return false;
        }
        waiting.push(me.to_string());
        let step = left.min(Duration::from_secs(1));
        set = HUB
            .pause_changed
            .wait_timeout(set, step)
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .0;
        if let Some(waiting) = set.get_mut(tab)
            && let Some(at) = waiting.iter().position(|w| w == me)
        {
            waiting.remove(at);
        }
    }
    true
}

/// Whether an agent at `level` signs in by itself, password fields too.
pub(super) fn signs_in(level: &str) -> bool {
    matches!(level, "auto" | "full")
}

/// The yes `level` gives a page's question by itself, with what this call's yes before it was for:
/// Full to all but paying and cards, Auto to a sign-in's alone. None asks the user.
pub(super) fn answers_itself(level: &str, asked: &Value, before: Option<&Value>) -> Option<Value> {
    let reasons = asked["reasons"].as_array().filter(|r| !r.is_empty())?;
    let own = reasons.iter().all(|r| match r.as_str().unwrap_or("") {
        "pay" | "card" => false,
        "signIn" | "credentials" | "oneTimeCode" => signs_in(level),
        _ => level == "full",
    });
    let same = |b: &&Value| b["url"] == asked["url"] && b["generation"] == asked["generation"];
    let had = before.filter(same).and_then(|b| b["for"].as_array());
    let all: Vec<&Value> = reasons.iter().chain(had.into_iter().flatten()).collect();
    // What the page still asks for after its yes is the user's to answer.
    let new = had.is_none_or(|had| reasons.iter().any(|r| !had.contains(r)));
    (own && new)
        .then(|| json!({"generation": asked["generation"], "url": asked["url"], "for": all}))
}

/// What agent `me` does at `stop`, a page only the user goes through `{kind, site, window}`: `saved`,
/// the vault holds a login for it to fill; `goesOn`, it signs in itself, by its level now and
/// Settings › Brigadier Vault. Google's refusal stops every level.
pub(super) fn sign_in(data: &Path, me: &str, stop: &Value) -> Value {
    let level = core::load(data, me).ok().and_then(|s| s.level);
    let site = stop["site"].as_str().unwrap_or("");
    let saved = stop["kind"] == "signIn"
        && stop["window"] != true
        && !site.is_empty()
        && vault::access(data) != "off"
        && vault::for_origin(data, &format!("https://{site}")).is_ok_and(|i| !i.is_empty());
    let goes_on = stop["kind"] != "rejected"
        && level.as_deref().is_some_and(signs_in)
        && crate::settings::read(data)["vault_agent_access"] != "off";
    json!({"ok": true, "saved": saved, "goesOn": goes_on})
}

/// The user let `tab` go: its agent `driver` hears it as their message, which goes as any follow-up
/// does [D781], when they pressed Done and none of its calls `waits` on the tab, or left a note.
/// `meta` is the app's `{status, note, done, kind}`, `kind` what the agent had stopped for.
pub(super) fn handed_back(
    data: &Path,
    session: &str,
    tab: &str,
    driver: &str,
    meta: &str,
    waits: bool,
) -> std::io::Result<()> {
    let meta: Value = serde_json::from_str(meta).unwrap_or(Value::Null);
    let note = meta["note"].as_str().unwrap_or("").trim();
    if driver.is_empty() || note.is_empty() && (waits || meta["done"] != true) {
        return Ok(());
    }
    let did = match meta["kind"].as_str() {
        Some("ask") => Some("did what you asked"),
        Some("signIn") => Some("went through the sign-in"),
        Some("captcha") => Some("went through the captcha"),
        Some("rejected") => Some("saw Google refuse the sign-in"),
        _ => None,
    };
    let mut told = match (meta["status"] == "closed", did) {
        (true, None) => return Ok(()),
        (true, _) => format!(
            "I closed browser tab {tab} without handing it back, so it's gone. Open another if you still need one."
        ),
        (false, Some(did)) => {
            format!("Done: I {did} in browser tab {tab}, and it's yours again. Go on there.")
        }
        (false, None) => {
            format!("I used browser tab {tab} and handed it back to you. Go on there.")
        }
    };
    if !note.is_empty() {
        told += &format!(" My note: {note}");
    }
    // The thread's handoff row shows it, so its message draws no bubble of the user's.
    let parts = json!({"parts": [told], "attachmentIds": [], "handoff": true}).to_string();
    let qid = brigadier_frames::system::uuid();
    let mut args = vec![
        "queue", session, "add", &told, "--qid", &qid, "--parts", &parts,
    ];
    if driver != session {
        args.extend(["--to", driver]);
    }
    let args: Vec<String> = args.into_iter().map(String::from).collect();
    crate::queue::run(data, &args).map(drop)
}
