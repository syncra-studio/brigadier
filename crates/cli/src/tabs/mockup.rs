//! A mockup's tab group [D2066]: one browser tab per variant, each worked by its own worker, kept
//! as one group by the mockup's first worker.

use super::{CHAT, Tab, Tabs, check_target, file, lock, read, write};
use std::io;
use std::path::Path;

/// Edits `owner`'s tabs under its lock, written only if changed.
fn change(data: &Path, owner: &str, edit: impl FnOnce(&mut Tabs)) -> io::Result<()> {
    let _one = lock(data, owner)?;
    let path = file(data, owner);
    let was = read(&path);
    let mut now = was.clone();
    edit(&mut now);
    if !now.exists(&now.active) {
        now.active = CHAT.into();
    }
    if now != was {
        now.rev = was.rev + 1;
        write(&path, &now)?;
    }
    Ok(())
}

/// Mockup `group`'s tab group in `owner`'s strip: a tab for each variant's worker `(wid, its page)`
/// that has none in it, at the group's end, else the strip's, the first in front if `front`, the
/// user's Yes or Open [D2066]. A tab with no page yet waits on its worker's. A tab its worker
/// opened before it knew its mockup joins the group, and one it had closed is back for good, so
/// ⇧⌘T can't bring a second.
pub(crate) fn open(
    data: &Path,
    owner: &str,
    group: &str,
    workers: &[(String, Option<String>)],
    front: bool,
) -> io::Result<()> {
    let group = group.to_string();
    let end = |tabs: &[Tab]| {
        (tabs.iter().rposition(|t| t.group.as_ref() == Some(&group)))
            .map_or(tabs.len(), |at| at + 1)
    };
    change(data, owner, |now| {
        let opener = now.active.clone();
        for (wid, url) in workers {
            let driven = |t: &Tab| t.kind == "browser" && t.driver.as_deref() == Some(wid);
            now.closed.retain(|c| !driven(&c.tab));
            if now
                .tabs
                .iter()
                .any(|t| driven(t) && t.group.as_ref() == Some(&group))
            {
                continue;
            }
            let tab = match now.tabs.iter().position(driven) {
                Some(at) => now.tabs.remove(at),
                None => Tab {
                    id: format!("t-{}", crate::control::new_cid()),
                    kind: "browser".into(),
                    opener: opener.clone(),
                    target: url
                        .clone()
                        .filter(|u| check_target("browser", Some(u)).is_ok()),
                    driver: Some(wid.clone()),
                    ..Tab::default()
                },
            };
            let at = end(&now.tabs);
            now.tabs.insert(
                at,
                Tab {
                    group: Some(group.clone()),
                    ..tab
                },
            );
        }
        if front && let Some(first) = now.tabs.iter().find(|t| t.group.as_ref() == Some(&group)) {
            now.active = first.id.clone();
        }
    })
}

/// Variant worker `wid` reported its page: its tab opens on it, a redraw's new one too.
pub(crate) fn page(data: &Path, owner: &str, wid: &str, url: &str) -> io::Result<()> {
    check_target("browser", Some(url))?;
    change(data, owner, |now| {
        let mine = |t: &&mut Tab| {
            t.driver.as_deref() == Some(wid)
                && t.group.is_some()
                && t.target.as_deref() != Some(url)
        };
        if let Some(tab) = now.tabs.iter_mut().find(mine) {
            tab.target = Some(url.into());
        }
    })
}

/// Mockup worker `wid` was deleted: its tab of the mockup's group in `owner`'s strip goes, and
/// with the last one, the group.
pub(crate) fn gone(data: &Path, owner: &str, wid: &str) -> io::Result<()> {
    let mine = |t: &Tab| t.group.is_some() && t.driver.as_deref() == Some(wid);
    change(data, owner, |now| {
        now.tabs.retain(|t| !mine(t));
        now.closed.retain(|c| !mine(&c.tab));
    })
}

/// Whether mockup worker `wid`'s tab is open in `owner`'s strip: its dev server is kept while it is.
pub(crate) fn shows(_data: &Path, _owner: &str, _wid: &str) -> bool {
    true
}
