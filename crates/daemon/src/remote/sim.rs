//! Simulator and emulator streaming + controls for paired phones (device.ts wire).
use super::allow::{Ctx, Fail, REFUSED};
use serde_json::{Map, Value, json};
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

fn safe_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && !s.contains('/') && !s.contains("..") && !s.contains('\0')
}

fn check_project(cx: &Ctx, req: &Value, out: &mut Map<String, Value>) -> Result<(), Fail> {
    match &req["project"] {
        Value::Null => Ok(()),
        Value::String(p) if p.is_empty() => {
            out.insert("project".into(), Value::String(String::new()));
            Ok(())
        }
        Value::String(p) => {
            cx.project(p)?;
            out.insert("project".into(), Value::String(p.clone()));
            Ok(())
        }
        _ => Err(REFUSED),
    }
}

fn check_device(req: &Value, out: &mut Map<String, Value>, required: bool) -> Result<(), Fail> {
    match &req["device"] {
        Value::Null if !required => Ok(()),
        Value::String(d) if safe_id(d) => {
            out.insert("device".into(), Value::String(d.clone()));
            Ok(())
        }
        _ => Err(REFUSED),
    }
}

/// The phone's chat: its input and changes are refused while another chat's agent works on the
/// device (sim/holder.rs `looking`). A phone that names none is a chat of none: it only looks.
fn check_session(cx: &Ctx, req: &Value, out: &mut Map<String, Value>) -> Result<(), Fail> {
    let session = match &req["session"] {
        Value::Null => "",
        Value::String(s) => {
            cx.visible(s)?;
            s
        }
        _ => return Err(REFUSED),
    };
    out.insert("session".into(), session.into());
    Ok(())
}

/// Validates and rebuilds a `sim_*` request from a signed-in phone.
pub(super) fn check(cx: &Ctx, req: &Value) -> Result<Value, Fail> {
    let op = req["op"].as_str().ok_or(REFUSED)?;
    let id = req["id"].as_u64().ok_or(REFUSED)?;
    let mut out = Map::new();
    out.insert("id".into(), id.into());
    out.insert("op".into(), op.into());

    match op {
        "sim_devices" => {
            check_project(cx, req, &mut out)?;
            check_session(cx, req, &mut out)?;
        }
        "sim_boot" => {
            check_project(cx, req, &mut out)?;
            check_device(req, &mut out, true)?;
            if let Some(session) = req["session"].as_str() {
                cx.visible(session)?;
                out.insert("session".into(), Value::String(session.to_string()));
            }
        }
        "sim_watch" => {
            if req["stop"] == true {
                out.insert("stop".into(), true.into());
                let w = req["watch"]
                    .as_str()
                    .filter(|s| safe_id(s))
                    .ok_or(REFUSED)?;
                out.insert("watch".into(), w.into());
            } else {
                check_project(cx, req, &mut out)?;
                check_device(req, &mut out, true)?;
                check_session(cx, req, &mut out)?;
                if let Some(side) = req["side"].as_u64() {
                    out.insert("side".into(), side.clamp(120, 1600).into());
                }
                if req["again"] == true {
                    out.insert("again".into(), true.into());
                }
            }
        }
        "sim_input" => {
            let w = req["watch"]
                .as_str()
                .filter(|s| safe_id(s))
                .ok_or(REFUSED)?;
            out.insert("watch".into(), w.into());
            for key in ["press", "touches", "key", "button", "paused", "keyframe"] {
                if !req[key].is_null() {
                    out.insert(key.into(), req[key].clone());
                }
            }
            if let Some(side) = req["side"].as_u64() {
                out.insert("side".into(), side.clamp(120, 1600).into());
            }
        }
        "sim_launch" => {
            let w = req["watch"]
                .as_str()
                .filter(|s| safe_id(s))
                .ok_or(REFUSED)?;
            let app = req["app"].as_str().filter(|s| safe_id(s)).ok_or(REFUSED)?;
            out.insert("watch".into(), w.into());
            out.insert("app".into(), app.into());
        }
        "sim_control" => {
            check_project(cx, req, &mut out)?;
            check_device(req, &mut out, true)?;
            check_session(cx, req, &mut out)?;
            let ctrl = req["control"].as_str().ok_or(REFUSED)?;
            if !matches!(
                ctrl,
                "appearance"
                    | "button"
                    | "shutdown"
                    | "softwareKeyboard"
                    | "showKeyboard"
                    | "slowAnimations"
                    | "statusBar"
                    | "screenshot"
            ) {
                return Err(REFUSED);
            }
            out.insert("control".into(), ctrl.into());
            for key in ["value", "name"] {
                if !req[key].is_null() {
                    out.insert(key.into(), req[key].clone());
                }
            }
        }
        _ => return Err(REFUSED),
    }

    Ok(Value::Object(out))
}

// One pump thread per bridge. Count base64 bytes before sealing, leaving room for
// chat on a 1 Mbit/s relay. A whole picture can exceed the budget on its own.
const VIDEO_BYTES_SEC: f64 = 84_000.;
const BURST: Duration = Duration::from_millis(180);

struct Video {
    paid: Instant,
    recovery: Option<Arc<()>>,
}

thread_local! {
    static VIDEO: RefCell<HashMap<String, Video>> = RefCell::default();
}

/// Skip a burst before it enters the ordered stream. After skipping even one H.264
/// frame, resume only at a keyframe. A screen that stopped moving needs one too.
pub(super) fn pass(stream: &super::link::Stream, frame: &Value) -> bool {
    let (Some(id), Some(n)) = (frame["sim"].as_str(), stream.bridge_n()) else {
        return true;
    };
    if frame["ev"] != "frame" {
        return true;
    }
    let now = Instant::now();
    VIDEO.with_borrow_mut(|views| {
        views.retain(|_, v| now.saturating_duration_since(v.paid) < Duration::from_secs(30));
        let v = views.entry(id.to_owned()).or_insert(Video {
            paid: now,
            recovery: None,
        });
        let whole = frame["key"] == true || frame["codec"] == "png";
        let waiting = v.recovery.is_some();
        if waiting && (now < v.paid || (!whole && now < v.paid + Duration::from_secs(2))) {
            return false;
        }
        if v.paid > now + BURST || (waiting && !whole) {
            let weak = Arc::downgrade(v.recovery.insert(Arc::new(())));
            // At most two requests a second even under continuous motion.
            v.paid = v.paid.max(now + Duration::from_millis(500));
            let when = v.paid;
            let id = id.to_string();
            // bridge::open reserves the high bit for a remote connection.
            // Never wait on a device helper under STATE.
            let conn = 1 << 63 | n;
            let _ = std::thread::Builder::new().spawn(move || {
                std::thread::sleep(when.saturating_duration_since(Instant::now()));
                if weak.upgrade().is_some() {
                    brigadier::sim::live::input(conn, &json!({"watch": id, "keyframe": true}));
                }
            });
            return false;
        }
        v.recovery = None;
        let bytes = frame["data"].as_str().map_or(0, str::len);
        v.paid = v.paid.max(now) + Duration::from_secs_f64(bytes as f64 / VIDEO_BYTES_SEC);
        true
    })
}
