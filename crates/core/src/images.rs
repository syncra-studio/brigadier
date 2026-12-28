//! Images an agent made, kept in its session's own folder as attachments are, so the thread shows
//! them, the viewer's Download saves them and a fork takes them, after the CLI's own copy is gone
//! [D289, D301]. Every adapter's helper keeps them here, provider-neutral.

use std::fs;
use std::io::{self, Read};
use std::path::Path;
use std::process::{Command, Stdio};

/// The longest edge and the most bytes of a picture sent to an agent: a model's API refuses a
/// larger one, and a session that sent one can't go on.
const EDGE: u32 = 1568;
const BYTES: u64 = 3_500_000;

/// An id the attachments endpoint takes: plain name characters only, at most 128.
pub fn plain(id: &str) -> String {
    let id: String = (id.chars())
        .map(|c| match c {
            'a'..='z' | 'A'..='Z' | '0'..='9' | '_' | '-' => c,
            _ => '-',
        })
        .take(127)
        .collect();
    format!("i{id}")
}

/// Copies `from` into `dir`'s attachments under `id`; its name, which the copy keeps. A copy
/// already there stays as it is.
pub fn keep(dir: &Path, id: &str, from: &Path) -> io::Result<String> {
    let name = from.file_name().ok_or(io::ErrorKind::InvalidInput)?;
    let to = crate::message::sent(dir).join(id);
    if !to.join(name).exists() {
        fs::create_dir_all(&to)?;
        fs::copy(from, to.join(name))?;
    }
    Ok(name.to_string_lossy().into())
}

/// The most bytes of a live card's picture: a small one, sent again as its page changes.
const LIVE_BYTES: usize = 64 * 1024;

/// Keeps a live card's last picture with its session, over the one before it.
pub fn keep_live(dir: &Path, id: &str, base64: &str) -> io::Result<()> {
    crate::check_id(id)?;
    let bytes = decode(base64)
        .filter(|b| b.len() <= LIVE_BYTES && b.starts_with(&[0xff, 0xd8, 0xff]))
        .ok_or_else(|| io::Error::other("This isn't a live card's picture."))?;
    into_viewed(dir, id, "live.jpg", |to| fs::write(to, &bytes))
}

/// Keeps a copy of a picture the agent looked at, often a temporary file soon gone. One already
/// there stays as it is.
pub fn keep_seen(dir: &Path, id: &str, from: &Path) -> io::Result<()> {
    let name = from.file_name().ok_or(io::ErrorKind::InvalidInput)?;
    let fits = |m: fs::Metadata| m.is_file() && m.len() <= crate::message::MAX_BYTES;
    let kept = dir.join("viewed").join(id).exists();
    if kept || !from.is_absolute() || !fs::metadata(from).is_ok_and(fits) {
        return Ok(());
    }
    into_viewed(dir, id, name, |to| fs::copy(from, to).map(|_| ()))
}

/// Puts a file under `id` in the pictures `dir` keeps to show, whole at once: its folder serves the
/// first file it finds. Never makes the session's own folder: a deleted session stays deleted.
fn into_viewed(
    dir: &Path,
    id: &str,
    name: impl AsRef<Path>,
    write: impl Fn(&Path) -> io::Result<()>,
) -> io::Result<()> {
    let viewed = dir.join("viewed");
    let made = |at: &Path| {
        fs::create_dir(at).or_else(|e| match e.kind() {
            io::ErrorKind::AlreadyExists => Ok(()),
            _ => Err(e),
        })
    };
    made(&viewed)?;
    let tmp = viewed.join(format!(".{}.tmp", brigadier_frames::system::uuid()));
    let to = viewed.join(id);
    let done = write(&tmp)
        .and_then(|()| made(&to))
        .and_then(|()| crate::os::trash::rename_with_retry(&tmp, &to.join(name)));
    if done.is_err() {
        let _ = fs::remove_file(tmp);
    }
    done
}

/// Standard base64, as a CLI's image bytes come; None when it isn't.
pub fn decode(text: &str) -> Option<Vec<u8>> {
    let value = |c: u8| match c {
        b'A'..=b'Z' => Some(c - b'A'),
        b'a'..=b'z' => Some(c - b'a' + 26),
        b'0'..=b'9' => Some(c - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    };
    let bytes: Vec<u8> = text.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    let body = bytes
        .strip_suffix(b"==")
        .or(bytes.strip_suffix(b"="))
        .unwrap_or(&bytes);
    let mut out = Vec::with_capacity(body.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0);
    for &c in body {
        acc = (acc << 6) | u32::from(value(c)?);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Some(out)
}

/// Fits the picture at `path` in place to what every model's API takes, its format kept. By macOS's
/// own `sips`; where it's missing the picture stays as it is.
pub fn fit(path: &Path) {
    for max in [EDGE, 1200, 900, 600] {
        if !over(path) {
            return;
        }
        if edge(path).is_some_and(|e| e <= max) {
            continue; // only ever shrunk
        }
        let mut sips = Command::new("sips");
        sips.arg("-Z").arg(max.to_string()).arg(path);
        if !(sips.stdout(Stdio::null()).stderr(Stdio::null()).status()).is_ok_and(|s| s.success()) {
            return;
        }
    }
}

/// Keeps a copy of the PNG at `path` 480 wide at `to`, for a card in the thread.
/// shortcut: only macOS's `sips` makes it smaller, elsewhere the copy is whole; upgrade once cards
/// there are slow.
pub fn small(path: &Path, to: &Path) -> io::Result<()> {
    let mut head = [0u8; 24];
    fs::File::open(path)?.read_exact(&mut head)?;
    let wide = u32::from_be_bytes([head[16], head[17], head[18], head[19]]);
    let mut sips = Command::new("sips");
    sips.args(["--resampleWidth", "480"]).arg(path);
    sips.arg("--out").arg(to);
    sips.stdout(Stdio::null()).stderr(Stdio::null());
    if wide <= 480 || !sips.status().is_ok_and(|s| s.success()) {
        fs::copy(path, to)?;
    }
    Ok(())
}

/// The bytes to send of the picture at `path`, fitted on a copy so the user's own stays whole.
pub fn fitted(path: &Path) -> Option<Vec<u8>> {
    if !over(path) {
        return fs::read(path).ok();
    }
    let name = path.file_name()?.to_string_lossy();
    static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let copy =
        std::env::temp_dir().join(format!("brigadier-fit-{}-{n}-{name}", std::process::id()));
    fs::copy(path, &copy).ok()?;
    fit(&copy);
    let bytes = fs::read(&copy).ok();
    let _ = fs::remove_file(&copy);
    bytes
}

fn over(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|m| m.len() > BYTES) || edge(path).is_some_and(|e| e > EDGE)
}

/// Its longest edge in pixels: a PNG's from its header, any other's as `sips` reads it.
fn edge(path: &Path) -> Option<u32> {
    let mut head = [0u8; 24];
    fs::File::open(path).ok()?.read_exact(&mut head).ok()?;
    if head.starts_with(b"\x89PNG") {
        let n = |i: usize| u32::from_be_bytes([head[i], head[i + 1], head[i + 2], head[i + 3]]);
        return Some(n(16).max(n(20)));
    }
    let out = (Command::new("sips")
        .args(["-g", "pixelWidth", "-g", "pixelHeight"])
        .arg(path))
    .stderr(Stdio::null())
    .output()
    .ok()?;
    (String::from_utf8_lossy(&out.stdout).lines())
        .filter_map(|l| l.trim().split_once(": ")?.1.parse().ok())
        .max()
}
