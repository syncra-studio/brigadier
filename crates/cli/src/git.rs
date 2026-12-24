//! `brigadier git`: a checkout's status as the panel gets it, and with `--watch` what changes after,
//! one line each, from the same watch the daemon runs [D71]. `brigadier source`: what the panel and
//! the Review tab ask of it, its diffs, its moves and its files [D1035, D1036, D1043, D1103].

use super::{arg, flag, has, heard};
use brigadier_core::folder;
use brigadier_core::git::diff::{self, Scope};
use brigadier_core::git::{self, Checkout, Status, Target, branch, files, watch::Watch};
use brigadier_core::message::MAX_BYTES;
use serde_json::{Value, json};
use std::io::{self, Write};
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::mpsc;

/// Whose checkout: `--project <id>` only right after the command, so a query that reads
/// `--project` stays text.
pub(super) fn target(args: &[String]) -> io::Result<(Target<'_>, usize)> {
    Ok(match arg(args, 1)? {
        "--project" => (Target::Project(arg(args, 2)?), 3),
        session => (Target::session(session), 2),
    })
}

pub(super) fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let (target, _) = target(args)?;
    let checkout = git::checkout(data, &target)?;
    let never = AtomicBool::new(false);
    if !has(args, "--watch") {
        let status = git::status(&checkout, &never)?;
        return Ok(json!({"ok": true, "n": 0, "git": status.json()}));
    }
    let (tx, rx) = mpsc::channel();
    let base = git::base_of(data, &target);
    let _watch = Watch::start(checkout, base, move |read| tx.send(read).is_ok());
    let (mut last, mut n) = (None::<Status>, 0u64);
    for read in rx {
        let status = match read {
            Ok(status) => status,
            Err(e) => {
                let mut stdout = io::stdout().lock();
                let line = json!({"error": e.to_string()});
                match heard(writeln!(stdout, "{line}").and_then(|()| stdout.flush()))? {
                    true => continue,
                    false => break,
                }
            }
        };
        let line = match last.as_ref().and_then(|old| status.delta(old)) {
            Some(mut delta) => {
                n += 1;
                delta["n"] = n.into();
                delta
            }
            None => json!({"ok": true, "n": 0, "git": status.json()}),
        };
        let mut stdout = io::stdout().lock();
        if !heard(writeln!(stdout, "{line}").and_then(|()| stdout.flush()))? {
            break;
        }
        last = Some(status);
    }
    Ok(Value::Null)
}

/// A session's base, and where its branch left it: Branch since base's start. A project or a
/// Local checkout has none [D1035].
fn since(
    data: &Path,
    target: &Target,
    checkout: &Checkout,
    stop: &AtomicBool,
) -> io::Result<(String, String)> {
    let base = match target {
        Target::Session(id) => brigadier_core::share::base(data, &brigadier_core::load(data, id)?),
        Target::Repo(..) => git::base_of(data, target),
        Target::Project(_) => None,
    };
    let base =
        base.ok_or_else(|| io::Error::other("This checkout has no base to compare with."))?;
    let since = diff::since(checkout, &base, stop)?;
    Ok((base, since))
}

/// The sessions busy in this folder, by core's one test [D172, D1021].
fn working(data: &Path, checkout: &git::Checkout) -> usize {
    let all = brigadier_frames::procs::all();
    (branch::sharing(data, checkout).iter())
        .filter(|id| super::sessions::busy(data, id, &all))
        .count()
}

pub(super) fn source(data: &Path, args: &[String]) -> io::Result<Value> {
    if let Some(reply) = super::last::route(data, args)? {
        return Ok(reply);
    }
    let reply = match (source_of(data, args), &args[target(args)?.1..]) {
        (Err(e), [verb, scope, ..]) if verb == "review" && git::not_repo(&e) => {
            return Ok(super::last::none(scope, "notGit", true));
        }
        (reply, _) => reply?,
    };
    Ok(super::last::briefed(data, args, reply))
}

fn source_of(data: &Path, args: &[String]) -> io::Result<Value> {
    let (target, at) = target(args)?;
    // A folder chat's card: the repos it changed [D494].
    if let ("repos", Target::Session(id)) = (arg(args, at)?, &target) {
        return Ok(json!({"ok": true, "repos": brigadier_core::folder::touched(data, id)?}));
    }
    if arg(args, at)? == "truth" {
        return Ok(
            json!({"ok": true, "truth": git::truth::state(data, &target, &AtomicBool::new(false))?}),
        );
    }
    // The card's "On <branch>, not <recorded>": Use this branch, Switch back [D1187].
    if let verb @ ("use-branch" | "switch-back") = arg(args, at)? {
        let Target::Session(id) = target else {
            return Err(io::Error::other(super::USAGE));
        };
        let all = brigadier_frames::procs::all();
        let busy = |id: &str| super::sessions::working(data, id, &all);
        let branch = match verb {
            "use-branch" => brigadier_core::worktrees::adopt::use_branch(data, id, &busy)?,
            _ => brigadier_core::worktrees::adopt::switch_back(data, id, &busy)?,
        };
        return Ok(json!({"ok": true, "branch": branch}));
    }
    // The card's Update: the base to its upstream, then the branch onto it [D6, D7].
    if arg(args, at)? == "update" {
        let Target::Session(id) = target else {
            return Err(io::Error::other(super::USAGE));
        };
        let all = brigadier_frames::procs::all();
        let busy = |id: &str| super::sessions::working(data, id, &all);
        let why = brigadier_core::worktrees::update::update(data, id, &busy)?;
        return Ok(json!({"ok": true, "why": why}));
    }
    if arg(args, at)? == "restore-checkout" {
        let Target::Session(id) = target else {
            return Err(io::Error::other(super::USAGE));
        };
        let all = brigadier_frames::procs::all();
        brigadier_core::worktrees::restore_missing(data, id, &|s| {
            super::sessions::working(data, &s.id, &all)
        })?;
        return Ok(json!({"ok": true}));
    }
    let stop = AtomicBool::new(false);
    // A folder chat's Files: its repos, each path under its repo's name [D776].
    let mut owned;
    let (checkout, args) = match &target {
        Target::Session(id)
            if matches!(
                arg(args, at)?,
                "files" | "find" | "folder" | "file" | "image" | "reveal" | "open"
            ) && folder::chat(&brigadier_core::load(data, id)?) =>
        {
            let names = folder::seen(data, id)?;
            let opened = &args[at + 1..];
            match arg(args, at)? {
                "files" => {
                    return Ok(
                        json!({"ok": true, "list": folder::files(data, id, opened, &stop)?}),
                    );
                }
                "find" => {
                    // shortcut: every repo is listed on each search; keep a listing if a big folder is slow.
                    let all: Vec<_> = (names.iter())
                        .filter_map(|n| Some((n.clone(), folder::checkout_of(data, id, n).ok()?)))
                        .collect();
                    let found = files::find_in(&all, arg(args, at + 1)?, &stop)?;
                    return Ok(json!({"ok": true, "found": found}));
                }
                _ => {
                    let (name, rest) = folder::split(&names, arg(args, at + 1)?)?;
                    owned = args.to_vec();
                    owned[at + 1] = rest.to_string();
                    (folder::checkout_of(data, id, name)?, &owned[..])
                }
            }
        }
        // A file opens where its links point: a plain folder's too, a no-project worker's in the
        // folder its edits go to [D388, C70].
        _ if matches!(arg(args, at)?, "file" | "image" | "reveal" | "open") => {
            (git::files_of(data, &target)?, args)
        }
        _ => (git::checkout(data, &target)?, args),
    };
    let word = |i: usize| arg(args, at + i);
    let from = |i: usize| args.get(at + i).map(String::as_str).filter(|w| *w != "-");
    let done = json!({"ok": true});
    Ok(match word(0)? {
        "review" if word(1)? == "branch" => {
            let (base, since) = since(data, &target, &checkout, &stop)?;
            let mut review = diff::list(&checkout, Scope::Branch(&since), &stop)?;
            (review["base"], review["since"]) = (base.into(), since.into());
            json!({"ok": true, "review": review})
        }
        "review" => {
            json!({"ok": true, "review": diff::list(&checkout, Scope::parse(word(1)?)?, &stop)?})
        }
        "review-file" if word(1)? == "branch" => {
            let (_, since) = since(data, &target, &checkout, &stop)?;
            let contents = diff::file(&checkout, Scope::Branch(&since), word(2)?, from(3), &stop)?;
            json!({"ok": true, "contents": contents})
        }
        "review-file" => {
            let contents =
                diff::file(&checkout, Scope::parse(word(1)?)?, word(2)?, from(3), &stop)?;
            json!({"ok": true, "contents": contents})
        }
        // Where the branch left its base now: Review looks again when it moves, which the watch doesn't see.
        "since" => {
            let (base, since) = since(data, &target, &checkout, &stop)?;
            json!({"ok": true, "base": base, "since": since})
        }
        // The Files tree, an ignored folder opened in it, and the filename search [D1002].
        "files" => {
            // A phone's: git's listing alone, skipping the ignored scan [beat-competitors D115].
            let list = match word(1).is_ok_and(|w| w == "--listed") {
                true => files::list_listed(&checkout, &stop)?,
                false => files::list(&checkout, &stop)?,
            };
            json!({"ok": true, "list": list})
        }
        // One read of the status, as the watch's first: a session read ahead [D1307].
        "status" => json!({"ok": true, "git": git::status(&checkout, &stop)?.json()}),
        "folder" => json!({"ok": true, "entries": files::folder(&checkout, word(1)?)?}),
        "find" => json!({"ok": true, "found": files::find(&checkout, word(1)?, &stop)?}),
        // A Files row's Reveal in Finder, kept inside the checkout [D1226] (proposed).
        "reveal" => {
            // "": the checkout itself, a folder chat's repo row [D776].
            let path = match word(1)? {
                "" => checkout.root.clone(),
                rel => git::inside(&checkout, rel)?,
            };
            if !crate::reveal(&path)?.success() {
                return Err(io::Error::other(format!("Couldn't reveal {}", word(1)?)));
            }
            done
        }
        // Review's Open in → Default app: the file with its own app, kept inside the checkout as `reveal` is.
        "open" => {
            if !crate::open(git::inside(&checkout, word(1)?)?)?.success() {
                return Err(io::Error::other(format!("Couldn't open {}", word(1)?)));
            }
            done
        }
        "file" => {
            let known = flag(args, "--known");
            let mut file = git::read_file(&checkout, word(1)?, has(args, "--whole"), known)?;
            file["ignored"] = files::ignored(&checkout, word(1)?).into();
            json!({"ok": true, "file": file})
        }
        // A markdown file's own image in the viewer, or a PDF the viewer shows [D146], read inside the checkout as
        // `file` is, as a `data:` URL.
        "image" => {
            use std::io::Read;
            let path = git::inside(&checkout, word(1)?)?;
            let ext = (path.extension().and_then(|e| e.to_str())).map(str::to_ascii_lowercase);
            let mime = match ext.as_deref() {
                Some("png") => "image/png",
                Some("jpg" | "jpeg") => "image/jpeg",
                Some("gif") => "image/gif",
                Some("webp") => "image/webp",
                Some("svg") => "image/svg+xml",
                Some("pdf") => "application/pdf",
                _ => return Err(io::Error::other("This isn't an image to show.")),
            };
            let mut bytes = vec![];
            (std::fs::File::open(&path)?.take(MAX_BYTES + 1)).read_to_end(&mut bytes)?;
            if bytes.len() as u64 > MAX_BYTES {
                return Err(io::Error::other("This image is too large to show."));
            }
            let data = brigadier_frames::base64(&bytes);
            json!({"ok": true, "url": format!("data:{mime};base64,{data}")})
        }
        // The branch item [D1020, D1021, D1026, D1034].
        "branches" => {
            let mut read = branch::branches(&checkout)?;
            read["working"] = (!checkout.worktree && working(data, &checkout) > 0).into();
            json!({"ok": true, "branches": read})
        }
        verb @ ("switch" | "create") => {
            // No turn starts here meanwhile, and none is under way [D1021, D1082]: a turn starting
            // in a shared folder holds the fence until it's logged, so once it's held, who works
            // here is read whole.
            let _fence = branch::fence(data, &checkout.root)?;
            let all = brigadier_frames::procs::all();
            let sharing = branch::sharing(data, &checkout);
            if (sharing.iter()).any(|id| super::sessions::working(data, id, &all)) {
                return Err(io::Error::other(
                    "Branches can't switch while the agent is working.",
                ));
            }
            match verb {
                "switch" => branch::switch(&checkout, word(1)?, has(args, "--remote"), &stop)?,
                _ => branch::create(&checkout, word(1)?, flag(args, "--from"), &stop)?,
            }
            done
        }
        _ => return Err(io::Error::other(super::USAGE)),
    })
}
