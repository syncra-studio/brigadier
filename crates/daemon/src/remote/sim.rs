//! Simulator and emulator streaming + controls for paired phones (device.ts wire).
use super::allow::{Ctx, Fail, REFUSED};
use serde_json::{Map, Value};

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
        // Use here: the phone's chat takes the device's lease while no agent drives it (live.rs `lease`).
        "sim_lease" => {
            check_device(req, &mut out, true)?;
            let session = req["session"].as_str().ok_or(REFUSED)?;
            cx.visible(session)?;
            out.insert("session".into(), session.into());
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
