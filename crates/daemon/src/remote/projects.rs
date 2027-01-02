//! A project's settings commands from the phone (Settings › Projects and chat project actions).

use super::allow::{Ctx, Fail, Flags, REFUSED, plain, words};
use super::fresh::{self, Need};
use std::path::Path;

/// Validates `projects ...` commands and returns the signature a write needs.
pub(super) fn row(cx: &Ctx, args: &[String]) -> Result<Option<Need>, Fail> {
    let a = |i: usize| args.get(i).map(String::as_str).ok_or(REFUSED);
    let n = args.len();
    let rest = |from: usize| args.get(from..).unwrap_or(&[]);
    let write = || Ok(fresh::power("settings", args));
    match n {
        // Its GitHub logins read (Rust keeps the one it finds, as on the Mac).
        3 if a(1)? == "accounts" => cx.project(a(2)?).map(|_| None),
        3 | 4 if a(1)? == "pin" => {
            cx.project(a(2)?)?;
            (n == 3 || a(3)? == "--off").then(write).ok_or(REFUSED)?
        }
        // Remove project, its preview read; the remove itself signed, as a change of its settings
        // (the phone confirms first). Its kept branches' delete stays the Mac's [D28].
        4 if a(1)? == "remove" && a(3)? == "--check" => cx.project(a(2)?).map(|_| None),
        3 if a(1)? == "remove" => cx.project(a(2)?).and_then(|_| write()),
        _ if a(1)? == "clone" => {
            words(a(2)?)?;
            let f = Flags::parse(
                rest(3),
                &[
                    ("--to", true),
                    ("--id", true),
                    ("--github", false),
                    ("--account", true),
                ],
            )?;
            plain(f.get("--id").ok_or(REFUSED)?)?;
            f.get("--account").map(plain).transpose()?;
            let to = Path::new(f.get("--to").ok_or(REFUSED)?);
            let name = to.file_name().and_then(|s| s.to_str()).ok_or(REFUSED)?;
            super::rows::inside(name)?;
            super::paths::outside(
                cx,
                to.parent().and_then(|p| p.to_str()).ok_or(REFUSED)?,
                None,
            )?;
            Ok(fresh::power("paths", args))
        }
        4.. if matches!(a(1)?, "drop-branches" | "put-branches") => {
            super::paths::outside(cx, a(2)?, None)?;
            for pair in rest(3) {
                let branch = if a(1)? == "put-branches" {
                    let (b, commit) = pair.rsplit_once('=').ok_or(REFUSED)?;
                    if !matches!(commit.len(), 40 | 64)
                        || !commit.bytes().all(|c| c.is_ascii_hexdigit())
                    {
                        return Err(REFUSED);
                    }
                    b
                } else {
                    pair
                };
                super::rows::reference(branch)?;
            }
            Ok(fresh::power("paths", args))
        }
        7 if a(1)? == "set" => {
            cx.project(a(2)?)?;
            let ok = a(3)? == "--default-agent"
                && super::start::valid_default_agent(a(4)?)
                && a(5)? == "--default-model"
                && super::start::valid_default_model(a(6)?);
            ok.then(write).ok_or(REFUSED)?
        }
        5 if a(1)? == "set" => {
            cx.project(a(2)?)?;
            let value = a(4)?;
            let flag = a(3)?;
            if matches!(flag, "--folder" | "--setup" | "--background" | "--include")
                || flag == "--icon" && value.starts_with("image:")
            {
                if matches!(flag, "--folder" | "--icon") {
                    super::paths::outside(cx, value.strip_prefix("image:").unwrap_or(value), None)?;
                } else {
                    let project =
                        brigadier_core::projects::get(cx.data, a(2)?).map_err(|_| REFUSED)?;
                    super::paths::outside(cx, &project.folder, None)?;
                    words(value)?;
                    if flag == "--include" {
                        for path in value.lines() {
                            super::rows::inside(path)?;
                        }
                    }
                }
                return Ok(fresh::power("paths", args));
            }
            let ok = match flag {
                "--name" => !value.trim().is_empty() && words(value).is_ok(),
                "--icon" => {
                    value.is_empty()
                        || value.starts_with("emoji:") && words(value).is_ok()
                        || value
                            .strip_prefix("tag:")
                            .is_some_and(|n| n.parse::<usize>().is_ok_and(|n| n < 10))
                }
                "--disallow" => plain(value).is_ok(),
                "--setup-minutes" => value.parse::<u64>().is_ok(),
                "--browser-profile" => value.is_empty() || plain(value).is_ok(),
                "--trusted" => matches!(value, "true" | "false"),
                "--branch-prefix" => {
                    words(value).is_ok() && !value.chars().any(char::is_whitespace)
                }
                "--github-account" => value.is_empty() || plain(value).is_ok(),
                "--default-agent" => super::start::valid_default_agent(value),
                "--default-model" => super::start::valid_default_model(value),
                // An existing worktree only one the project lists, as a start's `--cwd`.
                "--work-in" => match value.split_once(':') {
                    Some(("existing", path)) => super::rows::branches(cx, a(2)?)?["worktrees"]
                        .as_array()
                        .is_some_and(|l| l.iter().any(|w| w["path"] == path)),
                    _ => matches!(value, "worktree" | "local"),
                },
                _ => false,
            };
            ok.then(write).ok_or(REFUSED)?
        }
        _ => Err(REFUSED),
    }
}

/// Validates desktop-parity `space ...`, `folder ...` and `pins ...` sidebar organization commands from
/// mobile. The favorites it reads, reorders and removes; it adds none.
pub(super) fn space_or_folder(cx: &Ctx, args: &[String]) -> Result<(), Fail> {
    let a = |i: usize| args.get(i).map(String::as_str).ok_or(REFUSED);
    let n = args.len();
    let rest = |from: usize| args.get(from..).unwrap_or(&[]);
    let safe_json = |raw: &str| -> Result<serde_json::Value, Fail> {
        let v: serde_json::Value = serde_json::from_str(raw).map_err(|_| REFUSED)?;
        if v.get("icon")
            .and_then(|x| x.as_str())
            .is_some_and(|s| s.starts_with("image:"))
        {
            return Err(REFUSED);
        }
        Ok(v)
    };
    let pin = |id: &String| brigadier::check_pin_id(id).map_err(|_| REFUSED);
    if n == 1 && a(0)? == "pins" {
        return Ok(());
    }
    match (a(0)?, a(1)?) {
        ("pins", "order") if n >= 3 => rest(2).iter().try_for_each(pin)?,
        ("pins", "remove") if n == 3 => pin(&args[2])?,
        ("space", "add") if n >= 3 => {
            safe_json(a(2)?)?;
            for id in rest(3) {
                cx.project(id)?;
            }
        }
        ("space", "edit") if n == 4 => {
            plain(a(2)?)?;
            safe_json(a(3)?)?;
        }
        ("space", "order") if n >= 3 => {
            for id in rest(2) {
                plain(id)?;
            }
        }
        ("space", "delete" | "icon") if n == 3 => plain(a(2)?)?,
        ("space", "put") if n == 5 => {
            plain(a(2)?)?;
            match a(3)? {
                "project" => cx.project(a(4)?)?,
                "chat" => drop(cx.visible(a(4)?)?),
                _ => return Err(REFUSED),
            }
        }
        ("space", "fold") if n == 4 && matches!(a(3)?, "on" | "off") => cx.project(a(2)?)?,
        ("folder", "add") if n >= 3 => {
            safe_json(a(2)?)?;
            for id in rest(3) {
                cx.visible(id)?;
            }
        }
        ("folder", "edit" | "move") if n == 4 => {
            plain(a(2)?)?;
            safe_json(a(3)?)?;
        }
        // A pull requests folder's filter and the rows put away from it.
        ("folder", "pulls") if n >= 5 => {
            plain(a(2)?)?;
            let named = || {
                brigadier_core::host::qualified(a(4)?)
                    .map(drop)
                    .ok_or(REFUSED)
            };
            match a(3)? {
                "filter" if n == 5 => {
                    let known = matches!(a(4)?, "review" | "authored" | "involved" | "all");
                    known.then_some(()).ok_or(REFUSED)?;
                }
                "drafts" if n == 5 && matches!(a(4)?, "on" | "off") => {}
                "restore" if n == 5 && a(4)? == "all" => {}
                "restore" if n == 5 => named()?,
                "dismiss" => {
                    named()?;
                    let f = super::allow::Flags::parse(
                        rest(5),
                        &[
                            ("--head", true),
                            ("--failed", true),
                            ("--conflicts", false),
                            ("--unresolved", true),
                        ],
                    )?;
                    let hex = |h: &str| h.len() <= 64 && h.bytes().all(|b| b.is_ascii_hexdigit());
                    let count = |flag| f.get(flag).is_none_or(|n| n.parse::<u64>().is_ok());
                    let ok = f.get("--head").is_none_or(hex)
                        && count("--failed")
                        && count("--unresolved");
                    ok.then_some(()).ok_or(REFUSED)?;
                }
                _ => return Err(REFUSED),
            }
        }
        ("folder", "delete") if n == 3 => plain(a(2)?)?,
        ("folder", "put") if n >= 4 => {
            if a(2)? != "--out" {
                plain(a(2)?)?;
            }
            for id in rest(3) {
                cx.visible(id)?;
            }
        }
        _ => return Err(REFUSED),
    }
    Ok(())
}
