//! A project's own icon, picked in its settings: an emoji (`emoji:<it>`) or an image copied into
//! the project's folder (`image:<file>`). None: the folder's logo (logo.rs), else its initials.
//! `tag:<0-9>`, one of the sidebar's tile colours, is saved as the project's colour, its icon kept;
//! no colour: its name's (app/shared rows.ts hueOf).

use super::{dir, err, logo};
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// The sidebar's tile colours (app/ui sidebar/row.tsx TAGS).
pub(crate) const TAGS: u32 = 10;
/// Proposed: an icon image is at most this big.
pub(super) const IMAGE_BYTES: u64 = 5 << 20;
const IMAGE_KINDS: [&str; 6] = ["png", "jpg", "jpeg", "gif", "webp", "svg"];

/// Checks `value`, "" (back to the folder's), `tag:<n>`, `emoji:<it>` or `image:<path>`, and
/// copies an image in: the icon to save, and the copy to drop should the save fail.
pub(super) fn checked(
    data: &Path,
    id: &str,
    value: &str,
) -> io::Result<(Option<String>, Option<String>)> {
    Ok(match value.split_once(':') {
        None if value.is_empty() => (None, None),
        Some(("tag", _)) if tag(value).is_some() => (Some(value.into()), None),
        Some(("emoji", e)) if one_emoji(e) => (Some(value.into()), None),
        Some(("image", path)) => {
            let name = copy(&dir(data, id), Path::new(path))?;
            (Some(format!("image:{name}")), Some(name))
        }
        _ => return err(format!("\"{value}\" isn't an icon.")),
    })
}

/// The colour `tag:<n>` names, n below `TAGS`.
pub(super) fn tag(value: &str) -> Option<u8> {
    let n = value.strip_prefix("tag:")?.parse::<u8>().ok();
    n.filter(|&n| u32::from(n) < TAGS)
}

/// A colour was once an icon, `tag:<n>`: kept as its colour, its logo shown again.
pub(super) fn untag(p: &mut super::Project) {
    if let Some(n) = p.icon.as_deref().and_then(tag) {
        (p.colour, p.icon) = (Some(n), None);
    }
}

/// After the save: the image it no longer shows goes, the old one once saved, else the new copy
/// and the folder it made.
pub(super) fn tidy(data: &Path, id: &str, saved: Option<Option<String>>, copied: Option<String>) {
    let failed = saved.is_none() && copied.is_some();
    let gone = match saved {
        Some(old) => old.and_then(|old| old.strip_prefix("image:").map(String::from)),
        None => copied,
    };
    if let Some(name) = gone {
        let _ = fs::remove_file(dir(data, id).join(name));
    }
    if failed {
        // Only when empty: the folder may hold the project's other images.
        let _ = fs::remove_dir(dir(data, id));
    }
}

/// Whether `e` is one emoji, as near as a check without Unicode's tables gets: one base character,
/// with its modifiers, selectors and keycap, others joined to it by ZWJ, or a flag's two letters.
pub(crate) fn one_emoji(e: &str) -> bool {
    let (mut bases, mut joined, mut letters) = (0, false, 0);
    for c in e.chars() {
        match c {
            '\u{200d}' => joined = true,
            '\u{fe0e}'
            | '\u{fe0f}'
            | '\u{20e3}'
            | '\u{1f3fb}'..='\u{1f3ff}'
            | '\u{e0020}'..='\u{e007f}' => {}
            '\u{1f1e6}'..='\u{1f1ff}' => {
                letters += 1;
                bases += usize::from(letters == 1);
            }
            _ if c.is_whitespace() || c.is_control() => return false,
            _ => {
                bases += usize::from(!joined);
                joined = false;
            }
        }
    }
    // A family with its skin tones is 11 characters.
    bases == 1 && letters <= 2 && e.chars().count() <= 11
}

/// Copies a picked image into `to` (a project's or a space's own folder) as `icon-<ns>-<n>.<kind>`:
/// a new name each time, so the window never shows the one it had cached and no copy lands on
/// another.
pub fn copy(to: &Path, from: &Path) -> io::Result<String> {
    let kind = from
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    let not_image = || {
        err(format!(
            "{} isn't a PNG, JPEG, GIF, WebP or SVG image.",
            from.display()
        ))
    };
    let Some(kind) = kind.filter(|k| IMAGE_KINDS.contains(&k.as_str())) else {
        return not_image();
    };
    // A link could point anywhere readable, and the copy is served to the window.
    if !fs::symlink_metadata(from)?.is_file() {
        return err(format!("{} isn't a plain file.", from.display()));
    }
    let bytes = read(from)?;
    if bytes.len() as u64 > IMAGE_BYTES {
        return err(format!(
            "{} is over {} MB.",
            from.display(),
            IMAGE_BYTES >> 20
        ));
    }
    if !is(&kind, &bytes) {
        return not_image();
    }
    fs::create_dir_all(to)?;
    // Nanoseconds, so a name a set in the same instant just freed isn't taken again.
    let ns = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    for n in 0.. {
        let name = format!("icon-{ns}-{n}.{kind}");
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(to.join(&name))
        {
            Ok(mut file) => {
                let written = file.write_all(&bytes);
                return written.map(|()| name.clone()).inspect_err(|_| {
                    let _ = fs::remove_file(to.join(&name));
                });
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    unreachable!()
}

/// Up to one byte past `IMAGE_BYTES` of `from`, never through a link.
fn read(from: &Path) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NOFOLLOW);
    #[cfg(windows)]
    std::os::windows::fs::OpenOptionsExt::custom_flags(
        &mut options,
        windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT,
    );
    options
        .open(from)?
        .take(IMAGE_BYTES + 1)
        .read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// The image the desktop shows as project `id`'s icon, its kind (the file's extension) and bytes:
/// its picked one, else its folder's logo. None: initials, a tag or an emoji, which the record says.
pub fn shown(data: &Path, id: &str) -> io::Result<Option<(String, Vec<u8>)>> {
    let project = super::get(data, id)?;
    let file = match project.icon.as_deref() {
        Some(icon) => match icon.strip_prefix("image:") {
            Some(name) if name.starts_with("icon-") && !name.contains(['/', '\\']) => {
                Some(dir(data, id).join(name))
            }
            _ => None,
        },
        None => logo::find(&fs::canonicalize(&project.folder)?),
    };
    Ok(file.as_deref().and_then(image_bytes))
}

/// Only the current image copied into the space, never a path supplied by the phone.
pub fn space(data: &Path, id: &str) -> io::Result<Option<(String, Vec<u8>)>> {
    use crate::spaces;
    spaces::check_id(id)?;
    let saved = spaces::read(data)?;
    let Some(space) = saved.spaces.iter().find(|s| s.id == id) else {
        return Ok(None);
    };
    spaces::check_look(space)?;
    Ok(spaces::image(space).and_then(|name| image_bytes(&spaces::dir(data, id).join(name))))
}

fn image_bytes(file: &Path) -> Option<(String, Vec<u8>)> {
    let kind = (file.extension().and_then(|e| e.to_str()))
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    // Gone since, or too big to send: its initials, as the desktop's 404.
    read(file)
        .ok()
        .filter(|b| b.len() as u64 <= IMAGE_BYTES)
        .map(|b| (kind, b))
}

/// Whether `bytes` are the image their extension says: its magic bytes, an SVG's root element.
fn is(kind: &str, bytes: &[u8]) -> bool {
    match kind {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" | "jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "webp" => bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP",
        "svg" => std::str::from_utf8(bytes).is_ok_and(svg),
        _ => false,
    }
}

/// Whether `text` is an SVG document: past its XML declaration, comments and doctype, `<svg`.
fn svg(text: &str) -> bool {
    let mut rest = text.trim_start_matches('\u{feff}').trim_start();
    while let Some(after) = rest.strip_prefix("<?").or_else(|| rest.strip_prefix("<!")) {
        let end = if after.starts_with("--") {
            after.find("-->").map(|i| i + 3)
        } else {
            after.find('>').map(|i| i + 1)
        };
        let Some(end) = end else { return false };
        rest = after[end..].trim_start();
    }
    // shortcut: a doctype's internal subset (entities) is refused, real icons have none.
    let open = rest
        .strip_prefix("<svg")
        .and_then(|r| r.chars().next())
        .is_some_and(|c| c.is_whitespace() || c == '>' || c == '/');
    // Whole, not cut off: closed, or the root closes itself.
    open && (rest.contains("</svg>") || rest.trim_end().ends_with("/>"))
}
