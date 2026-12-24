//! The phone's `paths` (D81): which of an answer's words are the session's files and folders, its
//! row in the allowlist, the lookup on its own thread with each checkout's listing kept a moment,
//! and the reply with no Mac path in it [D115].

use super::allow::{Ctx, Fail, REFUSED};
use super::lock;
use brigadier_core::git::{self, Target, files};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

/// The `@` menu: chats, workers, tabs, notes, plugins, and the checkout's files and folders
/// as git lists them; any other path is taken out of the reply (`bridge`).
pub(super) fn mention(
    cx: &Ctx,
    req: &Value,
    out: &mut Map<String, Value>,
) -> Result<&'static [&'static str], Fail> {
    for key in ["q", "part"] {
        match &req[key] {
            Value::Null => {}
            Value::String(v) => drop(out.insert(key.into(), v.clone().into())),
            _ => return Err(REFUSED),
        }
    }
    // Home's draft's project, as `commands @home --project` takes it; a session's is its own.
    if let Some(p) = req.get("project") {
        (req["owner"] == "@home").then_some(()).ok_or(REFUSED)?;
        cx.project(p.as_str().ok_or(REFUSED)?)?;
        out.insert("project".into(), p.clone());
    }
    out.insert("phone".into(), true.into());
    Ok(&["q", "part", "owner", "project"])
}

/// `paths {owner, paths}` (D81): which of an answer's words are the session's files and folders, for
/// the desktop's chips [D251], a path outside its checkout (whole, `~`, or one leading out of it)
/// too: power (e), every paired phone's [D55]. Each asked once, no git here: this runs
/// under the remote's lock.
pub(super) fn paths(
    cx: &Ctx,
    req: &Value,
    out: &mut Map<String, Value>,
) -> Result<&'static [&'static str], Fail> {
    let owner = req["owner"].as_str().ok_or(REFUSED)?;
    cx.visible(owner)?;
    let asked = (req["paths"].as_array().filter(|l| l.len() <= 200)).ok_or(REFUSED)?;
    let mut kept = std::collections::BTreeSet::new();
    for p in asked {
        kept.insert(p.as_str().ok_or(REFUSED)?);
    }
    out.insert("paths".into(), Value::from_iter(kept));
    out.insert("phone".into(), true.into());
    Ok(&["paths", "owner"])
}

/// Proposed: how long a phone's `paths` reuses its checkout's listing.
const LISTING: Duration = Duration::from_secs(3);

type Listing = Arc<Vec<(u8, String, bool)>>;
/// Each checkout's listing for the phones' `paths`, by its root, and when it was listed.
static LISTED: LazyLock<Mutex<HashMap<PathBuf, (Instant, Listing)>>> =
    LazyLock::new(Mutex::default);
/// The devices with a `paths` lookup running, until its thread ends: a closed stream frees nothing.
static LOOKING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

/// A phone's `paths`, on its lookup's thread, one at a time per device [D115].
pub(crate) fn lookup(data: &Path, device: &str, req: &Value) -> Value {
    struct Held(String);
    impl Drop for Held {
        fn drop(&mut self) {
            lock(&LOOKING).remove(&self.0);
        }
    }
    if !lock(&LOOKING).insert(device.into()) {
        return json!({"ok": false, "error": "busy"});
    }
    let _held = Held(device.into());
    let owner = req["owner"].as_str().unwrap_or("");
    let checkout = git::files_of(data, &Target::Session(owner)).ok();
    let listed = checkout.as_ref().and_then(listing);
    let listed = listed.as_ref().map(|l| l.as_slice());
    let mut reply = brigadier::mention::paths_in(data, req, checkout.as_ref(), listed, false);
    if let Some(found) = reply["found"].as_object_mut() {
        let ours = own_data(data, owner, checkout.as_ref());
        found.retain(|_, hit| !ours(hit));
    }
    reply
}

/// What each turn of a phone's page made (`brigadier::made`), as its `paths` names files: none of the data
/// folder's, and no Mac path.
pub(crate) fn results(data: &Path, owner: &str, page: &mut Value) {
    let turns = page.get_mut("turns").and_then(Value::as_array_mut);
    let mut made: Vec<_> = (turns.into_iter().flatten())
        .filter_map(|t| t.get_mut("results")?.as_array_mut())
        .collect();
    if made.is_empty() {
        return;
    }
    let checkout = git::files_of(data, &Target::Session(owner)).ok();
    let ours = own_data(data, owner, checkout.as_ref());
    for results in &mut made {
        results.retain(|r| r["url"].is_string() || !ours(r));
        results.iter_mut().for_each(bare);
    }
}

/// The data folder is no one's to probe: a hit that leads into it (`devices.json`, another session's
/// files, through a link in the checkout too) is left out, unless it is in `owner`'s checkout or
/// `owner`'s agent or one of its workers made it there, as `attach view` opens only those.
fn own_data(data: &Path, owner: &str, checkout: Option<&git::Checkout>) -> impl Fn(&Value) -> bool {
    let canonical = |p: &Path| brigadier_frames::canonical(p).ok();
    let ours = canonical(data);
    let root = checkout.and_then(|c| canonical(&c.root));
    move |hit| {
        let Some(ours) = &ours else {
            return hit["outside"] == true;
        };
        let at = Path::new(hit["at"].as_str().unwrap_or(""));
        let mine = |real: &PathBuf| root.as_ref().is_some_and(|r| real.starts_with(r));
        !(canonical(at).is_some_and(|real| !real.starts_with(ours) || mine(&real))
            || brigadier_core::session::artifact_root(data, owner, at).is_some())
    }
}

/// `checkout`'s listing, as the `@` menu's, listed again once `LISTING` old.
fn listing(checkout: &git::Checkout) -> Option<Listing> {
    let mut kept = lock(&LISTED);
    kept.retain(|_, (at, _)| at.elapsed() < LISTING);
    if let Some((_, listed)) = kept.get(&checkout.root) {
        return Some(listed.clone());
    }
    drop(kept);
    let listed = Arc::new(files::mention(checkout, "", &AtomicBool::new(false)).ok()?);
    let fresh = (Instant::now(), listed.clone());
    lock(&LISTED).insert(checkout.root.clone(), fresh);
    Some(listed)
}

/// A `paths` reply as the phone gets it: no hit's Mac path (`at`) [D81, D115].
pub(super) fn found(frame: &mut Value) {
    if let Some(found) = frame.get_mut("found").and_then(Value::as_object_mut) {
        found.values_mut().for_each(bare);
    }
}

fn bare(hit: &mut Value) {
    let Some(at) = (hit.as_object_mut()).and_then(|h| h.remove("at")) else {
        return;
    };
    let at = at.as_str().unwrap_or("");
    let root = at.strip_suffix(hit["path"].as_str().unwrap_or("-"));
    let real = |p: &str| std::fs::canonicalize(p).ok();
    if (root.and_then(real).zip(real(at))).is_some_and(|(r, a)| !a.starts_with(r)) {
        hit["outside"] = true.into();
    }
}
