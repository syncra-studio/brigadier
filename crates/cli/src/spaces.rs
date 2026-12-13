//! `space` and `folder` (app/shared/spaces.ts): the user's spaces and folders, kept and settled by
//! core's spaces.rs. Each answers `{ok, rev}`; the daemon pushes the lists before it.

use crate::arg;
use brigadier_core::projects::{self, Roots};
use brigadier_core::spaces::{self, Folder, Live, Saved, Space, Spot, err};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::io;
use std::path::Path;

const USAGE: &str =
    "usage: space add|edit|order|delete|put|fold …, folder add|edit|move|delete|put …";

fn parse<T: DeserializeOwned>(raw: &str, what: &str) -> io::Result<T> {
    serde_json::from_str(raw).map_err(|e| io::Error::other(format!("bad {what}: {e}")))
}

/// A field of an edit, when given: null clears it.
fn field<T: DeserializeOwned>(edit: &Value, key: &str) -> io::Result<Option<T>> {
    match edit.get(key) {
        None => Ok(None),
        Some(v) => serde_json::from_value(v.clone())
            .map(Some)
            .map_err(|e| io::Error::other(format!("bad {key}: {e}"))),
    }
}

/// Each chat named, with its project; one that isn't there refuses them all.
fn chats(data: &Path, ids: &[String]) -> io::Result<Vec<(String, Option<String>)>> {
    let (list, mut roots) = (projects::list(data)?, Roots::default());
    ids.iter()
        .map(|id| {
            spaces::check_id(id)?;
            match spaces::project_of(data, id, &list, &mut roots)? {
                Some(project) => Ok((id.clone(), project)),
                None => err(format!("no session {id:?}")),
            }
        })
        .collect()
}

/// Puts the chats in `f`, each one it takes; one it doesn't refuses them all.
fn put(s: &mut Saved, f: &Folder, chats: &[(String, Option<String>)]) -> io::Result<()> {
    if f.live.is_some() && !chats.is_empty() {
        return err("A live folder fills itself.");
    }
    if let Some((id, _)) = chats.iter().find(|(id, p)| !s.reaches(f, id, p.as_deref())) {
        return err(format!(
            "{id} can't go in \"{}\": it's in another space or project.",
            f.name
        ));
    }
    for (id, _) in chats {
        s.within.insert(id.clone(), f.id.clone());
    }
    Ok(())
}

/// Folders gone, deleted or with their project, take their favorites' pins.
pub(crate) fn drop_gone_folders(data: &Path) -> io::Result<()> {
    let folders = spaces::read(data)?.folders;
    crate::pins::drop_where(data, |each| match each {
        crate::pins::Pin::Folder { folder, .. } => !folders.iter().any(|f| &f.id == folder),
        _ => false,
    })
}

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let saved = match (args[0].as_str(), arg(args, 1)?) {
        ("space", "add") => {
            let mut space: Space = parse(arg(args, 2)?, "space")?;
            spaces::check_id(&space.id)?;
            space.name = spaces::name(&space.name, "space")?;
            spaces::check_look(&space)?;
            spaces::change(data, |s| {
                if s.has(&space.id) {
                    return err(format!("space id {} is taken", space.id));
                }
                s.spaces.push(space);
                Ok(())
            })?
        }
        ("space", "edit") => {
            let (id, edit) = (arg(args, 2)?, parse::<Value>(arg(args, 3)?, "edit")?);
            spaces::change(data, |s| {
                let Some(space) = s.spaces.iter_mut().find(|x| x.id == id) else {
                    return err(format!("no space {id}"));
                };
                let mut next = space.clone();
                if let Some(name) = field::<String>(&edit, "name")? {
                    next.name = spaces::name(&name, "space")?;
                }
                if let Some(icon) = field::<Option<String>>(&edit, "icon")? {
                    next.icon = icon.filter(|i| !i.is_empty());
                }
                if let Some(colour) = field(&edit, "colour")? {
                    next.colour = colour;
                }
                if let Some(folded) = field(&edit, "folded")? {
                    next.folded = folded;
                }
                spaces::check_look(&next)?;
                *space = next;
                Ok(())
            })?
        }
        ("space", "order") => {
            let ids = &args[2..];
            let at = |id: &str| ids.iter().position(|x| x == id).unwrap_or(ids.len());
            spaces::change(data, |s| {
                let mut next = s.spaces.clone();
                next.sort_by_key(|x| at(&x.id));
                if next[0].id != s.first() {
                    spaces::hold_first(data, s)?;
                }
                s.spaces = next;
                Ok(())
            })?
        }
        // All it holds goes to the space before it, the first one's to the next.
        ("space", "delete") => {
            let id = arg(args, 2)?;
            spaces::change(data, |s| {
                let Some(at) = s.spaces.iter().position(|x| x.id == id) else {
                    return err(format!("no space {id}"));
                };
                if s.spaces.len() == 1 {
                    return err("The only space can't be deleted.");
                }
                if at == 0 {
                    spaces::hold_first(data, s)?;
                }
                let to = s.spaces[if at == 0 { 1 } else { at - 1 }].id.clone();
                for space in s.projects.values_mut().chain(s.chats.values_mut()) {
                    if space == id {
                        *space = to.clone();
                    }
                }
                for f in s.folders.iter_mut().filter(|f| f.space == id) {
                    f.space = to.clone();
                }
                s.spaces.remove(at);
                Ok(())
            })?
        }
        // A project, its chats and folders with it; or a loose chat alone.
        ("space", "put") => {
            let (space, kind, id) = (arg(args, 2)?, arg(args, 3)?, arg(args, 4)?);
            match kind {
                "project" => projects::get(data, id).map(drop)?,
                "chat" if chats(data, &[id.into()])?[0].1.is_some() => {
                    return err("It's in a project: it moves with its project.");
                }
                "chat" => {}
                _ => return err(USAGE),
            }
            spaces::change(data, |s| {
                if !s.has(space) {
                    return err(format!("no space {space}"));
                }
                match kind {
                    "project" => s.projects.insert(id.into(), space.into()),
                    _ => s.chats.insert(id.into(), space.into()),
                };
                Ok(())
            })?
        }
        ("space", "fold") => {
            let id = arg(args, 2)?;
            projects::get(data, id)?;
            let on = match arg(args, 3)? {
                "on" => true,
                "off" => false,
                _ => return err(USAGE),
            };
            spaces::change(data, |s| {
                match on {
                    true => s.folded.insert(id.into()),
                    false => s.folded.remove(id),
                };
                Ok(())
            })?
        }
        ("folder", "add") => {
            #[derive(Deserialize)]
            struct New {
                id: String,
                name: String,
                #[serde(flatten)]
                spot: Spot,
                #[serde(default)]
                live: Option<Live>,
            }
            let mut new: New = parse(arg(args, 2)?, "folder")?;
            spaces::check_id(&new.id)?;
            let name = spaces::name(&new.name, "folder")?;
            let held = chats(data, &args[3..])?;
            // A schedule's runs: in its project's group, its runs so far in it.
            let mut runs = vec![];
            if let Some(Live::Runs { schedule }) = &new.live {
                (new.spot.project, runs) = crate::schedules::runs_of(data, schedule)?;
                new.spot.parent = None;
            }
            if let Some(p) = &new.spot.project {
                projects::get(data, p)?;
            }
            spaces::change(data, |s| {
                if s.folder(&new.id).is_some() {
                    return err(format!("folder id {} is taken", new.id));
                }
                if let Some(p) = &new.spot.project {
                    new.spot.space = s.of_project(p).to_string();
                }
                let space = &new.spot.space;
                if (s.folders.iter()).any(|f| f.live.is_some() && f.live == new.live && (new.live != Some(Live::Pulls) || &f.space == space)) {
                    return err("That live folder is there already.");
                }
                let spot = s.spot(new.spot)?;
                let f = Folder {
                    id: new.id,
                    name,
                    space: spot.space,
                    project: spot.project,
                    parent: spot.parent,
                    place: spot.place,
                    open: true,
                    pinned: None,
                    live: new.live,
                };
                put(s, &f, &held)?;
                for run in runs {
                    // A loose run goes to the folder's space, as later ones do.
                    if f.project.is_none() {
                        s.chats.insert(run.clone(), f.space.clone());
                    }
                    s.within.insert(run, f.id.clone());
                }
                s.folders.push(f);
                Ok(())
            })?
        }
        ("folder", "edit") => {
            let (id, edit) = (arg(args, 2)?, parse::<Value>(arg(args, 3)?, "edit")?);
            let name = field::<String>(&edit, "name")?;
            let name = name.map(|n| spaces::name(&n, "folder")).transpose()?;
            let open = field::<bool>(&edit, "open")?;
            let pinned = field::<Option<u64>>(&edit, "pinned")?;
            spaces::change(data, |s| {
                let f = s.folder_mut(id)?;
                f.name = name.unwrap_or(f.name.clone());
                f.open = open.unwrap_or(f.open);
                f.pinned = pinned.unwrap_or(f.pinned);
                Ok(())
            })?
        }
        ("folder", "move") => {
            let (id, spot) = (arg(args, 2)?, parse::<Spot>(arg(args, 3)?, "spot")?);
            if let Some(p) = &spot.project {
                projects::get(data, p)?;
            }
            let (list, mut roots) = (projects::list(data)?, Roots::default());
            spaces::change(data, |s| {
                let spot = s.spot(spot)?;
                let below = s.below(id);
                if spot
                    .parent
                    .as_deref()
                    .is_some_and(|p| p == id || below.contains(&p.into()))
                {
                    return err("A folder can't go inside itself.");
                }
                let f = s.folder_mut(id)?;
                let from = std::mem::replace(&mut f.space, spot.space.clone());
                (f.project, f.parent, f.place) = (spot.project.clone(), spot.parent, spot.place);
                for b in &below {
                    let b = s.folder_mut(b)?;
                    (b.space, b.project) = (spot.space.clone(), spot.project.clone());
                }
                // To another space, the loose chats in it come along; the rest leave it.
                let mut moved = below.clone();
                moved.push(id.to_string());
                let members: Vec<String> = (s.within.iter())
                    .filter(|(_, f)| {
                        from != spot.space && spot.project.is_none() && moved.contains(f)
                    })
                    .map(|(chat, _)| chat.clone())
                    .collect();
                for chat in members {
                    if spaces::project_of(data, &chat, &list, &mut roots)
                        .is_ok_and(|p| p == Some(None))
                    {
                        s.chats.insert(chat, spot.space.clone());
                    }
                }
                Ok(())
            })?
        }
        // Its chats and folders go up a level.
        ("folder", "delete") => {
            let id = arg(args, 2)?;
            let saved = spaces::change(data, |s| {
                let up = s.folder_mut(id)?.parent.clone();
                for f in s
                    .folders
                    .iter_mut()
                    .filter(|f| f.parent.as_deref() == Some(id))
                {
                    f.parent = up.clone();
                }
                s.within.retain(|_, f| match &up {
                    Some(up) if f == id => {
                        *f = up.clone();
                        true
                    }
                    _ => f != id,
                });
                s.folders.retain(|f| f.id != id);
                Ok(())
            })?;
            drop_gone_folders(data)?;
            saved
        }
        ("folder", "put") if arg(args, 2)? == "--out" => {
            let held = chats(data, &args[3..])?;
            spaces::change(data, |s| {
                for (id, _) in &held {
                    s.within.remove(id);
                }
                Ok(())
            })?
        }
        ("folder", "put") => {
            let (id, held) = (arg(args, 2)?, chats(data, &args[3..])?);
            spaces::change(data, |s| {
                let f = s.folder_mut(id)?.clone();
                put(s, &f, &held)
            })?
        }
        _ => return err(USAGE),
    };
    Ok(json!({"ok": true, "rev": saved.rev}))
}
