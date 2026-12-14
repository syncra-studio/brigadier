//! Pure-Rust PNG validation and blank/single-color detection for browser audits and Overnight receipts.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;

const SIG: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];
/// Maximum inflated byte size accepted (64 MiB) so malformed PNGs cannot exhaust memory.
const MAX_INFLATE: usize = 64 * 1024 * 1024;
/// Grid samples per axis for fast variance estimation (<= 4096 pixels, <2 ms even on ultrawide).
const GRID: usize = 64;

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct PngCheck {
    pub valid: bool,
    pub width: u32,
    pub height: u32,
    pub blank: bool,
    pub sha256: String,
    pub reason: Option<String>,
}

pub fn inspect_file(path: &Path) -> PngCheck {
    match fs::read(path) {
        Ok(bytes) => inspect(&bytes),
        Err(e) => PngCheck {
            blank: true,
            reason: Some(format!("unreadable screenshot: {e}")),
            ..PngCheck::default()
        },
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn inspect(bytes: &[u8]) -> PngCheck {
    let sha256 = hex(&Sha256::digest(bytes));
    if bytes.len() < 33 || bytes[..8] != SIG {
        return fail(sha256, "not a valid PNG file");
    }
    let (mut width, mut height, mut depth, mut color, mut interlace) = (0u32, 0u32, 0u8, 0u8, 0u8);
    let mut palette: Vec<[u8; 3]> = vec![];
    let mut idat: Vec<u8> = vec![];
    let mut pos = 8usize;
    let mut saw_ihdr = false;
    while pos + 12 <= bytes.len() {
        let len = u32::from_be_bytes(bytes[pos..pos + 4].try_into().unwrap()) as usize;
        let kind = &bytes[pos + 4..pos + 8];
        let start = pos + 8;
        let Some(end) = start.checked_add(len).filter(|&e| e + 4 <= bytes.len()) else {
            return fail(sha256, "truncated PNG chunk");
        };
        let chunk = &bytes[start..end];
        match kind {
            b"IHDR" if chunk.len() == 13 => {
                width = u32::from_be_bytes(chunk[0..4].try_into().unwrap());
                height = u32::from_be_bytes(chunk[4..8].try_into().unwrap());
                (depth, color, interlace) = (chunk[8], chunk[9], chunk[12]);
                saw_ihdr = true;
            }
            b"PLTE" => {
                palette = chunk
                    .chunks_exact(3)
                    .map(|c| [c[0], c[1], c[2]])
                    .collect();
            }
            b"IDAT" => idat.extend_from_slice(chunk),
            b"IEND" => break,
            _ => {}
        }
        pos = end + 4;
    }
    if !saw_ihdr || width == 0 || height == 0 || idat.is_empty() {
        return fail(sha256, "PNG missing image dimensions or pixel data");
    }
    let Ok(raw) = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(&idat, MAX_INFLATE)
    else {
        return fail(sha256, "corrupt PNG pixel stream");
    };
    if interlace != 0 || depth != 8 {
        // Rare interlaced/non-8-bit PNG: still valid if decompressed, treat uniform bytes as blank.
        let same = raw.windows(2).all(|w| w[0] == w[1]);
        return PngCheck {
            valid: true,
            width,
            height,
            blank: same,
            sha256,
            reason: same.then(|| "screenshot is blank or single-color".into()),
        };
    }
    let bpp = match color {
        0 | 3 => 1usize,
        4 => 2,
        2 => 3,
        6 => 4,
        _ => return fail(sha256, "unsupported PNG color type"),
    };
    let Some(stride) = (width as usize).checked_mul(bpp) else {
        return fail(sha256, "PNG row overflow");
    };
    let row_bytes = stride + 1;
    if raw.len() < row_bytes * (height as usize) {
        return fail(sha256, "truncated PNG scanlines");
    }
    let blank = is_uniform(&raw, width as usize, height as usize, bpp, color, &palette);
    PngCheck {
        valid: true,
        width,
        height,
        blank,
        sha256,
        reason: blank.then(|| "screenshot is blank or single-color".into()),
    }
}

fn fail(sha256: String, msg: &str) -> PngCheck {
    PngCheck {
        valid: false,
        blank: true,
        sha256,
        reason: Some(msg.into()),
        ..PngCheck::default()
    }
}

/// Unfilters scanlines on the fly and checks whether >= 99.5% of sampled pixels match a single color.
fn is_uniform(
    raw: &[u8],
    width: usize,
    height: usize,
    bpp: usize,
    color: u8,
    palette: &[[u8; 3]],
) -> bool {
    let stride = width * bpp;
    let row_bytes = stride + 1;
    let mut prev = vec![0u8; stride];
    let mut curr = vec![0u8; stride];
    let step_y = (height / GRID).max(1);
    let step_x = (width / GRID).max(1);
    let mut samples: Vec<[u8; 4]> = Vec::with_capacity(GRID * GRID);
    for y in 0..height {
        let off = y * row_bytes;
        let filter = raw[off];
        let src = &raw[off + 1..off + 1 + stride];
        unfilter(filter, src, &prev, &mut curr, bpp);
        if y % step_y == 0 {
            let mut x = 0;
            while x < width {
                samples.push(pixel(&curr[x * bpp..(x + 1) * bpp], color, palette));
                x += step_x;
            }
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    let Some(&anchor) = samples.get(samples.len() / 2) else {
        return true;
    };
    let same = samples
        .iter()
        .filter(|p| {
            let alpha_diff = p[3].abs_diff(anchor[3]);
            if p[3] < 8 && anchor[3] < 8 {
                return true;
            }
            let rgb = u16::from(p[0].abs_diff(anchor[0]))
                + u16::from(p[1].abs_diff(anchor[1]))
                + u16::from(p[2].abs_diff(anchor[2]))
                + u16::from(alpha_diff);
            rgb <= 8
        })
        .count();
    same * 1000 >= samples.len() * 995
}

fn pixel(p: &[u8], color: u8, palette: &[[u8; 3]]) -> [u8; 4] {
    match color {
        0 => [p[0], p[0], p[0], 255],
        2 => [p[0], p[1], p[2], 255],
        3 => {
            let c = palette.get(p[0] as usize).copied().unwrap_or([0, 0, 0]);
            [c[0], c[1], c[2], 255]
        }
        4 => [p[0], p[0], p[0], p[1]],
        6 => [p[0], p[1], p[2], p[3]],
        _ => [0, 0, 0, 0],
    }
}

fn unfilter(filter: u8, src: &[u8], prev: &[u8], out: &mut [u8], bpp: usize) {
    for i in 0..src.len() {
        let a = if i >= bpp { out[i - bpp] } else { 0 };
        let b = prev[i];
        let c = if i >= bpp { prev[i - bpp] } else { 0 };
        let recon = match filter {
            0 => 0,
            1 => a,
            2 => b,
            3 => ((u16::from(a) + u16::from(b)) / 2) as u8,
            4 => paeth(a, b, c),
            _ => 0,
        };
        out[i] = src[i].wrapping_add(recon);
    }
}

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let (a, b, c) = (i32::from(a), i32::from(b), i32::from(c));
    let p = a + b - c;
    let (pa, pb, pc) = ((p - a).abs(), (p - b).abs(), (p - c).abs());
    if pa <= pb && pa <= pc {
        a as u8
    } else if pb <= pc {
        b as u8
    } else {
        c as u8
    }
}
