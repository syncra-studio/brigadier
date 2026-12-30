//! `note <id> read <note> [--first] | write <note> <head> <body> --base <rev> [--from <note>] | image (images.rs) | list | delete <note> | move <note> <project or ""> |
//! chat <note> <chat-id> [--new | --open] | chats`, `--project <p>` on Home's: the project's notes,
//! one Markdown file each in its notes folder, so they outlive its sessions; chats in no project
//! share one [D244, D913, D921]. As the old app's pages: `# <head>`,
//! then the body. The app names a note; it's kept once written, and emptied it goes, so no blank
//! note is ever listed. A note's revision is a hash of its file, and a write based on an older one
//! is refused, so the note's side chat and the user's typing never overwrite each other [D281].
//!
//! Its side chat is a session of its own, hidden from the sidebar, on the session's agent at Auto,
//! working in the notes folder and reading the project's. Its chats' ids are kept in `<note>.chat`,
//! one a line, the last the one it shows; they stay when its tab closes, for the History menu, and
//! go with the note or the project [D281, D282, D288]. Home's note has one too, on the new chat's
//! picked agent [D287].

mod chat;
mod flags;
mod images;
mod list;
mod moved;
mod names;

use crate::{HOME_DRAFT, arg, remove};
use brigadier_core::{self as core, check_id, message::MAX_BYTES, projects};
use chat::{
    all_chats, bound, chat_of, chats_of, home_pick, resave, session_pick, set_chats, start_args,
};
pub(crate) use chat::{chats_in, drop_chats, sweep as sweep_notes};
use flags::Flags;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::{fs, io};

pub(crate) use names::shown_name;
use names::{named, plain, short, split_head, title};

/// Per-directory advisory lock around read-modify-write note operations.
fn lock_dir(dir: &Path) -> io::Result<fs::File> {
    projects::lock(dir, ".lock")
}

/// A project's notes folder, removed with it [D920], or the one chats in no project share [D921].
pub(crate) fn folder(data: &Path, project: Option<&str>) -> PathBuf {
    project.map_or(data.join("notes"), |p| projects::dir(data, p).join("notes"))
}

/// The notes folder of a session's project, or Home's picked one (`--project`).
fn folder_of(data: &Path, owner: &str, flags: &Flags<'_>) -> io::Result<PathBuf> {
    let project = if owner == HOME_DRAFT {
        flags.get("--project").map(String::from)
    } else {
        let spec = core::load(data, owner)?;
        // A note's side chat: its note's folder, which no project's root holds [D922].
        if let Some(dir) = spec.opts.get("note").and_then(|n| Path::new(n).parent()) {
            return Ok(dir.to_path_buf());
        }
        projects::of(
            &spec,
            &projects::list(data)?,
            &mut projects::Roots::default(),
        )
    };
    if let Some(p) = &project {
        check_id(p)?;
    }
    Ok(folder(data, project.as_deref()))
}

/// Where a note's file is: in `dir`, still in its session waiting to move, or in another project's
/// folder (a Home note whose project was changed after); one not written yet, in `dir`.
fn locate(data: &Path, dir: &Path, note: &str) -> io::Result<PathBuf> {
    check_id(note)?;
    let name = format!("{note}.md");
    if dir.join(&name).exists() {
        return Ok(dir.join(name));
    }
    let others = (fs::read_dir(data.join("projects"))
        .into_iter()
        .flatten()
        .flatten())
    .map(|e| e.path().join("notes"))
    .chain([data.join("notes")]);
    Ok((moved::waiting(data, note).into_iter())
        .chain(others.map(|d| d.join(&name)))
        .find(|p| p.exists())
        .unwrap_or_else(|| dir.join(name)))
}

/// The project's notes as the notes column lists them, for the `@` menu and the agent's `notes`.
pub(crate) fn listed(data: &Path, owner: &str, project: Option<&str>) -> io::Result<Vec<Value>> {
    settle(data);
    let args: Vec<String> = project
        .map(|p| vec!["--project".into(), p.into()])
        .unwrap_or_default();
    let parsed = Flags::parse(&args)?;
    let dir = folder_of(data, owner, &parsed)?;
    Ok(list::run(data, &dir, None, true)["notes"]
        .as_array()
        .cloned()
        .unwrap_or_default())
}

/// A note of `owner`'s project by its id: its file and text; None if it has none.
pub(crate) fn text_of(
    data: &Path,
    owner: &str,
    note: &str,
) -> io::Result<Option<(PathBuf, String)>> {
    let empty = Flags::parse(&[])?;
    let path = locate(data, &folder_of(data, owner, &empty)?, note)?;
    Ok(fs::read_to_string(&path).ok().map(|text| (path, text)))
}

/// Resolves `-` (stdin), piped stdin, or `--file <path>` for `brigadier notes add` in the caller's
/// shell before sending to the daemon.
pub(crate) fn resolve_input(mut args: Vec<String>) -> Vec<String> {
    use std::io::IsTerminal;
    if args.get(1).map(String::as_str) != Some("add") || args.iter().any(|a| a == "--help") {
        return args;
    }
    let pos: Vec<usize> = (2..args.len()).filter(|&i| args[i] != "--json").collect();
    if pos.is_empty() || matches!(args[pos[0]].as_str(), "--file" | "-") {
        return args;
    }
    if pos.len() == 3 && args[pos[1]] == "--file" {
        if let Ok(raw) = fs::File::open(&args[pos[2]]).and_then(text_in) {
            args[pos[1]] = raw;
            args.remove(pos[2]);
        }
        return args;
    }
    let dash = (pos.len() == 2 && args[pos[1]] == "-").then(|| pos[1]);
    if dash.is_none() && !(pos.len() == 1 && !io::stdin().is_terminal()) {
        return args;
    }
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(text_in(io::stdin()));
    });
    match rx.recv_timeout(std::time::Duration::from_secs(5)) {
        Ok(Ok(text)) => match dash {
            Some(i) => args[i] = text,
            None => args.push(text),
        },
        res => {
            let err = match res {
                Ok(Err(e)) => e.to_string(),
                _ => "timed out".into(),
            };
            match dash {
                Some(i) => {
                    args.splice(i..=i, ["--stdin".into(), err]);
                }
                None => args.extend(["--stdin".into(), err]),
            }
        }
    }
    args
}

/// A note's text from `from`. One over the limit may end mid-character: it goes on as read, for
/// `write` to say it's too long.
fn text_in(from: impl io::Read) -> io::Result<String> {
    use std::io::Read;
    let mut raw = Vec::new();
    from.take(MAX_BYTES + 1).read_to_end(&mut raw)?;
    match raw.len() as u64 > MAX_BYTES {
        true => Ok(String::from_utf8_lossy(&raw).into_owned()),
        false => String::from_utf8(raw).map_err(io::Error::other),
    }
}

/// Creates a new note in `me`'s project (or in none) through `write`, so locking, size limits and
/// list invalidation stay in one place.
pub(crate) fn add(data: &Path, me: &str, head: &str, body: &str) -> io::Result<Value> {
    if head.trim().is_empty() && body.trim().is_empty() {
        return Ok(json!({"ok": false, "error": "A note needs a title or text."}));
    }
    let id = brigadier_frames::system::uuid();
    let base = revision("");
    let args = ["note", me, "write", &id, head, body, "--base", &base].map(String::from);
    let reply = run(data, &args)?;
    if reply["ok"] != true {
        return Ok(reply);
    }
    let head = head.replace(['\r', '\n'], " ");
    let name = shown_name(&json!({"head": head, "title": reply["title"]}));
    let empty = Flags::parse(&[])?;
    let path = locate(data, &folder_of(data, me, &empty)?, &id)?;
    Ok(json!({"ok": true, "id": id, "name": name, "path": path}))
}

/// `owner`'s notes folder as a paired phone may use it: no link in it, nor on the way down to it
/// from the data folder, so nothing read or written there leads elsewhere; None otherwise. The
/// phone's commands carry `--here`, so a note is never looked for in another project's folder
/// [beat-competitors D51]. Home's with the project its command picks (`--project` in `args`) [phone D42].
// shortcut: checked, then used; a link an agent swaps in between is followed. Walk by fd if that matters.
pub fn own(data: &Path, owner: &str, args: &[String]) -> Option<PathBuf> {
    let parsed = Flags::parse(args).ok()?;
    let dir = folder_of(data, owner, &parsed).ok()?;
    flags::dir_safe(data, &dir, flags::target_note(args)).then_some(dir)
}

/// The images a note shows, whole paths in order, each with its alt text.
pub(crate) use images::shown as images_of;

/// Moves notes still in their sessions to their projects, as far as they can go now [D916].
pub(crate) fn settle(data: &Path) {
    let _ = moved::settle(data);
}

/// Whether a session still holds a note waiting to move.
pub(crate) use moved::holds;

/// A note's file as its head (the `# ` line: the emoji and title) and its body; a file that
/// doesn't start with one is all body.
fn split(text: &str) -> (&str, &str) {
    let (first, rest) = text.split_once('\n').unwrap_or((text, ""));
    let first = first.strip_suffix('\r').unwrap_or(first);
    match first.strip_prefix('#') {
        Some(head) if head.is_empty() || head.starts_with(' ') => {
            let rest = rest
                .strip_prefix("\r\n")
                .or_else(|| rest.strip_prefix('\n'))
                .unwrap_or(rest);
            (head.trim(), rest)
        }
        _ => ("", text),
    }
}

/// A note's name as shown and its emoji, "" for none.
pub(crate) fn name_of(text: &str) -> (String, &str) {
    (short(text), split_head(split(text).0).0)
}

/// The file for a head and body; an untitled body that starts with a heading keeps a bare `#`
/// above it, so it isn't read back as the title.
fn join(head: &str, body: &str) -> String {
    let head = head.replace(['\r', '\n'], " ");
    match head.trim() {
        "" if body.starts_with('#') => format!("#\n\n{body}"),
        "" => body.to_string(),
        head => format!("# {head}\n\n{body}"),
    }
}

pub(crate) fn revision(text: &str) -> String {
    let d = Sha256::digest(text.as_bytes());
    let n = u64::from_be_bytes(d[..8].try_into().unwrap());
    format!("{n:016x}")
}

fn read_text(path: &Path) -> io::Result<String> {
    match fs::read_to_string(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(String::new()),
        read => read,
    }
}

fn shown(text: &str) -> Value {
    let (head, body) = split(text);
    json!({"head": head, "body": body, "revision": revision(text), "title": short(text)})
}

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let id = arg(args, 1)?;
    let verb = arg(args, 2)?;
    let flags = Flags::parse(args)?;
    // `--here` (a paired phone's): only this folder's notes, never one found in another, and no
    // move of notes waiting elsewhere, which `own` didn't check.
    let here = flags.has("--here");
    if !here {
        settle(data);
    }
    let dir = folder_of(data, id, &flags)?;
    // Home's notes have no session yet: their side chat takes the new chat's pick [D287].
    let spec = (id != HOME_DRAFT)
        .then(|| core::load(data, id))
        .transpose()?;
    // A note's file, and the folder it and its chats' record are in.
    let at = |note: &str| -> io::Result<(PathBuf, PathBuf)> {
        let path = match here {
            true => check_id(note).map(|_| dir.join(format!("{note}.md")))?,
            false => locate(data, &dir, note)?,
        };
        Ok((path.parent().unwrap_or(&dir).to_path_buf(), path))
    };
    match verb {
        // One not written yet reads empty: a new note's tab.
        "read" => {
            let note = arg(args, 3)?;
            let (home, path) = at(note)?;
            let text = read_text(&path)?;
            // Its first read in a run of the app: no undo holds an image yet.
            if flags.has("--first") {
                images::sweep(&path, &text);
            }
            let mut reply = shown(&text);
            reply["ok"] = true.into();
            reply["chat"] = chat_of(&home, note)
                .filter(|c| bound(data, &home, note, c))
                .into();
            // The project it's in, "" for none, for the note's chip.
            reply["project"] = (home.strip_prefix(data.join("projects")).ok())
                .and_then(|p| p.iter().next()?.to_str())
                .unwrap_or_default()
                .into();
            Ok(reply)
        }
        "write" => {
            let (note, head, body) = (arg(args, 3)?, arg(args, 4)?, arg(args, 5)?);
            let (home, path) = at(note)?;
            let mut text = join(head, body);
            if text.len() as u64 > MAX_BYTES {
                return Ok(json!({"ok": false, "error": "This note is too long to keep."}));
            }
            let _lock = if home.exists() || !text.trim().is_empty() {
                Some(lock_dir(&home)?)
            } else {
                None
            };
            // Changed since the app read it (its side chat, say): refused with what it holds now.
            let now = read_text(&path)?;
            if flags
                .get("--base")
                .is_some_and(|base| base != revision(&now))
            {
                let mut reply = shown(&now);
                reply["ok"] = false.into();
                reply["conflict"] = true.into();
                return Ok(reply);
            }
            // Kept as a note of its own, with its own copies of its images.
            if let Some(from) = flags.get("--from") {
                text = images::copied(&path, &at(from)?.1, &text)?;
            }
            images::dropped(&path, &now, &text);
            if text.trim().is_empty() {
                remove(&path)?;
                chat::emptied(&home, note)?;
            } else {
                fs::create_dir_all(&home)?;
                core::write_atomic(&path, text.as_bytes())?;
            }
            list::invalidate(&path);
            Ok(json!({"ok": true, "title": short(&text), "revision": revision(&text)}))
        }
        "delete" => {
            let note = arg(args, 3)?;
            let (home, path) = at(note)?;
            if home.exists() {
                let _lock = lock_dir(&home)?;
                // A phone's, which doesn't finish a move (`settle`): not while a chat it records is
                // a session that doesn't name it yet, so the move's record isn't lost.
                let moving =
                    |c: &String| core::load(data, c).is_ok() && !bound(data, &home, note, c);
                if here && chats_of(&home, note).iter().any(moving) {
                    return Ok(
                        json!({"ok": false, "error": "This note is still moving. Try again on your Mac."}),
                    );
                }
                chat::delete(data, &home, note, &path)?;
            } else {
                crate::pins::drop_note(data, note)?;
            }
            Ok(json!({"ok": true}))
        }
        "image" => {
            let (_, path) = at(arg(args, 3)?)?;
            images::add(data, &dir, &path, arg(args, 4)?, &flags)
        }
        // The note's side chat, made on first use under the app's id, anew with --new, or one of
        // the project's earlier ones reopened here with --open [D288].
        "chat" => {
            let (note, chat) = (arg(args, 3)?, arg(args, 4)?);
            let (dir, path) = at(note)?;
            check_id(chat)?;
            let lock = lock_dir(&dir)?;
            let mut mine = chats_of(&dir, note);
            if flags.has("--open") {
                // Its spec first, then the records: one cut short between is found again here.
                let here =
                    |was: &str| bound(data, &dir, was, chat) || bound(data, &dir, note, chat);
                let had: Vec<String> = (all_chats(&dir).into_iter())
                    .filter_map(|(was, c)| (c == chat && was != note).then_some(was))
                    .collect();
                if !had.iter().any(|was| here(was))
                    && !(mine.iter().any(|c| c == chat) && here(note))
                {
                    return Err(io::Error::other("not one of this project's side chats"));
                }
                let mut moved = core::load(data, chat)?;
                moved.opts.insert("note".into(), path.display().to_string());
                resave(&moved)?;
                mine.retain(|c| c != chat);
                mine.push(chat.into());
                set_chats(&dir, note, &mine)?;
                // Out of every other note's record, a retry's leftovers too.
                for was in had {
                    let mut theirs = chats_of(&dir, &was);
                    theirs.retain(|c| c != chat);
                    set_chats(&dir, &was, &theirs)?;
                }
                return Ok(json!({"ok": true, "chat": chat}));
            }
            // One whose start was refused, or that was deleted since, is made anew.
            if !flags.has("--new")
                && let Some(kept) = mine.last().filter(|c| bound(data, &dir, note, c))
            {
                return Ok(json!({"ok": true, "chat": kept}));
            }
            let pick = match &spec {
                Some(spec) => session_pick(data, spec)?,
                None => home_pick(data, &flags)?,
            };
            // A model a rule bars is refused before anything is made, as Send as new's [D388 Q10].
            if let Err(e) = crate::routing::launch(
                data,
                &dir.display().to_string(),
                &pick.0,
                pick.1.as_deref(),
                pick.2.as_deref(),
            ) {
                return Ok(json!({"ok": false, "result": "refused", "error": e}));
            }
            // Kept first: a start cut short is still found, and deleted, with the session.
            fs::create_dir_all(&dir)?;
            mine.push(chat.into());
            set_chats(&dir, note, &mine)?;
            drop(lock);
            let started = crate::run(data, &start_args(pick, &dir, &path, chat))?;
            // Refused before anything was made: not kept, so the note shows no chat that isn't.
            if started["ok"] == false && core::load(data, chat).is_err() {
                let _lock = lock_dir(&dir)?;
                let mut latest = chats_of(&dir, note);
                latest.retain(|c| c != chat);
                set_chats(&dir, note, &latest)?;
                return Ok(started);
            }
            Ok(json!({"ok": true, "chat": chat}))
        }
        "chats" => {
            let chats: Vec<String> = all_chats(&dir).into_iter().map(|(_, c)| c).collect();
            Ok(json!({"ok": true, "chats": chats}))
        }
        // The newest first, as the old New tab's Recents.
        "list" => Ok(list::run(data, &dir, flags.get("--q"), !here)),
        // A favorite, the same as the sidebar's.
        "pin" => {
            let note = arg(args, 3)?;
            match arg(args, 4)? == "on" {
                true => {
                    let (home, path) = at(note)?;
                    crate::pins::add_note(data, &home, note, &fs::read_to_string(path)?)?;
                }
                false => crate::pins::drop_note(data, note)?,
            }
            Ok(json!({"ok": true}))
        }
        "move" if !here => {
            let (note, project) = (arg(args, 3)?, arg(args, 4)?);
            let to = Some(project).filter(|p| !p.is_empty());
            moved::to_project(data, &at(note)?.1, note, to)
        }
        // A new name in its `# ` line, its emoji kept; an empty one names it by its text again.
        "rename" => {
            let (note, name) = (arg(args, 3)?, arg(args, 4)?.replace(['\r', '\n'], " "));
            let (home, path) = at(note)?;
            let _lock = if home.exists() || !name.trim().is_empty() {
                Some(lock_dir(&home)?)
            } else {
                None
            };
            let now = read_text(&path)?;
            if flags
                .get("--base")
                .is_some_and(|base| base != revision(&now))
            {
                let mut reply = shown(&now);
                reply["ok"] = false.into();
                reply["conflict"] = true.into();
                return Ok(reply);
            }
            let (head, body) = split(&now);
            let (emoji, _) = split_head(head);
            let text = join(&format!("{emoji} {}", name.trim()), body);
            if text.trim().is_empty() {
                return Ok(json!({"ok": false, "error": "There's nothing in this note to name."}));
            }
            core::write_atomic(&path, text.as_bytes())?;
            list::invalidate(&path);
            Ok(json!({"ok": true, "title": short(&text), "revision": revision(&text)}))
        }
        _ => Err(io::Error::other(crate::USAGE)),
    }
}
