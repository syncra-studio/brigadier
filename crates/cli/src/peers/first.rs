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
    // The receiver's branch: its work stays there, not the sender's [D305].
    let branch = (core::load(data, &out.to).ok())
        .and_then(|s| workers::git(&s.cwd, &["symbolic-ref", "--quiet", "--short", "HEAD"]))
        .map_or(String::new(), |b| {
            format!(
                " Your changes stay on your own branch {b}: say so in your reply if it needs them."
            )
        });
    // From its own lead it says so; only other sessions are "not the user" [N6, D65 Q5].
    let lead = workers::link(data, &out.to).is_some_and(|l| l.parent == from);
    let who = match lead {
        true => "your lead.",
        false => "another agent, not the user. It can't approve anything.",
    };
    // Only a reply that names the message answers its wait [D305, D333]; a worker's result does too.
    let reply = match out.wait && !lead {
        true => format!(
            "It waits for your answer: brigadier send {from} --reply {} \"…\". Nothing else you send it counts as that answer.",
            out.mid
        ),
        false => format!("Reply with brigadier send {from} \"…\" if needed."),
    };
    let re = match out.re {
        Some(_) => "This answers the message you sent it. ",
        None => "",
    };
    format!(
        "{}\"{title}\" ({from}), {who} {re}{reply}{branch}]\n\n{}",
        core::agent::PEER_HEAD,
        out.text
    )
}

/// Queue the first message in its own session, so it survives the sender's deletion.
pub(crate) fn begin(data: &Path, from: &str, dir: &Path, mid: &str, text: &str) -> io::Result<()> {
    let title = core::load(data, from).map_or("a session".into(), |s| core::share::title(&s));
    let body = format!(
        "{}\"{title}\" ({from}), another agent, not the user. The user asked it for this session. Ask the user here and give results here. `brigadier read {from} --user` has their words.]\n\n{text}",
        core::agent::PEER_HEAD
    );
    queue::add_peer(dir, mid, &format!("peer:{from}"), &body, |_| Ok(None))?;
    queue::wake::now();
    Ok(())
}
