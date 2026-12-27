//! `brigadier help` as an agent reads it: the commands the user's settings have on now.

use crate::mods;
use brigadier_core::{self as core, agent::HELP};
use std::path::Path;

pub(super) fn text(data: &Path) -> String {
    let mockups = mods::mockups_on(data);
    let drawings = core::answer::enabled(data);
    let on = |l: &&str| {
        (mockups || !l.starts_with("  brigadier mockup "))
            && (drawings || !core::answer::command(l))
    };
    HELP.split_inclusive('\n').filter(on).collect()
}
