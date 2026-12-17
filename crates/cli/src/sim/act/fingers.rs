//! `pinch` and `twist`: two fingers about a point, the centre by default. Done when the content
//! changed: the helper's picture of the screen from before the fingers differs from the settled
//! screen's (a touch's passing ripple isn't a change), or an element moved, as swipe's.

use super::{moved, screen};
use crate::sim::screen::{OWNER, Screen};
use crate::sim::simctl::Device;
use crate::sim::verbs::Words;
use crate::sim::{droid, helper};
use serde_json::json;
use std::f64::consts::PI;
use std::path::Path;
use std::thread;
use std::time::Duration;

pub(super) fn gesture(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    w: &Words,
    before: Screen,
) -> Result<String, String> {
    let (sw, sh) = before.size;
    let at = match w.get("--at") {
        Some(p) => p
            .split_once(',')
            .and_then(|(x, y)| Some((x.trim().parse().ok()?, y.trim().parse().ok()?)))
            .ok_or("Not sent: --at takes x,y.")?,
        None => (sw / 2.0, sh / 2.0),
    };
    let arg = w.rest.first().copied().unwrap_or("");
    // Fingers a third of the shorter side apart at most, never closer than 4% of it.
    let r = 0.3 * sw.min(sh);
    let least = 0.04 * sw.min(sh);
    // Each finger's distance from the point and its angle, at the start and the end.
    let ((r0, r1), (a0, a1), what) = match w.verb {
        "pinch" => {
            let scale = match arg {
                "in" => 0.5,
                "out" => 2.0,
                n => n
                    .parse::<f64>()
                    .ok()
                    .filter(|s| *s > 0.0 && s.is_finite())
                    .ok_or("Not sent: pinch in|out|<scale> (0.5 halves, 2 doubles) [--at x,y].")?,
            };
            let (r0, r1) = if scale >= 1.0 {
                (r / scale, r)
            } else {
                (r, r * scale)
            };
            (
                (r0.max(least), r1.max(least)),
                (0.0, 0.0),
                format!("pinched {arg}"),
            )
        }
        _ => {
            let deg: f64 = (arg.trim_end_matches('°').parse().ok())
                .filter(|d: &f64| d.is_finite())
                .ok_or("Not sent: twist <degrees> (positive turns clockwise) [--at x,y].")?;
            (
                (r * 0.6, r * 0.6),
                (0.0, deg * PI / 180.0),
                format!("twisted {deg}°"),
            )
        }
    };
    // Both fingers stay centred on the point: the pair shrinks to fit the screen about it, as a
    // clipped finger would move the centre. The fingers' reach each way over the arc asked for.
    let steps = 16;
    let (mut dx, mut dy) = (0.0f64, 0.0f64);
    for i in 0..=steps {
        let t = i as f64 / steps as f64;
        let (rad, ang) = (r0 + (r1 - r0) * t, a0 + (a1 - a0) * t);
        (dx, dy) = (dx.max(rad * ang.cos().abs()), dy.max(rad * ang.sin().abs()));
    }
    let fit = |room: f64, reach: f64| if reach > 0.0 { room / reach } else { f64::MAX };
    let k = fit(at.0.min(sw - 1.0 - at.0), dx)
        .min(fit(at.1.min(sh - 1.0 - at.1), dy))
        .min(1.0);
    let on = (0.0..sw).contains(&at.0) && (0.0..sh).contains(&at.1);
    if !on || k * r0.max(r1) < 2.0 * least {
        return Err(format!(
            "Not sent: {},{} is off the screen or too near its edge for two fingers about it.",
            at.0, at.1
        ));
    }
    let (r0, r1) = (r0 * k, r1 * k);
    // Fingers that don't move are a two-finger tap, which proves nothing of a zoom or a turn.
    if (r1 - r0).abs() < 1.0 && r0 * (a1 - a0).abs() < 1.0 {
        return Err(format!(
            "Not sent: {what} moves neither finger; give a scale other than 1 or an angle other than 0."
        ));
    }
    let path = |half: f64| -> Vec<[f64; 2]> {
        (0..=steps)
            .map(|i| {
                let t = i as f64 / steps as f64;
                let (rad, ang) = (r0 + (r1 - r0) * t, a0 + (a1 - a0) * t + half);
                [at.0 + rad * ang.cos(), at.1 + rad * ang.sin()]
            })
            .collect()
    };
    // The helper sleeps between steps on the device's queue: a long or broken --ms would hold it.
    let ms = match w.get("--ms") {
        None => 500.0,
        Some(m) => (m.parse::<f64>().ok())
            .filter(|ms| (0.0..=10_000.0).contains(ms))
            .ok_or("Not sent: --ms is 0 to 10000 milliseconds.")?,
    };
    let mut req = droid::target(data, d)?;
    let picture = |req: &serde_json::Value| {
        let mut req = req.clone();
        req["op"] = "picture".into();
        // The surface can come a moment after the arm registers for it: a few tries.
        (0..3).find_map(|i| {
            thread::sleep(Duration::from_millis(50 * i));
            let got = helper::call(data, here, req.clone(), Duration::from_secs(5)).ok()?;
            got["picture"].as_str().map(String::from)
        })
    };
    // Armed before the picture: on iOS the arm is what has the simulator fill the screen's surface.
    let armed = screen::arm(data, here, d);
    let was = picture(&req);
    req["op"] = "fingers".into();
    req["paths"] = json!([path(0.0), path(PI)]);
    req["ms"] = ms.into();
    req["screen"] = json!([sw, sh]);
    if d.android() {
        req["rotation"] = droid::rotation(d).into();
    }
    // Checked last, after the picture and the arming: the owner may have pressed meanwhile.
    if crate::sim::live::taken(&d.udid) {
        return Err("Stopped: the owner took this device over. Snapshot again once they press Resume agent: it waits for them.".into());
    }
    helper::call(
        data,
        here,
        req.clone(),
        Duration::from_millis(ms as u64 + 10_000),
    )?;
    let now = screen::settled(data, here, me, d, Duration::from_secs(3), armed, None);
    // A changed picture proves the fingers only if it holds still: a video or an animation changes
    // on its own, and a settle that timed out on frames was decided by the elements alone.
    let after = picture(&req);
    thread::sleep(Duration::from_millis(250));
    let drawn = after.is_some_and(|a| was.is_some_and(|w| a != w) && picture(&req) == Some(a));
    let changed = match screen::diff(&before, &now) {
        // The elements' diff: none moved says nothing of a picture (a map, a canvas).
        _ if before.unread.is_some() || now.unread.is_some() => String::new(),
        c if w.batch || c.starts_with("Nothing") => String::new(),
        c => c,
    };
    if now.owner {
        return Ok(format!("Sent: {what}, {OWNER}. {changed}"));
    }
    // A screen still moving proves nothing of the fingers.
    if !now.settled {
        return Ok(format!(
            "Sent: {what}, but the screen didn't settle in 3 s, so whether it took the fingers isn't known: snapshot to see."
        ));
    }
    let proof = match () {
        _ if drawn => Some("the content changed"),
        _ if moved(&before, &now) => Some("the content moved"),
        _ => None,
    };
    if let Some(sent) = now.blind(&what).filter(|_| proof.is_none()) {
        return Ok(sent);
    }
    Ok(match proof {
        Some(p) => format!("Done: {what}; {p}. {changed}"),
        None => format!(
            "Sent: {what}, and nothing on the screen changed, so whatever is there may not take two fingers."
        ),
    })
}
