//! `attachment {owner, attachment, offset}`: a file's bytes to the phone over the channel, in
//! pieces (remote design §4.4; msgs/w40-outline.md §R2 1) [beat-competitors D51]. Served: a
//! visible session's sent `attachments/` and `viewed/` copies, and this device's own unsent files
//! (`drafts/<device>-attachments/` in the session, or in the data folder for its Home drafts,
//! `owner: "@home"`), the images of a visible session's project's notes, its mockup designs' pages
//! (`board/pages/<n>.html`), and its drawings as shown (`attachment: "drawings/<id>/<rev>"`). Never
//! the Mac's own drafts, and never through a link.

use super::allow::{Ctx, REFUSED, plain};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use brigadier_core::draw;
use brigadier_core::message::{MAX_BYTES, is_image, notes};
use serde_json::{Value, json};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

// A reply goes out in one turn. At 1 Mbit/s, 48 KiB becomes half a second of base64.
pub(super) fn piece_size(relay: bool) -> u64 {
    if relay { 48 << 10 } else { 256 << 10 }
}

pub(super) fn attachment(cx: &Ctx, req: &Value, limit: u64) -> Value {
    let allowed = ["id", "op", "owner", "attachment", "offset", "sentRaster"];
    let fields = req.as_object().into_iter().flat_map(|m| m.keys());
    if fields.into_iter().any(|k| !allowed.contains(&k.as_str())) {
        return json!({"ok": false, "error": REFUSED});
    }
    let (owner, id) = (
        req["owner"].as_str().unwrap_or(""),
        req["attachment"].as_str().unwrap_or(""),
    );
    let sent_raster = match req.get("sentRaster") {
        None => false,
        Some(Value::Bool(sent)) => *sent,
        Some(_) => return json!({"ok": false, "error": REFUSED}),
    };
    let offset = req["offset"].as_u64().unwrap_or(0);
    let mine = format!("{}-attachments", cx.device);
    let Ok(data) = brigadier_frames::canonical(cx.data) else {
        return json!({"ok": false, "error": "not_found"});
    };
    let folders: Vec<PathBuf> = match owner {
        "@home" if !sent_raster => vec![data.join("drafts").join(&mine)],
        id if !sent_raster
            && id
                .strip_prefix("@home:")
                .is_some_and(|p| cx.project(p).is_ok()) =>
        {
            vec![]
        }
        id if cx.visible(id).is_ok() => {
            let dir = data.join("sessions").join(id);
            let mut folders = vec![dir.join("attachments")];
            if !sent_raster {
                folders.extend([dir.join("viewed"), dir.join("drafts").join(&mine)]);
            }
            folders
        }
        _ => return json!({"ok": false, "error": REFUSED}),
    };
    // A drawing's page, the copy kept of one revision.
    let drawing = (id.strip_prefix("drawings/").and_then(|d| d.split_once('/')))
        .filter(|(d, _)| !sent_raster && !owner.starts_with('@') && draw::is_id(d))
        .and_then(|(d, rev)| Some((d, rev.parse().ok()?)))
        .map(|(d, rev)| draw::revision(&data.join("sessions").join(owner), d, rev));
    // A note's image, `<note>.images/<name>` as its Markdown names it: the session's project's own.
    let found = match id.split_once(".images/") {
        Some((note, name)) if !sent_raster && plain(note).is_ok() && notes::plain_name(name) => {
            let (owner, args) = match owner.strip_prefix("@home:") {
                Some(p) => ("@home", vec!["--project".into(), p.into()]),
                None => (owner, vec![]),
            };
            let dir = brigadier::own_notes(&data, owner, &args);
            (dir.and_then(|d| notes::file(&d.join(format!("{note}.md")), note, name)))
                .filter(|p| unlinked(&data, p))
        }
        Some(_) => None,
        None if drawing.is_some() => drawing.filter(|p| unlinked(&data, p)),
        None => (folders.iter())
            .filter_map(|f| brigadier_core::message::file_in(f, id))
            .find(|p| (!sent_raster || is_image(p)) && unlinked(&data, p)),
    };
    let page = design_page(id).filter(|_| !sent_raster && !owner.starts_with('@'));
    // A design's page has no size it's refused at.
    let most = if page.is_some() { u64::MAX } else { MAX_BYTES };
    let found = found.or_else(|| {
        let path = data.join("sessions").join(owner).join(page?);
        Some(path).filter(|p| unlinked(&data, p))
    });
    let Some(path) = found else {
        return json!({"ok": false, "error": "not_found"});
    };
    match piece(&path, offset, most, limit) {
        Ok((size, bytes)) => {
            json!({"ok": true, "name": path.file_name().map(|n| n.to_string_lossy()),
            "size": size, "offset": offset, "data": B64.encode(&bytes),
            "done": offset + bytes.len() as u64 >= size})
        }
        Err(e) => json!({"ok": false, "error": e.to_string()}),
    }
}

/// A mockup design's page as asked for, `board/pages/<n>.html`: a number and nothing else.
fn design_page(id: &str) -> Option<&str> {
    let n = id.strip_prefix("board/pages/")?.strip_suffix(".html")?;
    (matches!(n.len(), 1..=9) && n.bytes().all(|b| b.is_ascii_digit())).then_some(id)
}

/// A plain file with no link anywhere from the data folder down to it, so a link put in a session's
/// folders never leads to the Mac's own drafts.
// shortcut: checked, then opened; a link swapped into a folder above it in between is followed. Open by fd walk if an agent's writes there matter.
fn unlinked(data: &Path, path: &Path) -> bool {
    let Ok(below) = path.strip_prefix(data) else {
        return false;
    };
    let mut at = data.to_path_buf();
    below.components().all(|c| {
        at.push(c);
        fs::symlink_metadata(&at).is_ok_and(|m| !m.file_type().is_symlink())
    }) && fs::symlink_metadata(path).is_ok_and(|m| m.is_file())
}

fn piece(path: &PathBuf, offset: u64, most: u64, limit: u64) -> std::io::Result<(u64, Vec<u8>)> {
    // Its last part a link swapped in since the check: not opened (a note's chat writes there).
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NOFOLLOW);
    // Windows: the link itself is opened, not what it leads to, and refused below.
    #[cfg(windows)]
    std::os::windows::fs::OpenOptionsExt::custom_flags(
        &mut options,
        windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT,
    );
    let mut file: File = options.open(path)?;
    let meta = file.metadata()?;
    #[cfg(windows)]
    if std::os::windows::fs::MetadataExt::file_attributes(&meta)
        & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
        != 0
    {
        return Err(std::io::Error::other("not a file"));
    }
    if !meta.is_file() {
        return Err(std::io::Error::other("not a file"));
    }
    let size = meta.len();
    if size > most {
        return Err(std::io::Error::other("too large"));
    }
    file.seek(SeekFrom::Start(offset.min(size)))?;
    let mut bytes = vec![];
    file.take(limit).read_to_end(&mut bytes)?;
    Ok((size, bytes))
}
