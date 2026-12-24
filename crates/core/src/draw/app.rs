//! A tool's own page in the chat (MCP Apps): where one is kept. No agent writes there under a
//! sandbox, so what its server declared and what the page saved stay as Brigadier wrote them.

use std::path::{Path, PathBuf};

/// Whether `id` is an app card's, so it can be a folder's name.
pub fn is_id(id: &str) -> bool {
    super::numbered(id, 'a')
}

pub fn dir(session: &Path) -> PathBuf {
    session.join("apps")
}

/// The name its row is kept under in the thread.
pub fn named(id: &str) -> String {
    format!("app:{id}")
}
