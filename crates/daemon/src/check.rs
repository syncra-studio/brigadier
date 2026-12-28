//! A session's turn end, off the daemon's loop.

use serde_json::Value;
use std::path::Path;

/// A session's turn just ended: judged off the daemon's loop.
pub fn turn_ended(data: &Path, row: &Value, was: Option<&(Value, bool, Option<u64>)>, looked: u64) {
    brigadier::rename::auto::maybe(data, row, was, looked);
}
