//! The device's own buttons, two fingers, and its conditions (sim set's, crates/cli/src/sim/control/set.rs),
//! on the emulator's gRPC, as Android Studio's Extended Controls send them. Each answers what the
//! emulator reads back after it, where it can.

use crate::input::send;
use crate::pb::{self, image_format::ImgFormat};
use crate::pb::{phone_call::Operation, physical_model_value::PhysicalType};
use crate::pb::{posture::PostureValue, sensor_value::SensorType};
use crate::{Emu, TURNED, lock, words};
use serde_json::{Value, json};
use std::time::Duration;

pub(crate) const OPS: [&str; 11] = [
    "picture",
    "gps",
    "fingers",
    "touches",
    "fingerprint",
    "battery",
    "phone",
    "sms",
    "sensor",
    "posture",
    "resize",
];

/// An agent's fingers: ids no owner's finger has, so a gesture never lifts theirs.
const FINGERS: [i32; 2] = [8, 9];

fn ms(n: u64) -> tokio::time::Sleep {
    tokio::time::sleep(Duration::from_millis(n))
}

pub(crate) async fn op(e: &Emu, op: &str, req: &Value) -> Result<Value, String> {
    let mut c = e.client.clone();
    match op {
        "button" => shake(e).await,
        "fingers" => fingers(e, req).await,
        // The owner's two fingers (the view's Option-drag): 0–1 of the screen, on the live stream.
        "touches" => {
            let size = *lock(&e.view);
            let touches = (req["points"].as_array().into_iter().flatten())
                .map(|p| {
                    let at = |k: &str, n: f64| p[k].as_f64().unwrap_or(0.0).clamp(0.0, 1.0) * n;
                    finger(
                        p["id"].as_i64().unwrap_or(0) as i32,
                        at("x", size.0),
                        at("y", size.1),
                        p["down"] != false,
                    )
                })
                .collect();
            let ev = pb::TouchEvent {
                touches,
                display: 0,
            };
            send(e, pb::input_event::Type::TouchEvent(ev), true).await?;
            Ok(json!({}))
        }
        // A finger on the sensor, then off: the enrolled finger's id matches, another's doesn't.
        "fingerprint" => {
            let id = req["touch"].as_i64().unwrap_or(1) as i32;
            for touching in [true, false] {
                let f = pb::Fingerprint {
                    is_touching: touching,
                    touch_id: id,
                };
                c.send_fingerprint(f).await.map_err(words)?;
                ms(300).await;
            }
            Ok(json!({}))
        }
        "battery" => {
            let mut b = c.get_battery(()).await.map_err(words)?.into_inner();
            if let Some(level) = req["level"].as_i64() {
                b.charge_level = level.clamp(0, 100) as i32;
            }
            if let Some(on) = req["charging"].as_bool() {
                use pb::battery_state::{BatteryCharger, BatteryStatus};
                b.charger = if on {
                    BatteryCharger::Ac
                } else {
                    BatteryCharger::None
                } as i32;
                b.status = if on {
                    BatteryStatus::Charging
                } else {
                    BatteryStatus::Discharging
                } as i32;
            }
            c.set_battery(b).await.map_err(words)?;
            let b = c.get_battery(()).await.map_err(words)?.into_inner();
            Ok(json!({"level": b.charge_level, "status": b.status().as_str_name()}))
        }
        // A hangup with no call is a successful call answering InvalidAction: its words go back.
        "phone" | "sms" => {
            let got = match op {
                "sms" => {
                    let m = pb::SmsMessage {
                        src_address: str(req, "from"),
                        text: str(req, "text"),
                    };
                    c.send_sms(m).await
                }
                _ => {
                    let operation = match req["action"].as_str() {
                        Some("hangup") => Operation::DisconnectCall,
                        _ => Operation::InitCall,
                    };
                    c.send_phone(pb::PhoneCall {
                        operation: operation as i32,
                        number: str(req, "number"),
                    })
                    .await
                }
            };
            let r = got.map_err(words)?.into_inner();
            Ok(json!({"response": r.response().as_str_name()}))
        }
        "sensor" => {
            let name = req["sensor"]
                .as_str()
                .unwrap_or("")
                .to_uppercase()
                .replace('-', "_");
            let target = SensorType::from_str_name(&name).ok_or(format!(
                "No sensor {}: acceleration, gyroscope, magnetic-field, orientation, temperature, proximity, light, pressure, humidity, heading.",
                req["sensor"].as_str().unwrap_or("")
            ))?;
            let data: Option<Vec<f32>> = (req["value"].as_array().into_iter().flatten())
                .map(|v| v.as_f64().map(|v| v as f32))
                .collect();
            let data = data.ok_or("Not sent: each sensor value is a number.")?;
            // As many values as the sensor has, before any write: three for acceleration, one for light.
            let has = read_sensor(e, target).await?.len();
            if has > 0 && data.len() != has {
                return Err(format!(
                    "Not sent: the {} sensor takes {has} value{}, not {}.",
                    req["sensor"].as_str().unwrap_or(""),
                    if has == 1 { "" } else { "s" },
                    data.len()
                ));
            }
            sensor(e, target, data.clone()).await?;
            // The write is queued on the emulator's looper: read till it shows, up to 1 s.
            let mut now = vec![];
            for _ in 0..20 {
                now = read_sensor(e, target).await?;
                if now.len() >= data.len()
                    && data.iter().zip(&now).all(|(a, b)| (a - b).abs() < 0.01)
                {
                    break;
                }
                ms(50).await;
            }
            Ok(json!({"value": now}))
        }
        // The hinge to its angle, then the posture; a phone has neither. The screen's size goes with it.
        "posture" => {
            let (posture, angle) = match req["posture"].as_str() {
                Some("closed") => (PostureValue::PostureClosed, 0.0),
                Some("half") => (PostureValue::PostureHalfOpened, 90.0),
                _ => (PostureValue::PostureOpened, 180.0),
            };
            let folds = |s: tonic::Status| match s.code() {
                tonic::Code::FailedPrecondition => "this device doesn't fold.".to_string(),
                _ => words(s),
            };
            physical(e, PhysicalType::HingeAngle0, vec![angle])
                .await
                .map_err(folds)?;
            c.set_posture(pb::Posture {
                value: posture as i32,
            })
            .await
            .map_err(folds)?;
            ms(500).await;
            resize(e).await
        }
        "resize" => resize(e).await,
        // What the emulator's GPS reports now.
        "gps" => {
            let g = c.get_gps(()).await.map_err(words)?.into_inner();
            Ok(json!({"lat": g.latitude, "lon": g.longitude}))
        }
        "picture" => picture(e).await,
        other => Err(format!("No helper op `{other}`.")),
    }
}

fn str(req: &Value, k: &str) -> String {
    req[k].as_str().unwrap_or("").into()
}

fn finger(id: i32, x: f64, y: f64, down: bool) -> pb::Touch {
    pb::Touch {
        x: x as i32,
        y: y as i32,
        identifier: id,
        pressure: i32::from(down),
        expiration: pb::touch::EventExpiration::NeverExpire as i32,
        ..Default::default()
    }
}

async fn sensor(e: &Emu, target: SensorType, data: Vec<f32>) -> Result<(), String> {
    let v = pb::SensorValue {
        target: target as i32,
        value: Some(pb::ParameterValue { data }),
        ..Default::default()
    };
    e.client
        .clone()
        .set_sensor(v)
        .await
        .map(drop)
        .map_err(words)
}

async fn physical(e: &Emu, target: PhysicalType, data: Vec<f32>) -> Result<(), tonic::Status> {
    let v = pb::PhysicalModelValue {
        target: target as i32,
        value: Some(pb::ParameterValue { data }),
        ..Default::default()
    };
    e.client.clone().set_physical_model(v).await.map(drop)
}

/// Six jolts sideways, then the physical model again: a set sensor value sticks, and the device's
/// auto-rotate with it. Answers the most the accelerometer read and what it reads at rest.
async fn shake(e: &Emu) -> Result<Value, String> {
    // The rotation as the emulator has it now (it may have turned before this helper came), put
    // back after; this helper's own turns if it doesn't read.
    let was = e
        .client
        .clone()
        .get_physical_model(pb::PhysicalModelValue {
            target: PhysicalType::Rotation as i32,
            ..Default::default()
        })
        .await
        .ok()
        .and_then(|v| v.into_inner().value.map(|v| v.data))
        .filter(|v| v.len() == 3)
        .unwrap_or_else(|| vec![0.0, 0.0, 90.0 * *lock(&e.turns) as f32]);
    // The accelerometer before: a value set on it (sim set sensor) is put back after.
    let held = read_sensor(e, SensorType::Acceleration).await?;
    let mut most = 0f32;
    for i in 0..6 {
        let x = if i % 2 == 0 { 25.0 } else { -25.0 };
        sensor(e, SensorType::Acceleration, vec![x, 9.8, 0.0]).await?;
        // Queued on the emulator's looper: read till it shows, up to 300 ms.
        for _ in 0..6 {
            let read = read_sensor(e, SensorType::Acceleration).await?;
            let x_now = read.first().map_or(0.0, |x| x.abs());
            most = most.max(x_now);
            if x_now >= 24.0 {
                break;
            }
            ms(50).await;
        }
        ms(80).await;
    }
    physical(e, PhysicalType::Rotation, was)
        .await
        .map_err(words)?;
    ms(100).await;
    let mut rest = read_sensor(e, SensorType::Acceleration).await?;
    // At rest the device reads its gravity; one that read otherwise before had a value set.
    let apart = |a: &[f32], b: &[f32]| {
        a.len() != b.len() || a.iter().zip(b).any(|(a, b)| (a - b).abs() > 0.05)
    };
    if apart(&held, &rest) {
        sensor(e, SensorType::Acceleration, held.clone()).await?;
        for _ in 0..10 {
            rest = read_sensor(e, SensorType::Acceleration).await?;
            if !apart(&held, &rest) {
                break;
            }
            ms(50).await;
        }
    }
    Ok(json!({"most": most, "rest": rest}))
}

async fn read_sensor(e: &Emu, target: SensorType) -> Result<Vec<f32>, String> {
    let got = e
        .client
        .clone()
        .get_sensor(pb::SensorValue {
            target: target as i32,
            ..Default::default()
        })
        .await;
    Ok(got
        .map_err(words)?
        .into_inner()
        .value
        .map(|v| v.data)
        .unwrap_or_default())
}

const UNSURE: &str = "Not sent: the screen is turned, and which way isn't known here: turn it upright, or try again once it has settled.";

/// Points as the agent read the screen, in the emulator's pixels; refused on a screen turned from
/// the panel's frame, which the emulator's touches are in.
pub(crate) fn pixels(e: &Emu, req: &Value, points: &Value) -> Result<Vec<(i32, i32)>, String> {
    let size = *lock(&e.size);
    let (w, h) = (
        req["screen"][0].as_f64().unwrap_or(size.0),
        req["screen"][1].as_f64().unwrap_or(size.1),
    );
    if (w > h) != (size.0 > size.1) {
        return Err(TURNED.into());
    }
    Ok((points.as_array().into_iter().flatten())
        .map(|p| {
            let v = |i: usize, n: f64, of: f64| {
                (p[i].as_f64().unwrap_or(0.0) * n / of).clamp(0.0, n) as i32
            };
            (v(0, size.0, w), v(1, size.1, h))
        })
        .collect())
}

/// The agent's points, read on the screen as the guest shows it turned `turns` quarters to the
/// left, in the panel's own pixels, which the emulator's touches are in.
fn panel(e: &Emu, req: &Value, points: &Value, turns: i64) -> Vec<(i32, i32)> {
    let (nw, nh) = *lock(&e.size);
    let (dw, dh) = if turns % 2 == 1 { (nh, nw) } else { (nw, nh) };
    let (w, h) = (
        req["screen"][0].as_f64().unwrap_or(dw),
        req["screen"][1].as_f64().unwrap_or(dh),
    );
    (points.as_array().into_iter().flatten())
        .map(|p| {
            let x = (p[0].as_f64().unwrap_or(0.0) * dw / w).clamp(0.0, dw - 1.0);
            let y = (p[1].as_f64().unwrap_or(0.0) * dh / h).clamp(0.0, dh - 1.0);
            let (px, py) = match turns {
                1 => (nw - 1.0 - y, x),
                2 => (nw - 1.0 - x, nh - 1.0 - y),
                3 => (y, nh - 1.0 - x),
                _ => (x, y),
            };
            (px as i32, py as i32)
        })
        .collect()
}

/// An agent's two fingers along their paths over `ms`, as one touch event a step.
async fn fingers(e: &Emu, req: &Value) -> Result<Value, String> {
    // The guest's own turn (`dumpsys window`'s mRotation, droid.rs), else the emulator's when the
    // screen's shape agrees: the guest keeps its last turn where the app won't go upside down.
    let (nw, nh) = *lock(&e.size);
    let (w, h) = (req["screen"][0].as_f64(), req["screen"][1].as_f64());
    let across = w.zip(h).is_some_and(|(w, h)| (w > h) != (nw > nh));
    let turns = match req["rotation"].as_i64() {
        Some(t) if (t % 2 == 1) == across => t,
        Some(_) => return Err(UNSURE.into()),
        None => match (across, rotation(e).await?) {
            (false, 0) => 0,
            (true, r) if r % 2 == 1 => r.into(),
            _ => return Err(UNSURE.into()),
        },
    };
    let paths: Vec<_> = (req["paths"].as_array().into_iter().flatten())
        .map(|p| panel(e, req, p, turns))
        .collect();
    let [a, b] = &paths[..] else {
        return Err("Not sent: two paths, one a finger.".into());
    };
    let steps = a.len().min(b.len());
    if steps < 2 {
        return Err("Not sent: each finger needs a path.".into());
    }
    let step = req["ms"].as_f64().unwrap_or(400.0) as u64 / (steps as u64 - 1);
    for i in 0..steps {
        // The owner's input came after this gesture did: both fingers up, and theirs goes next.
        if crate::input::taken(req) {
            if i > 0 {
                lift(e, a[i - 1], b[i - 1]).await?;
            }
            return Err(format!(
                "Stopped: the owner took the device over, so the fingers lifted at step {i} of {steps}."
            ));
        }
        let touches = vec![
            finger(FINGERS[0], a[i].0.into(), a[i].1.into(), true),
            finger(FINGERS[1], b[i].0.into(), b[i].1.into(), true),
        ];
        let sent = send(
            e,
            pb::input_event::Type::TouchEvent(pb::TouchEvent {
                touches,
                display: 0,
            }),
            false,
        )
        .await;
        if let Err(err) = sent {
            let _ = lift(e, a[i], b[i]).await;
            return Err(if i > 0 {
                crate::input::partly(err)
            } else {
                err
            });
        }
        ms(step).await;
    }
    lift(e, a[steps - 1], b[steps - 1])
        .await
        .map_err(crate::input::partly)?;
    Ok(json!({}))
}

/// Both fingers up, tried twice: a finger left down would hold every later touch.
async fn lift(e: &Emu, a: (i32, i32), b: (i32, i32)) -> Result<(), String> {
    let touches = vec![
        finger(FINGERS[0], a.0.into(), a.1.into(), false),
        finger(FINGERS[1], b.0.into(), b.1.into(), false),
    ];
    let ev = || {
        pb::input_event::Type::TouchEvent(pb::TouchEvent {
            touches: touches.clone(),
            display: 0,
        })
    };
    if send(e, ev(), false).await.is_ok() {
        return Ok(());
    }
    ms(100).await;
    send(e, ev(), false)
        .await
        .map_err(|err| format!("{err}; the two fingers may still be down"))
}

/// The emulator's screen's turns from its natural frame, 0 to 3, as its pictures say.
async fn rotation(e: &Emu) -> Result<i32, String> {
    let f = pb::ImageFormat {
        format: ImgFormat::Rgb888 as i32,
        width: 8,
        ..Default::default()
    };
    let img = e
        .client
        .clone()
        .get_screenshot(f)
        .await
        .map_err(words)?
        .into_inner();
    Ok(img
        .format
        .and_then(|f| f.rotation)
        .map_or(0, |r| r.rotation))
}

/// `picture`: the screen at a quarter of its width, coarsened, as a hash: a gesture's proof is
/// another one once the screen settled (crates/cli/src/sim/act/fingers.rs).
async fn picture(e: &Emu) -> Result<Value, String> {
    use std::hash::{Hash, Hasher};
    let width = (lock(&e.view).0 / 4.0) as u32;
    let f = pb::ImageFormat {
        format: ImgFormat::Rgb888 as i32,
        width,
        ..Default::default()
    };
    let img = e
        .client
        .clone()
        .get_screenshot(f)
        .await
        .map_err(words)?
        .into_inner();
    let mut h = std::collections::hash_map::DefaultHasher::new();
    img.image
        .iter()
        .map(|b| b >> 4)
        .collect::<Vec<u8>>()
        .hash(&mut h);
    Ok(json!({"picture": format!("{:016x}", h.finish())}))
}

/// The size the pictures show in the natural frame, read from one now: a foldable's folded is part of
/// its panel. The agent's touches stay in the panel's pixels, as the guest's screen reads them.
pub(crate) async fn resize(e: &Emu) -> Result<Value, String> {
    let f = pb::ImageFormat {
        format: ImgFormat::Rgb888 as i32,
        ..Default::default()
    };
    let img = e
        .client
        .clone()
        .get_screenshot(f)
        .await
        .map_err(words)?
        .into_inner();
    let f = img.format.unwrap_or_default();
    let turned = f.rotation.is_some_and(|r| r.rotation % 2 == 1);
    let (w, h) = (f.width as f64, f.height as f64);
    let size = if turned { (h, w) } else { (w, h) };
    if size.0 > 0.0 && size.1 > 0.0 {
        *lock(&e.view) = size;
    }
    Ok(json!({"w": size.0, "h": size.1}))
}
