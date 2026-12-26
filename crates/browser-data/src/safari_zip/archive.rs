//! Unpacks a ZIP held in memory.

use crate::Error;

/// Cap decompressed ZIP entries to prevent zip bombs (64 MB per file).
const MAX_ENTRY_BYTES: usize = 64 * 1024 * 1024;

/// A file's name, and its content where it could be unpacked.
type Entry = (String, Option<Vec<u8>>);

/// Minimal PKZIP reader (Store=0 and Deflate=8) reading via the Central Directory. A file it can't
/// unpack is listed without its content.
pub(super) fn entries(data: &[u8]) -> Result<Vec<Entry>, Error> {
    let bad = |msg: &str| Error::Format(format!("Safari ZIP: {msg}"));
    // Find End of Central Directory (signature 0x06054b50) within last 64 KiB + 22 bytes.
    let search_start = data.len().saturating_sub(65_557);
    let eocd = (search_start..=data.len().saturating_sub(22))
        .rev()
        .find(|&i| data.get(i..i + 4) == Some(b"PK\x05\x06"))
        .ok_or_else(|| bad("not a ZIP archive"))?;
    let u16_le = |at: usize| -> Option<u16> {
        Some(u16::from_le_bytes(data.get(at..at + 2)?.try_into().ok()?))
    };
    let u32_le = |at: usize| -> Option<u32> {
        Some(u32::from_le_bytes(data.get(at..at + 4)?.try_into().ok()?))
    };
    let count = usize::from(u16_le(eocd + 10).ok_or_else(|| bad("truncated header"))?);
    let cd_offset = usize::try_from(u32_le(eocd + 16).ok_or_else(|| bad("truncated offset"))?)
        .map_err(|_| bad("offset overflow"))?;
    let mut pos = cd_offset;
    let mut out = Vec::new();
    for _ in 0..count {
        if data.get(pos..pos + 4) != Some(b"PK\x01\x02") {
            return Err(bad("invalid central directory entry"));
        }
        let method = u16_le(pos + 10).ok_or_else(|| bad("method"))?;
        let comp_size = usize::try_from(u32_le(pos + 20).ok_or_else(|| bad("comp size"))?)
            .map_err(|_| bad("size"))?;
        let uncomp_size = usize::try_from(u32_le(pos + 24).ok_or_else(|| bad("uncomp size"))?)
            .map_err(|_| bad("size"))?;
        let name_len = usize::from(u16_le(pos + 28).ok_or_else(|| bad("name len"))?);
        let extra_len = usize::from(u16_le(pos + 30).ok_or_else(|| bad("extra len"))?);
        let comment_len = usize::from(u16_le(pos + 32).ok_or_else(|| bad("comment len"))?);
        let local_offset = usize::try_from(u32_le(pos + 42).ok_or_else(|| bad("local offset"))?)
            .map_err(|_| bad("offset"))?;
        let name_bytes = data
            .get(pos + 46..pos + 46 + name_len)
            .ok_or_else(|| bad("name bounds"))?;
        let name = String::from_utf8_lossy(name_bytes).into_owned();
        pos += 46 + name_len + extra_len + comment_len;

        if name.ends_with('/') {
            continue;
        }
        if uncomp_size > MAX_ENTRY_BYTES
            || data.get(local_offset..local_offset + 4) != Some(b"PK\x03\x04")
        {
            out.push((name, None));
            continue;
        }
        let l_name_len = usize::from(u16_le(local_offset + 26).ok_or_else(|| bad("local name"))?);
        let l_extra_len = usize::from(u16_le(local_offset + 28).ok_or_else(|| bad("local extra"))?);
        let payload_start = local_offset + 30 + l_name_len + l_extra_len;
        let payload = data
            .get(payload_start..payload_start.saturating_add(comp_size))
            .ok_or_else(|| bad("entry payload bounds"))?;
        let content = match method {
            0 => Some(payload.to_vec()),
            8 => miniz_oxide::inflate::decompress_to_vec_with_limit(payload, MAX_ENTRY_BYTES).ok(),
            _ => None,
        };
        out.push((name, content));
    }
    Ok(out)
}
