//! `brigadier help` as an agent reads it: the commands the user's settings have on now.

use brigadier_core::{self as core, agent::HELP, standing::extensions};
use std::path::Path;

pub(crate) fn text(data: &Path) -> String {
    let help = extensions::render(HELP, &extensions::on(data));
    let drawings = core::answer::enabled(data);
    let on = |l: &&str| drawings || !core::answer::command(l);
    help.split_inclusive('\n').filter(on).collect()
}
