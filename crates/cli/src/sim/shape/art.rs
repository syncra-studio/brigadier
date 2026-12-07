//! Android Studio's device art for a model: fetched once into the data folder, checked, never
//! shipped (shape.rs).

use super::staging;
use crate::sim::lock;
use base64::Engine;
use serde_json::Value;
use sha1::{Digest, Sha1};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Android Studio's device art (Apache-2.0), at a pinned commit; a model's folder is fetched on
/// first use into the simulator's data folder, never shipped.
const ART: &str = "https://android.googlesource.com/platform/tools/adt/idea/+/ffa01542c9913977fa2cb8e518b49b8de0c05c9e/artwork/resources/device-art-resources";
/// Models whose art didn't fetch, and when: they keep the drawn body rather than wait again, till
/// AGAIN has passed.
static UNFETCHED: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);
const AGAIN: Duration = Duration::from_secs(10 * 60);
/// Held while a fetched folder is put in place.
static PUBLISH: Mutex<()> = Mutex::new(());

/// A model's device art folder, fetched whole once (its `layout` written last), each file checked
/// against the pinned tree's length and git blob id. None when it has none or the fetch failed.
pub(super) fn art(data: &Path, model: &str) -> Option<PathBuf> {
    if model.is_empty()
        || !model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return None;
    }
    let dir = data.join("simulator").join("device-art").join(model);
    if dir.join("layout").is_file() {
        return Some(dir);
    }
    let failed = lock(&UNFETCHED).get_or_insert_default().get(model).copied();
    if failed.is_some_and(|at| at.elapsed() < AGAIN) {
        return None;
    }
    // Fetched into a folder of its own, then put in place whole: another view fetching the same
    // model at once never reads or removes a part of it.
    let part = staging(&dir);
    let fetched = fetch_art(&part, model).is_some() && {
        // One at a time, so a folder another request just put in place is never taken for one left
        // from before folders were put in place whole, which is cleared first.
        let _one = lock(&PUBLISH);
        if !dir.join("layout").is_file() {
            let _ = fs::remove_dir_all(&dir);
        }
        fs::rename(&part, &dir).is_ok() || dir.join("layout").is_file()
    };
    let _ = fs::remove_dir_all(&part);
    let mut unfetched = lock(&UNFETCHED);
    let unfetched = unfetched.get_or_insert_default();
    if fetched {
        unfetched.remove(model);
    } else {
        unfetched.insert(model.into(), Instant::now());
    }
    fetched.then_some(dir)
}

fn fetch_art(dir: &Path, model: &str) -> Option<()> {
    let listing = get(&format!("{ART}/{model}/?format=JSON&long=1"))?;
    // Gitiles guards its JSON with a `)]}'` line.
    let listing = listing.splitn(2, |b| *b == b'\n').nth(1)?;
    let listing: Value = serde_json::from_slice(listing).ok()?;
    let mut files: Vec<&Value> = (listing["entries"].as_array()?.iter())
        .filter(|e| e["type"] == "blob")
        .collect();
    files.sort_by_key(|e| e["name"] == "layout");
    fs::create_dir_all(dir).ok()?;
    for e in files {
        let (name, size, id) = (e["name"].as_str()?, e["size"].as_u64()?, e["id"].as_str()?);
        if name.contains(['/', '\\']) || name.starts_with('.') || size > 8 << 20 {
            return None;
        }
        let text = get(&format!("{ART}/{model}/{name}?format=TEXT"))?;
        let text: Vec<u8> = text
            .into_iter()
            .filter(|b| !b.is_ascii_whitespace())
            .collect();
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(text)
            .ok()?;
        let mut blob = Sha1::new();
        blob.update(format!("blob {}\0", bytes.len()));
        blob.update(&bytes);
        let sum: String = blob.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if bytes.len() as u64 != size || sum != id {
            return None;
        }
        fs::write(dir.join(name), bytes).ok()?;
    }
    Some(())
}

fn get(url: &str) -> Option<Vec<u8>> {
    let curl = brigadier_core::adapters::setup::find("curl", &[])?;
    let o = brigadier_frames::spawn::windowless(curl)
        .args(["-fsSL", "--connect-timeout", "10", "--max-time", "60", url])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    o.status.success().then_some(o.stdout)
}
