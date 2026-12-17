//! The allowlist's rows that start or fork an agent, attach files, read a checkout's diffs, files or
//! a project's branches, set a session's model, archive, rename or delete a session as
//! the desktop's sidebar does, add and drop the Review tab's comments, or add a project (remote design
//! §4.1, with msgs/w40-outline.md §R2's `source` rows) [beat-competitors D51]. A start, a side session,
//! a creating fork and a delete (it removes a worktree) need a fresh signature (§4.2); a path outside
//! the project (an image, a file, a chat's folder, a project's) is power (e).

use super::allow::{Ctx, Fail, Flags, REFUSED, draft_target, ids, json_of, plain, words};
use super::fresh::{self, Need};
use super::lock;
use super::paths::outside;
use brigadier_core::git::{self, Target, files};
use brigadier_core::{projects, worktrees};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

/// `MAX_BYTES` (`crates/core/src/message.rs`): the most one file may be, as base64.
pub(super) const MAX_B64: usize = (10 << 20) / 3 * 4 + 4;

/// A model id: permits `:` and `@` for tagged local/router models (e.g. `ollama/qwen:32b`),
/// matching `remote/settings.rs::model()`.
pub(super) fn model_id(m: &str) -> Result<(), Fail> {
    let ok = |c: char| c.is_ascii_alphanumeric() || "._/:@-".contains(c);
    (!m.is_empty() && !m.starts_with('-') && !m.contains("..") && m.chars().all(ok))
        .then_some(())
        .ok_or(REFUSED)
}

/// A branch or ref name: what git allows, never a flag or a way up.
pub(super) fn reference(r: &str) -> Result<(), Fail> {
    let ok = |c: char| c.is_ascii_alphanumeric() || "._/-".contains(c);
    (!r.is_empty() && !r.starts_with('-') && !r.contains("..") && r.chars().all(ok))
        .then_some(())
        .ok_or(REFUSED)
}

/// Last turn or a night, the scopes read between two captures (`crates/cli/src/last.rs`).
fn captured(scope: &str) -> bool {
    scope == "last" || scope.starts_with("night:")
}

/// A review's scope: a ref-like word, or a night by when it began and ended, `night:<ms>-<ms>`.
fn scope(s: &str) -> Result<(), Fail> {
    let digits = |d: &str| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit());
    match s.strip_prefix("night:") {
        Some(night) => (night
            .split_once('-')
            .is_some_and(|(a, b)| digits(a) && digits(b)))
        .then_some(())
        .ok_or(REFUSED),
        None => reference(s),
    }
}

/// A path inside a checkout, as its repository names it: relative, never going up.
pub(super) fn inside(path: &str) -> Result<(), Fail> {
    let p = Path::new(path);
    let down = p
        .components()
        .all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
    (!path.is_empty() && !path.starts_with('~') && !path.starts_with("--") && down)
        .then_some(())
        .ok_or(REFUSED)
}

/// The folder of `path`'s file where `owner`'s agent or one of its workers, any depth, made it: its
/// session folder's `tmp` or its checkout. Both are in the data folder, which a phone reads nothing
/// else of; a worker's screenshot its lead links to is there.
fn made_here(cx: &Ctx, owner: &str, path: &str) -> Option<PathBuf> {
    let canonical = |p: &Path| brigadier_frames::canonical(p).ok();
    let real = canonical(Path::new(path))?;
    let by = real
        .strip_prefix(canonical(&cx.data.join("sessions"))?)
        .ok()?;
    let by = by.components().next()?.as_os_str().to_str()?;
    let mut at = by.to_string();
    for _ in 0..8 {
        if at == owner {
            let dir = brigadier_core::session_dir(cx.data, by);
            let checkout = git::files_of(cx.data, &Target::Session(by)).ok();
            return [
                Some(brigadier_core::background::tmp(&dir)),
                checkout.map(|c| c.root),
            ]
            .into_iter()
            .flatten()
            .filter_map(|d| canonical(&d))
            .find(|d| real.starts_with(d));
        }
        at = cx.visible(&at).ok()?["worker"]["parent"].as_str()?.into();
    }
    None
}

/// A diff comment as the Review tab makes one (`app/shared/chips.ts` `Chip`), its own fields and
/// nothing else: the Mac's composer shows and quotes it, so a malformed one is never kept.
fn comment(raw: &str) -> Result<(), Fail> {
    let chip = json_of(raw)?;
    let c = &chip["comment"];
    let only = |v: &serde_json::Value, keys: &[&str]| {
        (v.as_object())
            .is_some_and(|o| o.len() == keys.len() && keys.iter().all(|k| o.contains_key(*k)))
    };
    let line = |k: &str| c[k].as_u64().filter(|n| *n > 0).ok_or(REFUSED);
    let ok = only(&chip, &["kind", "id", "on", "comment"])
        && only(
            c,
            &["id", "path", "side", "start", "end", "excerpt", "text"],
        )
        && chip["kind"] == "comment"
        && chip["on"] == "review"
        && chip["id"] == c["id"]
        && matches!(c["side"].as_str(), Some("additions" | "deletions"))
        && line("start")? <= line("end")?
        && c["excerpt"].is_string()
        && c["text"].as_str().is_some_and(|t| !t.trim().is_empty());
    if !ok {
        return Err(REFUSED);
    }
    plain(c["id"].as_str().ok_or(REFUSED)?)?;
    inside(c["path"].as_str().ok_or(REFUSED)?)
}

/// `paths {owner, paths}` (D81): which of an answer's words are the session's files and folders, for
/// the desktop's chips [D251], a path outside its checkout (whole, `~`, or one leading out of it)
/// too: power (e), every paired phone's [D55]. Each asked once, no git here: this runs
/// under the remote's lock.
pub(super) fn paths(
    cx: &Ctx,
    req: &Value,
    out: &mut Map<String, Value>,
) -> Result<&'static [&'static str], Fail> {
    let owner = req["owner"].as_str().ok_or(REFUSED)?;
    cx.visible(owner)?;
    let asked = (req["paths"].as_array().filter(|l| l.len() <= 200)).ok_or(REFUSED)?;
    let mut kept = std::collections::BTreeSet::new();
    for p in asked {
        kept.insert(p.as_str().ok_or(REFUSED)?);
    }
    out.insert("paths".into(), Value::from_iter(kept));
    out.insert("phone".into(), true.into());
    Ok(&["paths", "owner"])
}

/// Proposed: how long a phone's `paths` reuses its checkout's listing.
const LISTING: Duration = Duration::from_secs(3);

type Listing = Arc<Vec<(u8, String, bool)>>;
/// Each checkout's listing for the phones' `paths`, by its root, and when it was listed.
static LISTED: LazyLock<Mutex<HashMap<PathBuf, (Instant, Listing)>>> =
    LazyLock::new(Mutex::default);
/// The devices with a `paths` lookup running, until its thread ends: a closed stream frees nothing.
static LOOKING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

/// A phone's `paths`, on its lookup's thread, one at a time per device [D115].
pub(crate) fn lookup(data: &Path, device: &str, req: &Value) -> Value {
    struct Held(String);
    impl Drop for Held {
        fn drop(&mut self) {
            lock(&LOOKING).remove(&self.0);
        }
    }
    if !lock(&LOOKING).insert(device.into()) {
        return json!({"ok": false, "error": "busy"});
    }
    let _held = Held(device.into());
    let target = Target::Session(req["owner"].as_str().unwrap_or(""));
    let checkout = git::files_of(data, &target).ok();
    let listed = checkout.as_ref().and_then(listing);
    let listed = listed.as_ref().map(|l| l.as_slice());
    brigadier::mention::paths_in(data, req, checkout.as_ref(), listed, false)
}

/// `checkout`'s listing, as the `@` menu's, listed again once `LISTING` old.
fn listing(checkout: &git::Checkout) -> Option<Listing> {
    let mut kept = lock(&LISTED);
    kept.retain(|_, (at, _)| at.elapsed() < LISTING);
    if let Some((_, listed)) = kept.get(&checkout.root) {
        return Some(listed.clone());
    }
    drop(kept);
    let listed = Arc::new(files::mention(checkout, "", &AtomicBool::new(false)).ok()?);
    let fresh = (Instant::now(), listed.clone());
    lock(&LISTED).insert(checkout.root.clone(), fresh);
    Some(listed)
}

/// A `paths` reply as the phone gets it: no hit's Mac path (`at`) [D81, D115].
pub(super) fn found(frame: &mut Value) {
    let Some(found) = frame.get_mut("found").and_then(Value::as_object_mut) else {
        return;
    };
    for hit in found.values_mut() {
        let at = (hit.as_object_mut()).and_then(|h| h.remove("at"));
        let at = at.as_ref().and_then(Value::as_str).unwrap_or("");
        let root = at.strip_suffix(hit["path"].as_str().unwrap_or("-"));
        let real = |p: &str| std::fs::canonicalize(p).ok();
        if (root.and_then(real).zip(real(at))).is_some_and(|(r, a)| !a.starts_with(r)) {
            hit["outside"] = true.into();
        }
    }
}

fn folder_chat(cx: &Ctx, id: &str) -> bool {
    brigadier_core::load(cx.data, id).is_ok_and(|s| brigadier_core::folder::chat(&s))
}

/// A known project's local branches, read as `projects branches` reads them.
pub(super) fn branches(cx: &Ctx, p: &str) -> Result<serde_json::Value, Fail> {
    cx.project(p)?;
    let folder = projects::get(cx.data, p).map_err(|_| REFUSED)?.folder;
    worktrees::branches(cx.data, Path::new(&folder)).map_err(|_| REFUSED)
}

/// A kept start as Home's book holds it (`--home <draft>`, its draft not): as the phone sends one,
/// the adopt's `--draft` its own, for the start row to check.
pub(super) fn booked(
    mut op: Vec<String>,
    home: &str,
    draft: Option<&str>,
) -> Result<Vec<String>, Fail> {
    let at = (op.iter().skip(2).position(|x| x == "--home")).ok_or(REFUSED)? + 2;
    if op.get(at + 1).map(String::as_str) != Some(home) {
        return Err(REFUSED);
    }
    op.drain(at..at + 2);
    op.extend(["--draft".into(), draft.ok_or(REFUSED)?.into()]);
    Ok(op)
}

pub(super) fn row(
    cx: &Ctx,
    args: &mut Vec<String>,
    need: &mut Option<Need>,
    slot: &mut bool,
) -> Result<(), Fail> {
    let a = |i: usize| args.get(i).map(String::as_str).ok_or(REFUSED);
    let n = args.len();
    let rest = |from: usize| args.get(from..).unwrap_or(&[]);
    match a(0)? {
        // Start in a project, or a chat of its own (start.rs).
        "start" => super::start::start(cx, args, need, slot)?,
        "recover" if n == 2 => {
            cx.visible(a(1)?)?;
            *need = fresh::signed(args);
        }
        // Send as a new session; the replay form only on the user's tap. No slot: no files.
        "side" => {
            cx.visible(a(1)?)?;
            plain(a(2)?)?;
            *need = fresh::signed(args);
            let mut given = None;
            if n > 3 {
                let f = Flags::parse(rest(3), &SIDE)?;
                words(f.get("--text").ok_or(REFUSED)?)?;
                plain(f.get("--cid").ok_or(REFUSED)?)?;
                f.get("--qid").map(plain).transpose()?;
                given = f.get("--parts").map(String::from);
            }
            super::paths::side(cx, args, given.as_deref())?;
        }
        "fork" => {
            cx.visible(a(1)?)?;
            match a(2)? {
                "--check" if n == 4 => plain(a(3)?)?,
                // `--check` on the latest answer, a read too [beat-competitors D87].
                "--latest" if n == 3 => {}
                new => {
                    plain(new)?;
                    let f = Flags::parse(rest(3), &FORK)?;
                    plain(f.get("--at").ok_or(REFUSED)?)?;
                    let place = f.get("--where").unwrap_or("worktree");
                    if !matches!(place, "worktree" | "chat") {
                        return Err(REFUSED);
                    }
                    f.get("--fingerprint").map(plain).transpose()?;
                    match (f.get("--to"), f.get("--model")) {
                        (Some(b), Some(m)) => {
                            plain(b)?;
                            model_id(m)?;
                        }
                        (None, None) if !f.has("--effort") && !f.has("--fast") => {}
                        _ => return Err(REFUSED),
                    }
                    f.get("--effort").map(plain).transpose()?;
                    *need = fresh::signed(args);
                }
            }
        }
        "attach" => {
            // Home's files are the device's for every project: the CLI takes only bare `@home`.
            let owner = a(1)?;
            if owner.starts_with("@home:") {
                return Err(REFUSED);
            }
            draft_target(cx, owner)?;
            match (a(2)?, n) {
                ("add", _) => {
                    plain(a(3)?)?;
                    let name = a(4)?;
                    if name.contains(super::paths::CUTS) || name.starts_with('.') {
                        return Err(REFUSED);
                    }
                    words(name)?;
                    let f = Flags::parse(rest(5), &ATTACH)?;
                    f.get("--backend").map(plain).transpose()?;
                    f.get("--in").map(ids).transpose()?;
                    match (f.get("--data"), f.get("--path")) {
                        (Some(data), None) if data.len() <= MAX_B64 && !data.starts_with("--") => {}
                        // A plain file on the Mac (no device or pipe) by its path: power (e), as resolved.
                        (None, Some(path)) => {
                            outside(cx, path, None)?;
                            (std::fs::metadata(path).ok().filter(|m| m.is_file()))
                                .ok_or(REFUSED)?;
                            *need = fresh::power("paths", args);
                        }
                        _ => return Err(REFUSED),
                    }
                    *slot = true;
                }
                ("remove", 4) => {
                    plain(a(3)?)?;
                    *slot = true;
                }
                ("list", 3) => *slot = true,
                // An image in a reply: a file inside the checkout, links followed, as the CLI
                // finds it first; anything else only as its own canonical path, signed once
                // (power (e), step 1), so the CLI's search by name never reaches past it.
                ("view", 4) if !owner.starts_with('@') => {
                    let path = a(3)?;
                    let checkout = git::files_of(cx.data, &Target::Session(owner)).ok();
                    let found = (checkout.as_ref())
                        .and_then(|c| git::inside(c, path.trim_start_matches("./")).ok());
                    // The CLI reads `~/…` as the home folder before the checkout (`attach::named`).
                    if path.starts_with("~/") || !found.is_some_and(|at| at.is_file()) {
                        let own = made_here(cx, owner, path).or(checkout.map(|c| c.root));
                        outside(cx, path, own)?;
                        *need = fresh::power("paths", args);
                    }
                }
                _ => return Err(REFUSED),
            }
        }
        // Diffs, read only: a visible session or one of its repositories; `--project` only to
        // switch a project checkout's branch for a Local chat, signed afresh.
        "source" => {
            if n == 5 && a(1)? == "--project" && a(3)? == "switch" {
                cx.project(a(2)?)?;
                reference(a(4)?)?;
                *need = fresh::signed(args);
                return Ok(());
            }
            let target = a(1)?;
            // `<id>@<repo>`, as the CLI's `Target::session` splits it.
            let (session, repo) = target.split_once('@').unwrap_or((target, "x"));
            plain(repo)?;
            cx.visible(session)?;
            match (a(2)?, n) {
                ("status" | "truth" | "since" | "branches", 3) => {}
                // The Files tree and its filename search, from git's listing alone (`--listed`: what
                // it ignores left out, D115). A folder chat's stay the Mac's: a repo it hasn't claimed
                // is the project's own folder.
                ("files", 3) | ("find", 4) if target == session && !folder_chat(cx, session) => {
                    args.get(3).map(|q| words(q)).transpose()?;
                    if n == 3 {
                        args.push("--listed".into());
                    }
                }
                ("file", 4) if target == session && !folder_chat(cx, session) => {
                    inside(a(3)?)?;
                }
                ("use-branch" | "switch-back" | "restore-checkout", 3) if target == session => {
                    *need = fresh::signed(args);
                }
                ("switch", 4 | 5) if n == 4 || a(4)? == "--remote" => {
                    reference(a(3)?)?;
                    *need = fresh::signed(args);
                }
                ("create", 4 | 6) => {
                    reference(a(3)?)?;
                    if n == 6 {
                        if a(4)? != "--from" {
                            return Err(REFUSED);
                        }
                        reference(a(5)?)?;
                    }
                    *need = fresh::signed(args);
                }
                ("review", 4) => scope(a(3)?)?,
                ("review-file", 5 | 6) if !captured(a(3)?) => {
                    reference(a(3)?)?;
                    inside(a(4)?)?;
                    args.get(5).map(|r| inside(r)).transpose()?;
                }
                // Last turn's or a night's, read between its two captures.
                ("review-file", 7 | 8) if captured(a(3)?) => {
                    scope(a(3)?)?;
                    reference(a(4)?)?;
                    reference(a(5)?)?;
                    inside(a(6)?)?;
                    args.get(7).map(|r| inside(r)).transpose()?;
                }
                _ => return Err(REFUSED),
            }
        }
        // The CLI checks the agent is set up, and the model and effort against its list.
        "set" => {
            let row = cx.visible(a(1)?)?;
            let f = Flags::parse(rest(2), &SET)?;
            plain(f.get("--op").ok_or(REFUSED)?)?;
            let agent = f.get("--agent").ok_or(REFUSED)?;
            brigadier_core::adapters::get(agent).ok_or(REFUSED)?;
            model_id(f.get("--model").ok_or(REFUSED)?)?;
            f.get("--effort").map(plain).transpose()?;
            let login = f.get("--account").filter(|a| !a.is_empty());
            login.map(plain).transpose()?;
            // Another agent or login ("Switch to X?") signed; its own only while still its as it
            // runs; a look at connections changes nothing [D225, D226].
            let look = f.has("--look");
            if look {
                if row["backend"] == agent {
                    args.push("--same".into());
                }
            } else if row["backend"] == agent && f.get("--account").is_none() {
                args.push("--same".into());
            } else {
                *need = fresh::signed(args);
            }
        }
        // The new chat's branch pick and the icon the desktop shows [D27], read only.
        "projects" if n == 3 && matches!(a(1)?, "branches" | "icon") => cx.project(a(2)?)?,
        // Add project, as the desktop adds a folder: power (e), the folder as resolved.
        "projects" if n == 5 && a(1)? == "add" && a(3)? == "--id" => {
            plain(a(4)?)?;
            outside(cx, a(2)?, None)?;
            *need = fresh::power("paths", args);
        }
        // Archive, as the sidebar's (`sidebar/actions.ts`): its `--named` workers only narrow which
        // of its finished workers lose their ignored files; lossless keeps them until delete.
        "archive" if n == 3 || (n == 4 && a(2)? == "--named=" && a(3)? == "--lossless") => {
            cx.visible(a(1)?)?;
            match a(2)?.strip_prefix("--named=") {
                Some("") => {}
                Some(named) => ids(named)?,
                None if a(2)? == "--check" => {}
                None => return Err(REFUSED),
            }
        }
        // Rust picks the branch's new name itself; `--branch` only pins the preview's (`-`: none).
        "rename" if n <= 5 => {
            cx.visible(a(1)?)?;
            words(a(2)?)?;
            match (args.get(3).map(String::as_str), args.get(4)) {
                (None, None) | (Some("--preview"), None) => {}
                (Some("--branch"), Some(b)) if b == "-" => {}
                (Some("--branch"), Some(b)) => reference(b)?,
                _ => return Err(REFUSED),
            }
        }
        // Delete's confirm reads whose workers it stops; the delete itself keeps the branch, as
        // the desktop's, and is signed afresh.
        "delete" if n == 3 && a(2)? == "--check" => drop(cx.visible(a(1)?)?),
        "delete" if n == 4 && a(2)? == "--branch" && a(3)? == "keep" => {
            cx.visible(a(1)?)?;
            *need = fresh::signed(args);
        }
        // What waits above the composer, and the Review tab's comments the desktop's panel/chips.ts
        // writes: one added, some dropped. The comment being written is the Mac's own (`draft`, one
        // a session), and a send takes its chips itself (`--chips`), so no `take` or `back`.
        "chips" => {
            cx.visible(a(1)?)?;
            match (args.get(2).map(String::as_str), n) {
                (None, _) => {}
                (Some("add"), 4) => comment(a(3)?)?,
                (Some("drop"), 4..) => rest(3).iter().try_for_each(|id| plain(id))?,
                _ => return Err(REFUSED),
            }
        }
        "note" => *need = super::notes::row(cx, args)?,
        // An instant command the agent lists: the CLI refuses any other name.
        "command" if n == 3 => {
            cx.visible(a(1)?)?;
            plain(a(2)?)?;
        }
        _ => return Err(REFUSED),
    }
    Ok(())
}

const ATTACH: [(&str, bool); 4] = [
    ("--backend", true),
    ("--in", true),
    ("--data", true),
    ("--path", true),
];
const SIDE: [(&str, bool); 4] = [
    ("--text", true),
    ("--cid", true),
    ("--qid", true),
    ("--parts", true),
];
const FORK: [(&str, bool); 7] = [
    ("--at", true),
    ("--where", true),
    ("--fingerprint", true),
    ("--to", true),
    ("--model", true),
    ("--effort", true),
    ("--fast", false),
];
const SET: [(&str, bool); 7] = [
    ("--agent", true),
    ("--model", true),
    ("--effort", true),
    ("--fast", false),
    ("--op", true),
    ("--account", true),
    ("--look", false),
];
