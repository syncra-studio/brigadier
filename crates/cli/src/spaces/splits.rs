//! `split put <json>` and `split delete <id>` (app/shared/splits.ts): chats shown side by side,
//! kept and settled by core's spaces/splits.rs. Each answers `{ok, rev}`.

use super::{chats, parse};
use crate::arg;
use brigadier_core::spaces::{self, Split, err};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let saved = match arg(args, 1)? {
        "put" => {
            let mut split: Split = parse(arg(args, 2)?, "split")?;
            let ids: Vec<String> = split.chats().cloned().collect();
            let chats = chats(data, &ids)?;
            spaces::change(data, |s| {
                let mut homes = chats.iter().map(|(id, p)| s.of_chat(id, p.as_deref()));
                let home = homes.next().unwrap_or_default().to_string();
                if homes.any(|space| space != home) {
                    return err("A split holds chats of one space.");
                }
                split.space = home;
                s.put_split(split)
            })?
        }
        "delete" => {
            let id = arg(args, 2)?;
            spaces::change(data, |s| {
                s.splits.retain(|split| split.id != id);
                Ok(())
            })?
        }
        _ => return err("usage: split put <json>|delete <id>"),
    };
    Ok(json!({"ok": true, "rev": saved.rev}))
}
