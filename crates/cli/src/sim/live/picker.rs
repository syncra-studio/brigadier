//! The tab's app picker.

use super::{WATCHES, android, lock, looks, pause, verbs};
use crate::sim::holder;
use serde_json::{Value, json};
use std::path::Path;

/// `{"op": "sim_launch", "watch", "app"}`: the tab's picker launches `app` on its view's device, the
/// owner's act as a touch is, so an agent holding the device waits.
pub fn launch(data: &Path, conn: u64, req: &Value) -> Value {
    let udid = match lock(&WATCHES)
        .get_or_insert_default()
        .get(req["watch"].as_str().unwrap_or(""))
    {
        Some(w) if w.conn == conn && !looks(w) => w.udid.clone(),
        Some(w) if w.conn == conn => {
            return json!({"ok": false, "looking": true, "error": holder::LOOKING});
        }
        _ => return json!({"ok": false, "error": "not_watching"}),
    };
    let app = req["app"].as_str().unwrap_or("");
    let found = verbs::devices().map(|all| all.into_iter().find(|d| d.udid == udid));
    let Ok(Some(d)) = found else {
        return json!({"ok": false, "error": "The device went."});
    };
    crate::sim::warm::theirs(data, &udid);
    if holder::driven(&udid) {
        pause(&udid);
    }
    let done = match &d.serial {
        Some(s) if d.android() => android::launch(s, app).map(drop),
        _ => crate::sim::simctl::launch(&udid, app, &[]).map(drop),
    };
    match done {
        Ok(()) => {
            crate::sim::tail::launched(data, &d, app);
            json!({"ok": true})
        }
        Err(e) => json!({"ok": false, "error": e}),
    }
}
