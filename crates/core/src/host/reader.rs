//! What GitLab and Bitbucket reads share [D1030].

use super::{cache, failed};
use std::process::Output;

/// A host CLI's reply, or why it failed. Only a failure can say the host's rate limit was hit: a
/// reply may hold the same words in a file or a description.
pub(super) fn reply(host: &str, out: Output) -> Result<Vec<u8>, String> {
    if out.status.success() {
        return Ok(out.stdout);
    }
    let said = [&out.stdout, &out.stderr].map(|s| String::from_utf8_lossy(s));
    if cache::is_rate_limit(&said.join("\n")) {
        cache::note_rate_limit(host);
    }
    Err(failed(&out))
}
