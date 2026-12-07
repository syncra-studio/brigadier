//! An APK's package, read from its AndroidManifest.xml before anything is installed, with no Android build-tools:
//! the zip entry comes out through the system's own bsdtar (macOS, Windows 10+) or unzip, and the manifest's binary
//! XML is read by AOSP's documented layout (libs/androidfw/include/androidfw/ResourceTypes.h, Apache-2.0).

use std::process::Command;

use brigadier_core::adapters::setup;

/// The manifest's bytes out of the APK's zip, through whichever extractor the system has.
fn manifest(apk: &str) -> Option<Vec<u8>> {
    let tries: [(&str, &[&str]); 2] = [
        ("tar", &["-xOf", apk, "AndroidManifest.xml"]),
        ("unzip", &["-p", apk, "AndroidManifest.xml"]),
    ];
    tries.iter().find_map(|(tool, args)| {
        let o = setup::run(Command::new(tool).args(*args), 30).ok()?;
        (o.status.success() && o.stdout.len() > 8).then_some(o.stdout)
    })
}

fn u16_at(b: &[u8], at: usize) -> Option<usize> {
    Some(u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?) as usize)
}

fn u32_at(b: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?) as usize)
}

/// String `i` of a ResStringPool chunk starting at `pool`: UTF-8 or UTF-16 by the pool's flag.
fn string(b: &[u8], pool: usize, i: usize) -> Option<String> {
    let count = u32_at(b, pool + 8)?;
    let utf8 = u32_at(b, pool + 16)? & 0x100 != 0;
    let start = pool + u32_at(b, pool + 20)?;
    if i >= count {
        return None;
    }
    let mut at = start + u32_at(b, pool + 28 + i * 4)?;
    if utf8 {
        // Its length in characters, then in bytes, each one or two bytes long.
        for _ in 0..2 {
            at += if b.get(at)? & 0x80 != 0 { 2 } else { 1 };
        }
        let end = at + b.get(at..)?.iter().position(|c| *c == 0)?;
        return String::from_utf8(b.get(at..end)?.to_vec()).ok();
    }
    let mut len = u16_at(b, at)?;
    at += 2;
    if len & 0x8000 != 0 {
        len = ((len & 0x7fff) << 16) | u16_at(b, at)?;
        at += 2;
    }
    let units: Option<Vec<u16>> = (0..len)
        .map(|k| u16_at(b, at + k * 2).map(|u| u as u16))
        .collect();
    String::from_utf16(&units?).ok()
}

/// The `package` attribute of the binary manifest's <manifest> element.
fn package_of(b: &[u8]) -> Option<String> {
    const STRING_POOL: usize = 0x0001;
    const START_ELEMENT: usize = 0x0102;
    const TYPE_STRING: u8 = 0x03;
    let mut pool = None;
    let mut at = u16_at(b, 2)?;
    while at + 8 <= b.len() {
        let (kind, header, size) = (u16_at(b, at)?, u16_at(b, at + 2)?, u32_at(b, at + 4)?);
        if size < 8 {
            return None;
        }
        if kind == STRING_POOL && pool.is_none() {
            pool = Some(at);
        }
        if kind == START_ELEMENT {
            let pool = pool?;
            // ResXMLTree_attrExt after the node header: ns, name, attributeStart, attributeSize, attributeCount.
            let ext = at + header;
            if string(b, pool, u32_at(b, ext + 4)?)? != "manifest" {
                return None;
            }
            let (first, each, count) = (
                u16_at(b, ext + 8)?,
                u16_at(b, ext + 10)?,
                u16_at(b, ext + 12)?,
            );
            return (0..count).find_map(|k| {
                let attr = ext + first + k * each;
                if string(b, pool, u32_at(b, attr + 4)?)? != "package" {
                    return None;
                }
                // The raw value's string, else a typed string value's.
                let raw = u32_at(b, attr + 8)?;
                match raw != u32::MAX as usize {
                    true => string(b, pool, raw),
                    false => (*b.get(attr + 15)? == TYPE_STRING)
                        .then(|| string(b, pool, u32_at(b, attr + 16)?))
                        .flatten(),
                }
            });
        }
        at += size;
    }
    None
}

/// `apk`'s package, None when the file can't be read as an APK this way.
pub(super) fn package(apk: &str) -> Option<String> {
    package_of(&manifest(apk)?).filter(|p| !p.is_empty() && p.contains('.'))
}
