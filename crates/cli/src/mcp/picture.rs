//! A picture an MCP tool answered with, as a file its caller can open.

use base64::{Engine, engine::general_purpose::STANDARD};
use brigadier_core::{self as core, background};
use serde_json::Value;
use std::io::Write;
use std::path::Path;

/// Saves the picture in `me`'s own `tmp/`, gone with the session, and says its size and path: a
/// line of text can't show it. None when it can't be read or saved.
pub(super) fn saved(data: &Path, me: &str, part: &Value) -> Option<String> {
    let mime = part["mimeType"].as_str()?;
    let kind: String = (mime.strip_prefix("image/")?.chars())
        .take_while(char::is_ascii_alphanumeric)
        .collect();
    let bytes = STANDARD.decode(part["data"].as_str()?).ok()?;
    let dir = core::session_dir(data, me);
    let name = format!("picture-{}.{kind}", brigadier_frames::system::uuid());
    let mut file = crate::agent::read::create(&background::tmp(&dir), &name).ok()?;
    file.write_all(&bytes).ok()?;
    let path = background::temp(&dir).join(name);
    Some(format!(
        "[image {mime}, {} bytes: {}]",
        bytes.len(),
        path.display()
    ))
}
