use super::takeover::{pause, set_paused, still_using};
use super::{
    LAST, NATIVE, SIZING, WATCHES, helper, holder, lag, lock, looks, push, reshared, resized,
    shared, side,
};
use crate::sim::warm;
use serde_json::{Value, json};

/// `{"op": "sim_input", "watch", "press" | "key" | "text" | "button" | "paused" | "keyframe"}`; `paused: true` is Take over, from this connection's view.
pub fn input(conn: u64, req: &Value) -> Value {
    let id = req["watch"].as_str().unwrap_or("");
    let (data, udid, target, stream, full, looking) =
        match lock(&WATCHES).get_or_insert_default().get(id) {
            Some(w) if w.conn == conn => (
                w.data.clone(),
                w.udid.clone(),
                w.target.clone(),
                w.stream.clone(),
                w.full.clone(),
                looks(w),
            ),
            _ => return json!({"ok": false, "error": "not_watching"}),
        };
    // A chat looking on while another chat's agent works: only its own view's size, sight and frames.
    if looking
        && ["wanted", "side", "keyframe"]
            .iter()
            .all(|k| req.get(k).is_none())
    {
        return json!({"ok": false, "looking": true, "error": holder::LOOKING});
    }
    if let Some(paused) = req["paused"].as_bool() {
        if paused {
            warm::theirs(&data, &udid);
        }
        set_paused(&udid, paused);
        return json!({"ok": true});
    }
    // A native view out of sight or back: the helper hands its port the screen only while it's seen.
    if let Some(wanted) = req["wanted"].as_bool() {
        let _sizing = lock(&SIZING);
        let post = {
            let mut all = lock(&WATCHES);
            let map = all.get_or_insert_default();
            let had = shared(map, &stream);
            if let Some(w) = map.get_mut(id) {
                w.wanted = wanted;
            }
            reshared(map, &stream, &had)
        };
        return match post.map(helper::post) {
            Some(Err(e)) => json!({"ok": false, "error": e}),
            _ => json!({"ok": true}),
        };
    }
    // The view shows another size: its stream's is the largest any of its views shows.
    if let Some(s) = req.get("side") {
        let _sizing = lock(&SIZING);
        let post = {
            let mut all = lock(&WATCHES);
            let map = all.get_or_insert_default();
            let was = side(map, &stream);
            if let Some(w) = map.get_mut(id) {
                w.side = s.as_u64().map(|n| n as u32);
            }
            resized(map, &stream, was)
        };
        return match post.map(helper::post) {
            Some(Err(e)) => json!({"ok": false, "error": e}),
            _ => json!({"ok": true}),
        };
    }
    // The owner's first touch, key or button while an agent holds the device is the take-over.
    let (b, key) = (
        &req["button"],
        req.get("key").is_some() || req["text"].is_string(),
    );
    // Two fingers (Option-drag) as one: a finger down is the take-over.
    let two = (req["touches"].as_array().into_iter().flatten()).any(|p| p["down"] == true);
    let owners =
        req["press"]["phase"] == "down" || key || two || (b.is_object() && b["phase"] != "up");
    if owners {
        warm::theirs(&data, &udid);
    }
    if owners && holder::driven(&udid) {
        pause(&udid);
    } else if req["keyframe"] != true {
        still_using(&udid);
    }
    let input = [("press", &req["press"]), ("button", b)]
        .into_iter()
        .find(|(_, v)| v.is_object());
    let mut call = target;
    call["full"] = full;
    if let Some((op, v)) = input {
        call["op"] = op.into();
        for k in ["phase", "x", "y", "edge", "name", "page", "usage", "hold"] {
            call[k] = v[k].clone();
        }
        // A body button's down is kept as its release, till its up.
        if op == "button" && v["phase"].is_string() {
            let (name, mut up) = (
                v["name"].as_str().unwrap_or_default().to_string(),
                call.clone(),
            );
            up["phase"] = "up".into();
            if let Some(w) = lock(&WATCHES).get_or_insert_default().get_mut(id) {
                match v["phase"] == "down" {
                    true => w.held.insert(name, up),
                    false => w.held.remove(&name),
                };
            }
        }
    } else if let Some(k) = req.get("key") {
        call["op"] = "key".into();
        call["key"] = k["key"].clone();
        call["mods"] = k["mods"].clone();
    } else if let Some(t) = req["text"].as_str() {
        // Typed text, as the Mac's keyboard made it (dead keys, input methods, emoji): the helper types or pastes it.
        call["op"] = "keys".into();
        call["text"] = t.into();
    } else if let Some(t) = req.get("touches") {
        call["op"] = "touches".into();
        call["points"] = t.clone();
        // Down, both fingers' lift is kept as a body button's release is, till they lift.
        let mut up = call.clone();
        for p in up["points"].as_array_mut().into_iter().flatten() {
            p["down"] = false.into();
        }
        if let Some(w) = lock(&WATCHES).get_or_insert_default().get_mut(id) {
            match two {
                true => w.held.insert("two fingers".into(), up),
                false => w.held.remove("two fingers"),
            };
        }
    } else if req["keyframe"] == true {
        // A decoder that missed the stream's first key frame, or lost its place, asks for another.
        // A PNG stream's last frame is whole: this view alone gets it again, as a native view its size.
        let native =
            (lock(&WATCHES).get_or_insert_default().get(id)).is_some_and(|w| w.native.is_some());
        let last = lock(if native { &NATIVE } else { &LAST })
            .get_or_insert_default()
            .get(&stream)
            .cloned();
        if let Some(frame) = last {
            if let Some(w) = lock(&WATCHES).get_or_insert_default().get_mut(id) {
                if native {
                    push(w, id, frame);
                } else {
                    lag::push(w, id, frame);
                }
            }
            return json!({"ok": true});
        }
        call["op"] = "keyframe".into();
        call["watch"] = stream.into();
    } else {
        return json!({"ok": false, "error": "no input"});
    }
    // Any of the owner's input, phase or not: the helper marks the device before queueing it, so an
    // agent's gesture running on the queue lifts at its next step.
    if call["op"] != "keyframe" {
        call["owner"] = true.into();
        call["view"] = id.into();
        call["confirm"] = (req["confirm"] == true).into();
    }
    match helper::post(call) {
        Ok(()) => json!({"ok": true}),
        Err(e) => json!({"ok": false, "error": e}),
    }
}
