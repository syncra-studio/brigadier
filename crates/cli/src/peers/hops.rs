//! How far a chain of messages between sessions has come [D2034].

use super::{In, all};
use crate::workers;
use brigadier_core as core;
use brigadier_frames::log;
use std::path::Path;

/// Older hops than this aren't part of a tight autonomous loop: normal multi-hour work resets.
const HOP_WINDOW_MS: u64 = 15 * 60_000;

/// The hop a session's turn carries: the most of what started or joined it, from another session
/// or a worker's result; a turn the user started, spoke into, or answered since is 0, and messages
/// older than `HOP_WINDOW_MS` don't carry an old chain across hours of normal work.
pub(crate) fn hop_of(data: &Path, id: &str, turn: &str) -> u64 {
    let heard = core::fold(&core::session_dir(data, id), true).map_or(0, |f| f.fold.heard);
    hop_of_at(data, id, turn, heard)
}

pub(super) fn hop_of_at(data: &Path, id: &str, turn: &str, heard: u64) -> u64 {
    let now = log::now_ms();
    let live = |at: u64| at >= heard && now.saturating_sub(at) <= HOP_WINDOW_MS;
    let ins = all::<In>(data, id, "in").into_iter();
    let joined = ins.filter(|i| (i.mid == turn || i.turn.as_deref() == Some(turn)) && live(i.at));
    let result = workers::result_hop(data, id, turn)
        .filter(|&(_, at)| live(at))
        .map_or(0, |(h, _)| h);
    joined.map(|i| i.hop).max().unwrap_or(0).max(result)
}
