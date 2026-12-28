//! `brigadier help` as an agent reads it: the commands its role may use that the user's settings
//! have on now.

use brigadier_core::{self as core, standing};
use std::path::Path;

pub(crate) fn text(data: &Path, worker: bool) -> String {
    let told = standing::Told {
        browser: crate::settings::get(data, "agent_browser") == "brigadier",
        on: standing::extensions::on(data),
        drawings: core::answer::enabled(data),
        ..Default::default()
    };
    standing::help(&told, worker)
}
