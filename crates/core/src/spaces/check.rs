//! What a space may hold: its name, ids, and look.

use super::{Space, err};
use crate::projects;
use serde::{Deserialize, Serialize};
use std::io;

/// Proposed: a name is at most this many characters, as a project's.
const NAME_CHARS: usize = 80;

/// A name as kept: trimmed, cut to `NAME_CHARS`, never empty.
pub fn name(raw: &str, what: &str) -> io::Result<String> {
    let name: String = raw.trim().chars().take(NAME_CHARS).collect();
    if name.is_empty() {
        return err(format!("A {what} needs a name."));
    }
    Ok(name)
}

/// An id the app made: plain name characters only.
pub fn check_id(id: &str) -> io::Result<()> {
    let plain = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
    if id.is_empty() || id.len() > 128 || id.starts_with('-') || !id.chars().all(plain) {
        return err(format!("invalid id {id:?}"));
    }
    Ok(())
}

/// Which words and icons a look is drawn with: dark ones on light, light ones on dark.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Light,
    Dark,
}

/// One colour as oklch: lightness and chroma, and its hue in degrees.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
pub struct Shade {
    pub l: f64,
    pub c: f64,
    pub h: f64,
}

/// What a space's settings set: one colour or a blend of up to three, the ready one it is on or
/// started from, which Reset goes back to, and how strongly it colours each part, 0 to 100.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Look {
    pub side: Side,
    pub colours: Vec<Shade>,
    /// The ready colour it is, untouched; None: changed since.
    #[serde(default)]
    pub named: Option<u8>,
    /// The ready colour of its side it started from.
    pub from: u8,
    pub grain: u8,
    pub page: u8,
    pub shell: u8,
}

/// The ready colours each side has (app/ui/src/sidebar/look.ts).
const READY: u8 = 12;

fn look_ok(look: &Look) -> bool {
    let shade = |s: &Shade| {
        (0.0..=1.0).contains(&s.l) && (0.0..=0.4).contains(&s.c) && (0.0..=360.0).contains(&s.h)
    };
    (1..=3).contains(&look.colours.len())
        && look.colours.iter().all(shade)
        && look.from < READY
        && look.named.is_none_or(|n| n < READY)
        && look.grain.max(look.page).max(look.shell) <= 100
}

/// A space's look: one emoji, one of the app's icons by name, or an image copied in; a colour
/// among the tiles' or a hue; an intensity and a depth up to 100; and its picks' plain names.
pub fn check_look(space: &Space) -> io::Result<()> {
    let ok = |i: &str| match i.split_once(':') {
        Some(("emoji", e)) => projects::icon::one_emoji(e),
        Some(("glyph", g)) => {
            !g.is_empty() && g.len() <= 40 && g.chars().all(|c| c.is_ascii_alphanumeric())
        }
        Some(("image", f)) => f.starts_with("icon-") && !f.contains(['/', '\\']),
        _ => false,
    };
    if space.icon.as_deref().is_some_and(|i| !ok(i)) {
        return err("A space's icon is one emoji, one of the app's icons, or an image.");
    }
    if space
        .colour
        .is_some_and(|c| u32::from(c) >= projects::icon::TAGS)
    {
        return err("That isn't one of the colours.");
    }
    if space.intensity.is_some_and(|i| i > 100) || space.depth.is_some_and(|d| d > 100) {
        return err("Intensity and depth go up to 100.");
    }
    if space.look.as_ref().is_some_and(|look| !look_ok(look)) {
        return err("A look is one to three colours, each part up to 100.");
    }
    if space.hue.is_some_and(|h| h >= 360) {
        return err("A hue is 0 to 359.");
    }
    if space
        .github_account
        .as_deref()
        .is_some_and(|a| !crate::host::is_valid_github_account(a))
        || space
            .browser_profile
            .as_deref()
            .is_some_and(|p| check_id(p).is_err())
    {
        return err("That isn't a GitHub login or a browser profile.");
    }
    Ok(())
}
