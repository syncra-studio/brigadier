//! The steers a gone child never confirmed, given back with what recovers its turn [D66].

use super::{Call, Running};
use crate::fold::Fold;
use crate::message::Message;
use crate::{Ready, adapters, as_run};
use serde_json::{Value, json};

/// Steers a child that's gone never confirmed [D66], each settled by its agent's own record: taken,
/// or with no proof it was, its words going with the recovery, once.
#[derive(Default)]
pub(super) struct Back {
    pub(super) words: Vec<String>,
    pub(super) ids: Vec<String>,
    /// Each one's images, by path, which go with its words.
    pub(super) images: Vec<Value>,
    pub(super) taken: Vec<String>,
}

impl Back {
    /// Once the recovery went, those it carries are settled as gone with it.
    pub(super) fn settle(&self, call: Call, cid: &str, reply: &mut Value) {
        let went = super::went(reply);
        for id in self.ids.iter().filter(|_| went) {
            let note = json!({"event": "confirmed", "cid": id, "how": "resent", "as": cid, "error": "unconfirmed"});
            if let Err(e) = call(json!({"op": "note", "data": note})) {
                reply["error"] = e.to_string().into();
            }
        }
        // Logged, its input settles them whatever its send says: their records wait on it.
        if !self.ids.is_empty() {
            reply["resent"] = json!(self.ids);
        }
        if !self.taken.is_empty() {
            reply["taken"] = json!(self.taken);
        }
    }
}

/// Whether steer `input` went to a child that's gone: a live child may take its own yet, but
/// never one written to the child before it [D66].
pub(super) fn gone(f: &Fold, child: Running, input: &Value) -> bool {
    let live = f.child.as_ref().filter(|c| child.is_some() && !c.exited);
    input["steer"] == true
        && live.is_none_or(|c| !input["child"].is_null() && input["child"] != c.start_us)
}

pub(super) fn unconfirmed(
    spec: &Ready,
    f: &Fold,
    child: Running,
    call: Call,
) -> Result<Back, Value> {
    let mut back = Back::default();
    // In the order they came, so one sender's go again in its order [D67].
    let mut steers: Vec<_> = (f.acking.iter())
        .filter(|(_, i)| gone(f, child, i))
        .collect();
    steers.sort_by_key(|(_, i)| i["n"].as_u64());
    for (cid, input) in steers {
        let backend = input["backend"].as_str().unwrap_or(&f.backend);
        let Some(a) = adapters::get(backend) else {
            continue;
        };
        let run = as_run(spec, f, backend, None);
        let resume = f.resume.get(backend);
        let took = resume.is_some_and(|id| a.accepted(&run, id, cid));
        // A worker's question goes again from its own record, once this one is settled as unread.
        let asks = (input["origin"].as_str()).is_some_and(|o| o.starts_with("result:asks:"));
        // An ask to hand over is over with the agent it went to.
        if took || asks || cid.starts_with(crate::rebirth::ASK) {
            let note = match took {
                true => json!({"event": "confirmed", "cid": cid, "how": "accepted"}),
                false => json!({"event": "confirmed", "cid": cid, "error": "unconfirmed"}),
            };
            call(json!({"op": "note", "data": note}))
                .map_err(|e| json!({"ok": false, "error": e.to_string()}))?;
            if took {
                back.taken.push(cid.clone());
            }
            continue;
        }
        let sent = crate::message::sent(&spec.dir);
        let images = (crate::message::ids(&input["parts"]).into_iter())
            .filter_map(|id| crate::message::file_in(&sent, &id))
            .filter(|p| crate::message::is_image(p))
            .map(|p| p.display().to_string());
        back.images.push(images.collect());
        let text = input["text"].as_str().unwrap_or("");
        // A drawing's answer, a reply's quote and a page pick go in the words their agent reads, never the thread's alone.
        let parts = &input["parts"]["parts"];
        let quotes = (parts.as_array().into_iter().flatten())
            .any(|p| p["kind"] == "quote" || p["kind"] == "pick");
        back.words
            .push(match quotes || crate::answer::is(&input["parts"]) {
                true => crate::message::again(spec, text, &input["parts"]).agent,
                false => text.into(),
            });
        back.ids.push(cid.clone());
    }
    Ok(back)
}

/// `msg` with the steers it carries already and those `back` gives back now, in the order they
/// came, ahead of its own words; its input keeps them all, so a resend of it carries them again.
pub(super) fn carry(msg: &mut Message, back: &Back) {
    let had = msg.parts["back"].as_array().cloned().unwrap_or_default();
    let now = (back.ids.iter().zip(&back.words).zip(&back.images))
        .map(|((c, t), i)| json!({"cid": c, "text": t, "images": i}));
    let all: Vec<Value> = had.into_iter().chain(now).collect();
    if all.is_empty() {
        return;
    }
    let words = all.iter().filter_map(|c| c["text"].as_str());
    let own = [msg.agent.as_str()].into_iter().filter(|t| !t.is_empty());
    msg.agent = words.chain(own).collect::<Vec<_>>().join("\n\n");
    let images = all
        .iter()
        .flat_map(|c| c["images"].as_array().into_iter().flatten());
    msg.images.extend(
        images
            .filter_map(Value::as_str)
            .map(std::path::PathBuf::from),
    );
    if !msg.parts.is_object() {
        msg.parts = json!({});
    }
    msg.parts["back"] = all.into();
}
