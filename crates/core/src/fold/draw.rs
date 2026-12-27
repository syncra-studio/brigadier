//! The newest drawing shown that asks something, since the user last wrote: it waits on them till
//! their answer to it is taken.

use crate::draw;
use serde_json::{Value, json};

/// In place of its answer's `cid`, while only its agent has looked at it: the turn's end shows it.
const HELD: &str = "held";

impl super::Fold {
    /// An image its agent makes, as its last item says.
    pub(super) fn imaged(&mut self, item: &Value) {
        let image = json!({"id": item["id"], "progress": item["progress"], "attachment": item["attachment"],
            "name": item["name"], "prompt": item["prompt"], "error": item["error"]});
        match self.images.iter_mut().find(|i| i["id"] == item["id"]) {
            Some(was) => *was = image,
            None => self.images.push(image),
        }
    }

    /// An item's kind as its status takes it: a drawing in a reply counts as its words, which its
    /// `text` has. Whole, one that asks waits on the user, till they answer.
    pub(super) fn wrote<'a>(&mut self, item: &'a Value) -> &'a str {
        match item["kind"].as_str().unwrap_or("") {
            "draw_delta" => "text_delta",
            "draw_page" => {
                let id = item["id"].as_str().unwrap_or("");
                let answered = (self.drawing.as_ref())
                    .is_some_and(|(d, cid)| d == id && !cid.is_empty() && cid != HELD);
                let runs = self.turn.as_ref().is_some_and(|t| !t.held && !t.stopping);
                if item["ask"] == true && item["error"].is_null() && runs && !answered {
                    self.drawing = Some((id.into(), String::new()));
                }
                "text"
            }
            kind => kind,
        }
    }

    pub(super) fn drew(&mut self, item: &Value) {
        let Some(id) = item["id"].as_str() else {
            return;
        };
        let turn = self.turn.as_ref().filter(|t| !t.held && !t.stopping);
        match item["phase"].as_str() {
            Some(phase @ ("show" | "held")) if item["ask"] == true => {
                if turn.is_some_and(|t| item["turn"] == t.id.as_str()) {
                    let cid = if phase == HELD { HELD } else { "" };
                    self.drawing = Some((id.into(), cid.into()));
                }
            }
            Some("failed") => self.drawing = self.drawing.take().filter(|(d, _)| d != id),
            _ => {}
        }
    }

    /// The user wrote: only an answer to a drawing keeps the newest, its own `cid` on it.
    pub(super) fn drawing_heard(&mut self, item: &Value) {
        let answered = draw::target(&item["parts"][draw::KEY]);
        self.drawing = self.drawing.take().filter(|_| answered.is_some());
        if let Some((id, cid)) = &mut self.drawing
            && answered == Some(id)
        {
            *cid = item["cid"].as_str().unwrap_or("").into();
        }
    }

    /// A turn ended before its agent took it: an answer it carried is taken back, as on its row.
    /// A drawing its agent only looked at shows now, so it waits too.
    pub(super) fn drawing_unheard(&mut self, turn: &super::Turn) {
        if let Some((_, cid)) = &mut self.drawing
            && (cid == HELD || turn.delivered.is_none() && turn.cid.as_ref() == Some(cid))
        {
            cid.clear();
        }
    }

    /// Whether the newest drawing waits on the user: not answered, or its agent never took it.
    pub(crate) fn open_drawing(&self) -> bool {
        (self.drawing.as_ref()).is_some_and(|(_, cid)| cid.is_empty() || self.answer_refused(cid))
    }

    /// Whether its agent never took the answer `cid`; one sent again inside another input (`as`) was.
    pub(crate) fn answer_refused(&self, cid: &str) -> bool {
        (self.replies.get(cid)).is_some_and(|r| !r["error"].is_null() && !r["as"].is_string())
    }
}
