//! What a browser has open: its tabs, their groups and workspaces, and the sites pinned in it. Each
//! browser keeps these in a form of its own, and rewrites them while it runs.

mod arc;
mod chromium;
mod firefox;
mod safari;

pub(crate) use firefox::read_mozlz4;

use crate::{Error, Family, OpenTab, Profile, Readout, is_web, webkit};

pub(crate) fn read(profile: &Profile) -> Result<Readout<OpenTab>, Error> {
    match profile.family {
        Family::Chromium => match arc::read(profile) {
            Err(Error::NotFound(_)) => chromium::read(profile),
            read => read,
        },
        Family::Firefox if webkit::is(profile) => Err(Error::NotReadable(
            "the tabs Orion and DuckDuckGo have open",
        )),
        Family::Firefox => firefox::read(&profile.dir),
        Family::Safari => safari::read(profile),
    }
}

/// Adds one tab, in the folder the names of `path` that aren't empty make.
fn add(out: &mut Readout<OpenTab>, title: &str, url: &str, path: &[&str], pinned: bool) {
    if !is_web(url) {
        out.left.add("not_web", 1);
        return;
    }
    let named: Vec<&str> = path
        .iter()
        .copied()
        .filter(|name| !name.is_empty())
        .collect();
    out.items.push(OpenTab {
        title: title.to_owned(),
        url: url.to_owned(),
        folder: named.join(" / "),
        pinned,
    });
}

/// What to call the window at `index` of `count`: nothing when it is the only one.
fn window(index: usize, count: usize) -> String {
    if count > 1 {
        format!("Window {}", index + 1)
    } else {
        String::new()
    }
}
