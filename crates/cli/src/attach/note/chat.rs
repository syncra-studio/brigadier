//! A note's side chats (`<note>.chat`), their session bindings, and launch argument builders.

use super::flags::Flags;
use crate::{models, remove};
use brigadier_core::{self as core, check_id, projects};
use std::path::{Path, PathBuf};
use std::{fs, io};

/// The note's side chats, oldest first.
pub(super) fn chats_of(dir: &Path, note: &str) -> Vec<String> {
    let kept = fs::read_to_string(dir.join(format!("{note}.chat"))).unwrap_or_default();
    (kept.lines().map(str::trim))
        .filter(|c| check_id(c).is_ok())
        .map(String::from)
        .collect()
}

/// The side chat the note shows, if it has one.
pub(super) fn chat_of(dir: &Path, note: &str) -> Option<String> {
    chats_of(dir, note).pop()
}

pub(super) fn set_chats(dir: &Path, note: &str, chats: &[String]) -> io::Result<()> {
    let path = dir.join(format!("{note}.chat"));
    match chats {
        [] => remove(&path),
        _ => core::write_atomic(&path, chats.join("\n").as_bytes()),
    }
}

/// Every side chat of a notes folder's notes, by note.
pub(super) fn all_chats(dir: &Path) -> Vec<(String, String)> {
    let mut all = vec![];
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.extension().is_some_and(|e| e == "chat")
            && let Some(note) = path.file_stem().and_then(|s| s.to_str())
        {
            all.extend(
                chats_of(dir, note)
                    .into_iter()
                    .map(|c| (note.to_string(), c)),
            );
        }
    }
    all
}

/// A side chat's spec as changed here: the note it builds, or the folders it works in.
pub(super) fn resave(spec: &core::Spec) -> io::Result<()> {
    core::write_atomic(
        &spec.dir.join("session.json"),
        serde_json::to_string_pretty(spec)?.as_bytes(),
    )
}

/// Whether session `chat` is a side chat of `note` in `dir`, as its own spec says:
/// an id in a `.chat` record alone is never trusted to show, reopen or delete a session.
pub(super) fn bound(data: &Path, dir: &Path, note: &str, chat: &str) -> bool {
    let Ok(spec) = core::load(data, chat) else {
        return false;
    };
    let at = spec.opts.get("note").map(PathBuf::from).unwrap_or_default();
    let real = |p: &Path| fs::canonicalize(p).ok();
    at.file_stem().is_some_and(|s| s == note)
        && at
            .parent()
            .and_then(real)
            .is_some_and(|p| Some(p) == real(dir))
}

/// Deletes the note's side chats, their workers with them, their record last, so a delete cut
/// short is done again.
pub(crate) fn drop_chat(data: &Path, dir: &Path, note: &str) -> io::Result<()> {
    for chat in chats_of(dir, note) {
        if bound(data, dir, note, &chat) {
            crate::workers::delete(data, &chat, &core::session::Chosen::All(false))?;
        }
    }
    remove(&dir.join(format!("{note}.chat")))
}

/// Every side chat of a notes folder's notes and their workers: Remove project checks and deletes
/// them [D922].
pub(crate) fn chats_in(data: &Path, dir: &Path) -> Vec<String> {
    let mut chats: Vec<String> = all_chats(dir).into_iter().map(|(_, c)| c).collect();
    let workers: Vec<_> = (chats.iter())
        .flat_map(|c| crate::workers::below_ids(data, c))
        // One deleted on its own keeps its record: no folder of it can be busy.
        .filter(|w| core::session_dir(data, w).join("session.json").exists())
        .collect();
    chats.extend(workers);
    chats
}

/// Every side chat of a notes folder's notes, for its project's removal.
pub(crate) fn drop_chats(data: &Path, dir: &Path) -> io::Result<()> {
    for (note, _) in all_chats(dir) {
        drop_chat(data, dir, &note)?;
    }
    Ok(())
}

/// What a side chat runs on: an agent, its model and effort, and the checkout it may read.
pub(super) type Pick = (String, Option<String>, Option<String>, Option<PathBuf>);

/// A session's: its next agent, model and effort, as Send as new takes them, reading its project's
/// folder, which outlives the session as the note does [D281, D282, D913].
pub(super) fn session_pick(data: &Path, src: &core::Spec) -> io::Result<Pick> {
    let f = core::fold(&src.dir, true)?.fold;
    let backend = models::next_agent(src, &f).to_string();
    let run = core::as_run(src, &f, &backend, None);
    let (model, effort) = match &f.picked {
        Some(p) => (Some(p.model.clone()), p.effort.clone()),
        None => (run.model.clone(), run.effort.clone()),
    };
    let list = projects::list(data)?;
    let reads = projects::of(src, &list, &mut projects::Roots::default())
        .and_then(|p| list.into_iter().find(|x| x.id == p))
        .map(|p| p.folder.into());
    Ok((backend, model, effort, reads))
}

/// Home's: what the new chat has picked, and its project's folder, if one is [D287].
pub(super) fn home_pick(data: &Path, flags: &Flags<'_>) -> io::Result<Pick> {
    let backend = flags
        .get("--backend")
        .ok_or_else(|| io::Error::other(crate::USAGE))?;
    let reads = flags
        .get("--project")
        .and_then(|p| projects::get(data, p).ok())
        .map(|p| p.folder.into());
    let opt = |name| flags.get(name).map(String::from);
    Ok((backend.into(), opt("--model"), opt("--effort"), reads))
}

/// The side chat's start, at Auto in the notes folder, reading the checkout [D281, D282].
pub(super) fn start_args(pick: Pick, dir: &Path, note: &Path, chat: &str) -> Vec<String> {
    let (backend, model, effort, reads) = pick;
    let path = |p: &Path| p.display().to_string();
    let mut args: Vec<String> = vec![
        "start".into(),
        chat.into(),
        "--backend".into(),
        backend,
        "--cwd".into(),
        path(dir),
        "--level".into(),
        "auto".into(),
        "--opt".into(),
        format!("note={}", path(note)),
    ];
    // A projectless chat's scratch folder may not be made yet: nothing to read there then.
    if let Some(reads) = reads.filter(|r| r.is_dir()) {
        args.extend(["--opt".into(), format!("reads={}", path(&reads))]);
    }
    for (name, value) in [("--model", model), ("--effort", effort)] {
        if let Some(v) = value {
            args.extend([name.into(), v]);
        }
    }
    args
}
