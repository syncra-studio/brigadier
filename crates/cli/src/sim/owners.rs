//! The project that took each device, by UDID or AVD name (owner, 2026-12-06).

use super::simctl::Device;
use brigadier_core::{self as core, projects};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

type Owners = BTreeMap<String, String>;

fn read(data: &Path) -> Owners {
    fs::read(data.join("sim-owners.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn change(data: &Path, f: impl FnOnce(&mut Owners) -> Result<bool, String>) -> Result<(), String> {
    let _lock = projects::lock(data, "sim-owners.lock").map_err(|e| e.to_string())?;
    let mut all = read(data);
    if f(&mut all)? {
        let bytes = serde_json::to_vec(&all).map_err(|e| e.to_string())?;
        core::write_atomic(&data.join("sim-owners.json"), &bytes).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub(super) fn refusal(data: &Path, project: &str, device: &str) -> String {
    let name = match project {
        "" => "Chats".into(),
        p => projects::get(data, p).map_or_else(|_| p.into(), |p| p.name),
    };
    format!(
        "Not sent: {device} belongs to project \"{name}\". Use one of this project's devices (brigadier sim list)."
    )
}

/// Devices this project may see, and the projects holding the rest.
pub(super) fn visible(
    data: &Path,
    project: &str,
    all: Vec<Device>,
) -> (Vec<Device>, Vec<(Device, String)>) {
    let owners = read(data);
    let (mut mine, mut others) = (vec![], vec![]);
    for d in all {
        match owners.get(&d.udid) {
            Some(p) if p != project => others.push((d, p.clone())),
            _ => mine.push(d),
        }
    }
    (mine, others)
}

pub fn check(data: &Path, project: &str, device: &str) -> Result<(), String> {
    match read(data).get(device) {
        Some(p) if p != project => Err(refusal(data, p, device)),
        _ => Ok(()),
    }
}

/// The first project opening or booting a device keeps it until project removal.
pub fn claim(data: &Path, project: &str, device: &str) -> Result<(), String> {
    claim_views(data, project, [device])
}

pub(super) fn claim_views<'a>(
    data: &Path,
    project: &str,
    devices: impl IntoIterator<Item = &'a str>,
) -> Result<(), String> {
    change(data, |all| {
        let mut changed = false;
        for device in devices {
            match all.get(device) {
                Some(p) if p != project => return Err(refusal(data, p, device)),
                Some(_) => {}
                None => {
                    all.insert(device.into(), project.into());
                    changed = true;
                }
            }
        }
        Ok(changed)
    })
}

pub(super) fn elsewhere(data: &Path, project: &str) -> Vec<String> {
    read(data)
        .into_iter()
        .filter_map(|(id, owner)| (owner != project).then_some(id))
        .collect()
}

/// Forgets the device only after Brigadier's AVD files were deleted.
pub(super) fn forget(data: &Path, device: &str) -> Result<(), String> {
    change(data, |all| Ok(all.remove(device).is_some()))
}

fn project_avds(data: &Path, project: &str, all: &Owners) -> Vec<String> {
    super::records::avds_added(data)
        .into_iter()
        .filter(|id| all.get(id).is_some_and(|owner| owner == project))
        .collect()
}

pub(crate) fn project_avd_count(data: &Path, project: &str) -> usize {
    project_avds(data, project, &read(data)).len()
}

pub(super) fn removed(data: &Path, project: &str) -> Result<(), String> {
    let mut delete = vec![];
    change(data, |all| {
        delete = project_avds(data, project, all);
        let before = all.len();
        all.retain(|id, owner| owner != project || delete.contains(id));
        Ok(all.len() != before)
    })?;
    delete
        .iter()
        .try_for_each(|name| super::setup::remove_avd(data, name))
}
