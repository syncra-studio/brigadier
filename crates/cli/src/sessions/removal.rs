//! Remove project's background half, after its checks: also what the daemon's start runs again.

use super::delete;
use brigadier_core::{self as core, projects, session::Chosen};
use brigadier_frames::procs;
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::Path;

/// Held while a Remove of project `id` runs, so the daemon's start resumes only one whose process
/// is gone, and a second Remove sees the first on its way: None while it's held.
pub(crate) fn live(data: &Path, id: &str) -> io::Result<Option<fs::File>> {
    let dir = projects::dir(data, id);
    fs::create_dir_all(&dir)?;
    brigadier_frames::take_lock(&dir.join("removing.lock"))
}

/// Remove project's work once it's marked as being removed: each session's delete, its notes'
/// chats, its trust entries, then the record. Also what the daemon's start runs again for one a
/// crash cut short, so it's finished, not undone [D35]; a failure clears the mark, as Remove's.
pub(crate) fn removal(data: &Path, project: &projects::Project) -> io::Result<Value> {
    let id = project.id.as_str();
    // Read under the mark, once the workers being made are in or refused: one that came between
    // would outlive its lead.
    let notes = crate::attach::note::folder(data, Some(id));
    let mut leads = projects::sessions(data, id)?;
    leads.extend(crate::attach::note::chats_in(data, &notes));
    crate::workers::settle_starts(data, &leads);
    let ids = projects::sessions(data, id)?;
    // New work in it is refused from the mark on, so busy is checked under that [D172]; here, so
    // one a crash cut short before this check stops no chat that began after its preview either.
    let all = procs::all();
    let chats = crate::attach::note::chats_in(data, &notes);
    let working = (ids.iter().chain(&chats))
        .filter(|s| super::busy(data, s, &all))
        .count();
    if working > 0 {
        projects::set_removing(data, id, false)?;
        return Err(io::Error::other(format!(
            "{working} of its chats {} working. Stop {} or let {} finish first.",
            if working == 1 { "is" } else { "are" },
            if working == 1 { "it" } else { "them" },
            if working == 1 { "it" } else { "them" },
        )));
    }
    // Each delete stops a host and commits and takes away a worktree, a few hundred ms: run side by
    // side, 16 at a time, as --check's reads [D463]. Sessions that share a folder or claim one hand
    // it on between them [D1080], so those go one by one once the rest are done.
    let alone = |s: &String| {
        core::load(data, s).is_ok_and(|spec| {
            Path::new(&spec.cwd) == core::worktrees::path(data, s)
                && core::share::others(data, &spec).is_empty()
                && core::folder::claims(&spec.dir).is_empty()
        })
    };
    let (apart, after): (Vec<&String>, Vec<&String>) = ids.iter().partition(|s| alone(s));
    let one = |s: &String| delete(data, s, &Chosen::All(false), "remove");
    let mut done = vec![];
    std::thread::scope(|t| {
        for chunk in apart.chunks(16) {
            let each: Vec<_> = (chunk.iter())
                .map(|&s| (s, t.spawn(move || one(s))))
                .collect();
            done.extend(
                each.into_iter()
                    .map(|(s, h)| (s, h.join().expect("remove thread"))),
            );
        }
    });
    done.extend(after.into_iter().map(|s| (s, one(s))));
    // A CLI may refuse a conversation while another session's fork of it remains, so what was
    // left tries once more after the rest have gone.
    for (s, reply) in &mut done {
        if reply.as_ref().is_ok_and(|r| r["ok"] == false) {
            *reply = one(s);
        }
    }
    let (mut kept, mut left) = (vec![], vec![]);
    for (s, reply) in done {
        match reply {
            Ok(reply) => {
                kept.extend(
                    reply["kept_branches"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .cloned(),
                );
                left.extend(reply["left"].as_array().into_iter().flatten().cloned());
            }
            // Nothing recorded yet, so nothing retries on its own.
            Err(e) => left.push(format!("{s}: {e}. Run Remove again.").into()),
        }
    }
    if left.is_empty()
        && let Err(e) = crate::attach::note::drop_chats(data, &notes)
    {
        left.push(format!("a note's chat: {e}. Run Remove again.").into());
    }
    if left.is_empty() {
        // The CLIs' own trust entries go back first; a failed one keeps its record and the
        // project, so Remove again retries it [D35, D166].
        match core::trust::restore(data, id).and_then(|()| projects::remove(data, id)) {
            Ok(()) => {
                let _ = crate::pins::drop_project(data, id);
                crate::sim::views::remove_project_home(data, id);
                let _ = core::spaces::drop_project(data, id);
                let _ = crate::spaces::drop_gone_folders(data);
                // Remove project home drafts and prune any dead Brigadier worktree metadata.
                let _ = fs::remove_file(data.join(format!("home-draft-{id}")));
                let _ = fs::remove_file(data.join(format!("home-tabs-{id}.json")));
                for entry in fs::read_dir(data.join("drafts"))
                    .into_iter()
                    .flatten()
                    .flatten()
                {
                    if entry
                        .file_name()
                        .to_string_lossy()
                        .ends_with(&format!("-{id}"))
                    {
                        let _ = fs::remove_file(entry.path());
                    }
                }
                let _ = core::worktrees::prune::prune_brigadier(data, Path::new(&project.folder));
                // Each adapter's own empty per-project folders (Claude's memory, its project
                // folder), by the main checkout's path, not any session's worktree [D212].
                let run = core::Run::own_login(&core::Spec {
                    cwd: project.folder.clone(),
                    ..Default::default()
                });
                for a in core::adapters::all() {
                    for dir in a.shared(&run) {
                        let _ = fs::remove_dir(&dir);
                    }
                }
                return Ok(json!({"ok": true, "repo": project.folder, "kept_branches": kept}));
            }
            Err(e) => left.push(e.to_string().into()),
        }
    }
    projects::set_removing(data, id, false)?;
    Ok(json!({"ok": false, "repo": project.folder, "kept_branches": kept, "left": left}))
}
