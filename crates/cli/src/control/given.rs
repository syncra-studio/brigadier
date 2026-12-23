//! An answer's images and files, on their way with it.

use brigadier_core::message::answers::Answers;
use serde_json::{Value, json};

/// `req` with `control` and the answer's files, in the log beside its words.
pub(super) fn with(mut req: Value, control: &mut Value, given: &Answers) -> Value {
    if given.filed() {
        control["files"] = given.files.clone().into();
        req["parts"] = given.parts.clone();
    }
    req["control"] = control.clone();
    req
}

/// The answer's images, as a steer to what `asked`, just before it: no CLI's own answer carries one,
/// and an agent reads them straight after the answer that lets its turn go on. None, Null.
pub(super) fn beside(given: &Answers, asked: &Value) -> Value {
    if given.images.is_empty() {
        return Value::Null;
    }
    let text = given.beside(&asked["items"]);
    json!({"kind": "steer", "text": text, "images": given.images, "request": asked})
}
