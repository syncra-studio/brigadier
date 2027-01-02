//! What a message from another session opens with, and the first message of a session started for
//! the user (`brigadier new`): a peer's from its first word, never the user's.

use super::Out;
use crate::{queue, workers};
use brigadier_core as core;
use std::io;
use std::path::Path;

/// What the receiving agent reads first: who sent it, and that it isn't the user [D2034]
/// (proposed words). The receiver's thread shows the message without it.
pub(super) fn envelope(data: &Path, from: &str, out: &Out) -> String {
    let title = core::load(data, from).map_or("a session".into(), |s| core::share::title(&s));
    // From its own lead it says so; only other sessions are "not the user" [N6, D65 Q5].
    let lead = workers::link(data, &out.to).is_some_and(|l| l.parent == from);
    let who = match lead {
        true => "your lead",
        false => "another agent, not the user",
    };
    let re = match out.re {
        Some(_) => " Answers your message.",
        None => "",
    };
    // Only a reply that names the message answers its wait [D305, D333]; a worker's result does too.
    let reply = match out.wait && !lead {
        true => format!(
            "It waits for your answer, only by: brigadier send {from} --reply {} \"…\"",
            out.mid
        ),
        false => format!("To answer: brigadier send {from} \"…\""),
    };
    format!(
        "{}\"{title}\" ({from}), {who}.{re} {reply}]\n\n{}",
        core::agent::PEER_HEAD,
        out.text
    )
}

/// Queue the first message in its own session, so it survives the sender's deletion.
pub(crate) fn begin(data: &Path, from: &str, dir: &Path, mid: &str, text: &str) -> io::Result<()> {
    let title = core::load(data, from).map_or("a session".into(), |s| core::share::title(&s));
    let body = format!(
        "{}\"{title}\" ({from}), another agent, not the user. The user asked it for this session: answer them here. Their words: brigadier read {from} --user]\n\n{text}",
        core::agent::PEER_HEAD
    );
    queue::add_peer(dir, mid, &format!("peer:{from}"), &body, |_| Ok(None))?;
    queue::wake::now();
    Ok(())
}
