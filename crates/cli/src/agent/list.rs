//! `brigadier help` as an agent reads it: the commands its role may use that the user's settings
//! have on now.

use brigadier_core::{self as core, standing};
use std::path::Path;

pub(crate) fn text(data: &Path, me: &str, worker: bool) -> String {
    let on = || standing::extensions::on(data);
    let told = standing::Told {
        browser: crate::settings::get(data, "agent_browser") == "brigadier",
        on: core::load(data, me).map_or_else(|_| on(), |s| standing::extensions::here(data, &s)),
        drawings: core::answer::enabled(data),
        skill_run: crate::workers::link(data, me).is_some_and(|l| l.skill_run()),
        ..Default::default()
    };
    standing::help(&told, worker)
}
