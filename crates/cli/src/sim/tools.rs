//! The developer tools a device's views have, as Xcode's and Android Studio's do: a file dropped on a
//! view (dropped.rs), an app's permissions (control/permission.rs) and the element under the pointer
//! for Point mode's inspector. Each reaches control.rs's `sim_control` as its own control.

use super::simctl::Device;
use super::{helper, layout};
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;

#[path = "control/permission.rs"]
mod permission;
pub(super) use permission::permission;

/// `drop {path}`, `permission {value: [app, name, grant|revoke|reset]}` and `hit {x, y}` (0–1 of the
/// screen as it's turned now); None for every other control.
pub(super) fn control(data: &Path, d: &Device, what: &str, req: &Value) -> Option<Value> {
    let done = match what {
        "drop" => super::dropped::dropped(data, d, req["path"].as_str().unwrap_or("")),
        "permission" => {
            let words: Vec<&str> = (req["value"].as_array().into_iter().flatten())
                .filter_map(Value::as_str)
                .collect();
            permission(d, &words).map(|text| json!({"text": text}))
        }
        "hit" => hit(
            data,
            d,
            req["x"].as_f64().unwrap_or(0.0),
            req["y"].as_f64().unwrap_or(0.0),
        ),
        _ => return None,
    };
    Some(match done {
        Ok(mut v) => {
            v["ok"] = true.into();
            v
        }
        Err(e) => json!({"ok": false, "error": e}),
    })
}

/// `{hit, size, element: {role, label, id, frame}}`, the frame in the screen's own units as `size` is.
fn hit(data: &Path, d: &Device, x: f64, y: f64) -> Result<Value, String> {
    match &d.serial {
        Some(serial) if d.android() => layout::hit(data, serial, x, y),
        _ => {
            let call = json!({"op": "hit", "udid": d.udid, "x": x, "y": y});
            let r = helper::call(data, &|| true, call, Duration::from_secs(10))?;
            let mut v = json!({"hit": r["hit"] == true, "size": r["screen"]});
            if r["hit"] == true {
                let words = |k: &str| r[k].as_str().unwrap_or("").to_string();
                let label = Some(words("label"))
                    .filter(|l| !l.is_empty())
                    .unwrap_or_else(|| words("value"));
                v["element"] = json!({"role": r["role"], "label": label, "id": words("id"), "frame": r["frame"]});
            }
            Ok(v)
        }
    }
}
