//! The allowlist's rows for the session's project's notes, as the desktop's note tab, notes column
//! and Save as note send them (`app/ui/src/note`; remote design §4.1, D51 parity) [beat-competitors
//! D51]. Reading and writing them is no grant: only a note's chat, which starts an agent, is signed
//! afresh (§4.2). Each goes with `--here`, so the CLI looks for its note in that folder alone, and
//! only while no link is in it (`brigadier::own_notes`). Home's (`@home`) only to list and read, as
//! the desktop's Notes page does one project at a time, or the notes of chats in no project [phone
//! D42]. Never an image by its Mac path (`--path`, power (e)), another note's images (`--from`) or
//! a reopened chat (`--open`).

use super::allow::{Ctx, Fail, Flags, REFUSED, plain};
use super::fresh::{self, Need};
use super::rows::MAX_B64;

/// Fixed positional count after `note <owner> <verb>`.
fn positionals(verb: &str) -> Result<usize, Fail> {
    match verb {
        "list" | "chats" => Ok(0),
        "read" | "delete" => Ok(1),
        "pin" | "rename" | "image" | "chat" => Ok(2),
        "write" => Ok(3),
        _ => Err(REFUSED),
    }
}

/// `note <id> …`, `--here` added; what its signature must name, if one is needed.
pub(super) fn row(cx: &Ctx, args: &mut Vec<String>) -> Result<Option<Need>, Fail> {
    let a = |i: usize| args.get(i).map(String::as_str).ok_or(REFUSED);
    let owner = a(1)?;
    let verb = a(2)?;
    let flag_start = 3 + positionals(verb)?;
    if args.len() < flag_start {
        return Err(REFUSED);
    }
    let count = if owner == "@home" {
        // `--project <id>` sits at the end of the flag tail; user positional args are never scanned.
        if args.len() >= flag_start + 2 && args[args.len() - 2] == "--project" {
            cx.project(a(args.len() - 1)?)?;
            args.len() - 2
        } else {
            args.len()
        }
    } else {
        cx.visible(owner)?;
        args.len()
    };
    brigadier::own_notes(cx.data, owner, args).ok_or(REFUSED)?;
    let mut need = None;
    match (verb, count) {
        ("list" | "chats", 3) => {}
        ("list", 5) if a(3)? == "--q" => {}
        ("read" | "delete", 4) => plain(a(3)?)?,
        // Kept on the revision read (`--base`).
        ("write", 6 | 8) => {
            plain(a(3)?)?;
            let f = Flags::parse(&args[6..count], &[("--base", true)])?;
            f.get("--base").map(plain).transpose()?;
        }
        // A photo from the phone, its bytes sent; the CLI checks they are an image.
        ("image", 7) if a(5)? == "--data" => {
            plain(a(3)?)?;
            let data = a(6)?;
            if !brigadier_core::message::notes::plain_name(a(4)?) || data.len() > MAX_B64 {
                return Err(REFUSED);
            }
        }
        ("pin", 5) if matches!(a(4)?, "on" | "off") => plain(a(3)?)?,
        ("rename", 5 | 7) => {
            plain(a(3)?)?;
            let f = Flags::parse(&args[5..count], &[("--base", true)])?;
            f.get("--base").map(plain).transpose()?;
        }
        // The note's chat, made on first use: it starts an agent, under a new id, never an existing
        // session's, which the note's delete would then delete with it.
        ("chat", 5..) => {
            plain(a(3)?)?;
            plain(a(4)?)?;
            let f = Flags::parse(
                &args[5..count],
                &[
                    ("--open", false),
                    ("--new", false),
                    ("--backend", true),
                    ("--model", true),
                    ("--effort", true),
                ],
            )?;
            if f.has("--open") {
                if f.found_len() != 1 {
                    return Err(REFUSED);
                }
                // The CLI checks this chat is bound to a note in this exact folder.
            } else {
                if brigadier_core::session_dir(cx.data, a(4)?).exists() {
                    return Err(REFUSED);
                }
                if owner == "@home" {
                    brigadier_core::adapters::get(f.get("--backend").ok_or(REFUSED)?)
                        .ok_or(REFUSED)?;
                    super::rows::model_id(f.get("--model").ok_or(REFUSED)?)?;
                    f.get("--effort").map(plain).transpose()?;
                } else if f.has("--backend") || f.has("--model") || f.has("--effort") {
                    return Err(REFUSED);
                }
            }
            need = fresh::signed(args);
        }
        _ => return Err(REFUSED),
    }
    args.push("--here".into());
    Ok(need)
}
