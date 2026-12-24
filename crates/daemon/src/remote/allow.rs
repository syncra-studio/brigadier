//! Phone allowlist: each request is rebuilt from allowed fields only, or refused with
//! "Not from the phone". Only [`Checked`] reaches `ops::serve` (`bridge`). Rows needing a fresh
//! signature carry `Need`; sub-tables live in `rows`, `terminal`, `settings`, `panel`, `voice`.

use super::Host;
pub(super) use super::flags::Flags;
use super::fresh::{self, Need};
use super::paths::has_files;
use super::send::{ADOPT, QUEUE_ADD, SEND, send_flags};
use serde_json::{Map, Value, json};
use std::cell::Cell;
use std::path::{Component, Path};

pub(super) const REFUSED: &str = "Not from the phone";
/// The most of a phone's `focus_set`, as JSON: a few short lines' worth (`message/context.rs`).
const FOCUS_MOST: usize = 8192;

/// A request that passed the table, as it is sent on. Its field is private: nothing else builds one.
pub(super) struct Checked(Value, Option<Need>);

impl Checked {
    pub(super) fn value(&self) -> &Value {
        &self.0
    }

    /// The fresh signature this command needs, if any (§4.2).
    pub(super) fn need(&self) -> Option<&Need> {
        self.1.as_ref()
    }
}

/// What the table needs about the device and the Mac's own rows.
pub(super) struct Ctx<'a> {
    pub(super) device: &'a str,
    pub(super) host: &'a Host,
    pub(super) data: &'a Path,
    /// The resolved path a [`super::paths::NOT_CANONICAL`] refusal tells the phone.
    pub(super) resolved: Cell<Option<String>>,
    /// The terminal this stream was granted, the session it was granted in, and whether its start
    /// passed (power (a), `terminal`).
    pub(super) term: Option<(String, String, bool)>,
}

pub(super) type Fail = &'static str;

impl Ctx<'_> {
    /// A session the daemon lists to this device: one of its own rows, never a field's say-so.
    pub(super) fn visible(&self, id: &str) -> Result<Value, Fail> {
        plain(id)?;
        (self.host.row)(id).ok_or(REFUSED)
    }

    pub(super) fn worker_of(&self, worker: &str, lead: &str) -> Result<(), Fail> {
        let row = self.visible(worker)?;
        (row["worker"]["parent"] == lead)
            .then_some(())
            .ok_or(REFUSED)
    }

    pub(super) fn project(&self, p: &str) -> Result<(), Fail> {
        plain(p)?;
        (self.host.project)(p).map(|_| ()).ok_or(REFUSED)
    }
}

pub(super) fn plain(id: &str) -> Result<(), Fail> {
    brigadier_core::check_id(id).map_err(|_| REFUSED)
}

/// A command's free text. The CLI finds a flag anywhere in its arguments (`crates/cli/src/lib.rs`
/// `flag`, `has`), so text that is one, as `queue <id> add --shell`, would pass as that flag.
pub(super) fn words(s: &str) -> Result<(), Fail> {
    (!s.starts_with("--")).then_some(()).ok_or(REFUSED)
}

pub(super) fn number(s: &str) -> Result<(), Fail> {
    s.parse::<u64>().map(|_| ()).map_err(|_| REFUSED)
}

pub(super) fn ids(list: &str) -> Result<(), Fail> {
    list.split(',').try_for_each(plain)
}

pub(super) fn json_of(s: &str) -> Result<Value, Fail> {
    serde_json::from_str(s).map_err(|_| REFUSED)
}

/// A request frame from a signed-in phone, after `hello`.
pub(super) fn check(cx: &Ctx, req: &Value) -> Result<Checked, Fail> {
    let op = req["op"].as_str().unwrap_or("");
    if matches!(op, "terminal" | "keys" | "resize" | "term_ack") {
        return super::terminal::check(cx, req).map(|v| Checked(v, None));
    }
    // sim.rs checks each sim op it lets through and refuses the rest.
    if op.starts_with("sim_") {
        return super::sim::check(cx, req).map(|v| Checked(v, None));
    }
    let mut out = Map::new();
    let mut need = None;
    out.insert("id".into(), req["id"].as_u64().ok_or(REFUSED)?.into());
    out.insert("op".into(), op.into());
    let mut copy = |key: &str, ok: &dyn Fn(&Value) -> bool| -> Result<(), Fail> {
        match &req[key] {
            Value::Null => Ok(()),
            v if ok(v) => {
                out.insert(key.into(), v.clone());
                Ok(())
            }
            _ => Err(REFUSED),
        }
    };
    let num = |v: &Value| v.is_u64();
    let text = |v: &Value| v.is_string();
    if matches!(op, "subscribe" | "thread") {
        copy("since", &|v| v.as_str().is_some_and(|s| s.len() <= 64))?;
    }
    let fields: &[&str] = match op {
        "subscribe" => {
            copy("partial", &|v| v.is_boolean())?;
            &["partial", "since"]
        }
        // `side`: a worker's thread beside its lead's, as the desktop's, the lead's left watched.
        "thread" | "peek" | "thread_unwatch" => {
            copy("from", &num)?;
            copy("to", &num)?;
            copy("side", &|v| v.is_boolean())?;
            out.insert("phone".into(), true.into());
            if op == "thread" { &["from", "to", "side", "since"] } else { &["from", "to", "side"] }
        }
        "thread_older" | "thread_around" | "thread_find" => {
            for key in ["before", "after", "n", "limit"] {
                copy(key, &num)?;
            }
            copy("query", &text)?;
            out.insert("phone".into(), true.into());
            &["before", "after", "n", "limit", "query"]
        }
        "mention" => super::lookup::mention(cx, req, &mut out)?,
        "paths" => super::lookup::paths(cx, req, &mut out)?,
        // The sidebar's search over message text, read only: what its hits name, the phone lists.
        "search" => {
            req["q"].as_str().ok_or(REFUSED)?;
            copy("q", &text)?;
            &["q"]
        }
        // What the phone shows in a visible session, so its next message is told that, not the Mac's.
        "focus_set" => {
            let focus = &req["focus"];
            (focus.is_object() && focus.to_string().len() <= FOCUS_MOST)
                .then_some(())
                .ok_or(REFUSED)?;
            out.insert("focus".into(), focus.clone());
            &["focus"]
        }
        // The Review tab's status watch of a session's own checkout; never a project's.
        "git" => &[],
        "run" => {
            let args: Vec<String> = (req["args"].as_array().ok_or(REFUSED)?.iter())
                .map(|a| a.as_str().map(String::from).ok_or(REFUSED))
                .collect::<Result<_, _>>()?;
            copy("receipt", &|v| v.as_str().is_some_and(|key| plain(key).is_ok()))?;
            out.insert("args".into(), json!(run(cx, args, true, &mut need)?));
            &["args", "act", "receipt"]
        }
        _ => return Err(REFUSED),
    };
    // The session a reading op names, visible to this device; `mention` names it `owner`.
    let session = match op {
        "subscribe" | "thread_unwatch" | "run" | "search" => None,
        "mention" | "paths" => Some(("owner", &req["owner"])),
        _ => Some(("session", &req["session"])),
    };
    if let Some((key, id)) = session {
        let id = id.as_str().ok_or(REFUSED)?;
        // The `@` menu of a visible session's draft or Home's.
        match op {
            "mention" => draft_target(cx, id)?,
            _ => drop(cx.visible(id)?),
        }
        out.insert(key.into(), id.into());
    }
    let known = ["id", "op", "args", "session"];
    let keys = req.as_object().ok_or(REFUSED)?.keys();
    if keys
        .into_iter()
        .any(|k| !known.contains(&k.as_str()) && !fields.contains(&k.as_str()))
    {
        return Err(REFUSED);
    }
    Ok(Checked(Value::Object(out), need))
}

/// The end of a terminal's watch, when its grant ends (`terminal`).
pub(super) fn stop(term: &str) -> Checked {
    Checked(
        json!({"id": 0, "op": "terminal", "session": term, "stop": true}),
        None,
    )
}

/// The draft a command names: a visible session, `@home`, or `@home:<known project>`.
pub(super) fn draft_target(cx: &Ctx, target: &str) -> Result<(), Fail> {
    match target.strip_prefix("@home") {
        Some("") => Ok(()),
        Some(rest) => cx.project(rest.strip_prefix(':').ok_or(REFUSED)?),
        None => cx.visible(target).map(drop),
    }
}

/// A `run` command as the phone may send it (§4.1 "Acting"), with `--slot <device>` added last
/// where the device's own draft slot applies (lane D, `crates/cli/src/attach/slot.rs`). `top` is
/// false for the command a `draft adopt` keeps to try again, which itself passes this table.
fn run(
    cx: &Ctx,
    mut args: Vec<String>,
    top: bool,
    need: &mut Option<Need>,
) -> Result<Vec<String>, Fail> {
    let a = |i: usize| args.get(i).map(String::as_str).ok_or(REFUSED);
    let n = args.len();
    let rest = |from: usize| args.get(from..).unwrap_or(&[]);
    let mut slot = false;
    match a(0)? {
        _ if super::settings::ours(&args) => *need = super::settings::row(cx, &args)?,
        "seen" if n == 3 || (n == 4 && a(3)? == "--unread") => {
            cx.visible(a(1)?)?;
            number(a(2)?)?;
        }
        "snooze" if n == 3 && (a(2)? == "--off" || number(a(2)?).is_ok()) => {
            drop(cx.visible(a(1)?)?)
        }
        "stop" if n == 2 => drop(cx.visible(a(1)?)?),
        // The sidebar's own marks on one visible session (`sidebar/actions.ts`), a label's [D28].
        "pin" if n == 2 || n == 3 && a(2)? == "--off"
            || n == 4 && a(2)? == "--at" && number(a(3)?).is_ok() =>
        {
            drop(cx.visible(a(1)?)?)
        }
        "space" | "folder" | "pins" => super::projects::space_or_folder(cx, &args)?,
        "restore" if n == 2 => drop(cx.visible(a(1)?)?),
        "label" if (n == 3 || n == 4 && a(3)? == "--off") && words(a(2)?).is_ok() => {
            drop(cx.visible(a(1)?)?)
        }
        "title" if n == 2 => words(a(1)?)?,
        "reconnect" if n == 3 && a(2)? == "--now" => drop(cx.visible(a(1)?)?),
        "rebirth" if n == 3 && a(2)? == "--go-on" => drop(cx.visible(a(1)?)?),
        "send" => {
            let id = a(1)?;
            cx.visible(id)?;
            words(a(2)?)?;
            let f = Flags::parse(rest(3), &SEND)?;
            plain(f.get("--cid").ok_or(REFUSED)?)?;
            f.get("--edited").map(plain).transpose()?;
            if send_flags(cx, id, &f)? {
                *need = fresh::power("paths", &args);
            }
            if let Some(from) = f.get("--from") {
                // Messaging a worker directly: `<id>` is a worker of the visible `--from`, as a steer.
                cx.worker_of(id, from)?;
                // Without the slot its files would come from the Mac's own draft: none, for now.
                let files = f
                    .get("--parts")
                    .map(has_files)
                    .transpose()?
                    .unwrap_or(false);
                if files || !f.has("--steer") || f.has("--draft") {
                    return Err(REFUSED);
                }
            } else {
                slot = true;
            }
        }
        "queue" => {
            let id = a(1)?;
            cx.visible(id)?;
            match (a(2)?, n) {
                ("add", _) => {
                    words(a(3)?)?;
                    let f = Flags::parse(rest(4), &QUEUE_ADD)?;
                    plain(f.get("--qid").ok_or(REFUSED)?)?;
                    f.get("--at").map(number).transpose()?;
                    if let Some(w) = f.get("--to") {
                        cx.worker_of(w, id)?;
                    }
                    // `!`: power (a), the line shown whole on the phone and signed as it is.
                    if f.has("--shell") {
                        if f.has("--to") || f.has("--parts") || f.has("--chips") {
                            return Err(REFUSED);
                        }
                        *need = fresh::power("shell", &args);
                    }
                    if send_flags(cx, id, &f)? {
                        *need = fresh::power("paths", &args);
                    }
                    slot = true;
                }
                ("remove" | "edit" | "steer", 4) => plain(a(3)?)?,
                // The stops its row showed: one since ends it.
                ("steer", 6) if a(4)? == "--stops" => {
                    plain(a(3)?)?;
                    number(a(5)?)?;
                }
                ("move", 5 | 6) => {
                    plain(a(3)?)?;
                    number(a(4)?)?;
                    rest(5).iter().try_for_each(|b| plain(b))?;
                }
                ("restore" | "resume", 3) => {}
                ("background", 4) => {
                    plain(a(3)?)?;
                    *need = fresh::power("shell", &args);
                }
                _ => return Err(REFUSED),
            }
        }
        "draft" => {
            draft_target(cx, a(1)?)?;
            slot = true;
            match a(2).ok() {
                None => {}
                Some("drop") if n == 4 => plain(a(3)?)?,
                // One naming a Mac path runs again only as power (e) allows now, signed afresh.
                Some("retry") if n == 4 => {
                    plain(a(3)?)?;
                    // None kept: refused, so one kept meanwhile never runs on this check.
                    let op = brigadier::kept_op(cx.data, a(1)?, cx.device, a(3)?).ok_or(REFUSED)?;
                    let paths = super::paths::kept(cx, a(1)?, &op)?.then_some("paths");
                    let settings = super::start::retry_names_login(cx, &op)?.then_some("settings");
                    let powers: Vec<_> = [paths, settings].into_iter().flatten().collect();
                    if !powers.is_empty() {
                        *need = fresh::powers(powers, &args);
                    }
                    // Run only as checked: the CLI compares it under the message's lock.
                    args.extend(["--kept".into(), json!(op).to_string()]);
                }
                Some("adopt") => {
                    plain(a(3)?)?;
                    let f = Flags::parse(rest(4), &ADOPT)?;
                    let kind = f.get("--kind").ok_or(REFUSED)?;
                    let op: Vec<String> =
                        serde_json::from_str(f.get("--op").ok_or(REFUSED)?).map_err(|_| REFUSED)?;
                    // A start is kept as its book holds it: checked as the phone sends one.
                    let op = match kind {
                        "start" => super::rows::booked(op, a(1)?, f.get("--draft"))?,
                        _ => op,
                    };
                    // A kept command is tried again with no one to sign it: none that needs a
                    // signature but a start, which this adopt then needs itself, signed afresh.
                    let mut signed = None;
                    // Refused as itself: a kept command's own answer (a path to sign) isn't given.
                    let kept = run(cx, op.clone(), false, &mut signed).map_err(|_| REFUSED)?;
                    if !top
                        || signed.is_some() && kind != "start"
                        || op.first().map(String::as_str) != Some(kind)
                        || kept != op
                    {
                        return Err(REFUSED);
                    }
                    json_of(f.get("--draft").ok_or(REFUSED)?)?;
                    f.get("--draft-rev").map(number).transpose()?;
                    // Signed as the start itself is: a folder's, a path's, under power (e).
                    *need = signed.and_then(|kept| fresh::powers(kept.powers, &args));
                }
                Some(words) => {
                    json_of(words)
                        .or_else(|_| words.is_empty().then_some(Value::Null).ok_or(REFUSED))?;
                    let f = Flags::parse(rest(3), &[("--base", true), ("--took", true)])?;
                    f.get("--base").map(number).transpose()?;
                    f.get("--took").map(ids).transpose()?;
                }
            }
        }
        "models" => {
            super::start::models(
                cx,
                &Flags::parse(
                    rest(1),
                    &[
                        ("--session", true),
                        ("--project", true),
                        ("--accounts", true),
                        ("--fresh", false),
                        ("--older", false),
                    ],
                )?,
            )?;
        }
        // The model a new chat there starts on: a tap's own, signed by none.
        "pick" => {
            let spec = [
                ("--project", true),
                ("--agent", true),
                ("--model", true),
                ("--effort", true),
                ("--fast", false),
            ];
            let f = Flags::parse(rest(1), &spec)?;
            f.get("--project").map(|p| cx.project(p)).transpose()?;
            plain(f.get("--agent").ok_or(REFUSED)?)?;
            words(f.get("--model").ok_or(REFUSED)?)?;
            f.get("--effort").map(plain).transpose()?;
        }
        "commands" => match a(1)? {
            // A pick of its `/` or `@` menu, for the likely picks: only an id, never a path.
            id if n == 4 && a(2)? == "picked" => {
                if id != "@home" {
                    cx.visible(id)?;
                }
                words(a(3)?)?;
            }
            "@home" => {
                let f = Flags::parse(rest(2), &[("--backend", true), ("--project", true)])?;
                plain(f.get("--backend").ok_or(REFUSED)?)?;
                f.get("--project").map(|p| cx.project(p)).transpose()?;
            }
            id if n == 2 => drop(cx.visible(id)?),
            // `/mcp`'s server list [D54].
            id if n == 3 && a(2)? == "servers" => drop(cx.visible(id)?),
            _ => return Err(REFUSED),
        },
        "rewind" => {
            cx.visible(a(1)?)?;
            plain(a(2)?)?;
            let f = Flags::parse(
                rest(3),
                &[
                    ("--preview", false),
                    ("--op", true),
                    ("--restore", false),
                    ("--undo", false),
                ],
            )?;
            let preview = f.has("--preview") && f.found_len() == 1;
            let undo =
                f.has("--op") && !(f.has("--restore") && f.has("--undo")) && !f.has("--preview");
            if !preview && !undo {
                return Err(REFUSED);
            }
        }
        "shell" if n == 4 && matches!(a(2)?, "output" | "stop") => {
            cx.visible(a(1)?)?;
            plain(a(3)?)?;
        }
        "answer" | "level" | "overnight" => *need = fresh::row(cx, &args, &mut slot)?,
        "screen" | "tabs" if super::screen::ours(&args) => *need = super::screen::row(cx, &args)?,
        "terminal" | "tabs" => *need = super::terminal::row(cx, &args)?,
        "host" | "mockup" => *need = super::panel::row(cx, &args)?,
        "workers" | "peers" => *need = super::workers::row(cx, &args)?,
        "voice" => *need = super::voice::row(cx, &args)?,
        "offer" => *need = super::offer::row(cx, &args)?,
        "schedule" => *need = super::schedule::row(cx, &args)?,
        // Feedback, the desktop's form sent through this computer [phone D43]: writing it starts an
        // agent and filing it posts as the user's own gh, so both are signed afresh. Signing in to
        // GitHub stays the Mac's (`sign-in` opens its code flow there).
        "feedback" => match (a(1)?, n) {
            ("account", 2) => {}
            ("context", 2) => *need = fresh::signed(&args),
            ("context", 3) => {
                cx.visible(a(2)?)?;
                *need = fresh::signed(&args);
            }
            ("sign-in", 2) => *need = fresh::signed(&args),
            ("sign-in", 3) if matches!(a(2)?, "wait" | "cancel") => {}
            ("write" | "file" | "prepare" | "post", 3) => {
                words(a(2)?)?;
                *need = fresh::signed(&args);
            }
            _ => return Err(REFUSED),
        },
        // Update [D6]: the user's tap, as on the desktop's card; a session's own checkout only.
        "source" if n == 3 && a(2)? == "update" => drop(cx.visible(a(1)?)?),
        "start" | "side" | "fork" | "attach" | "source" | "set" | "command" | "projects"
        | "draw" | "archive" | "rename" | "delete" | "chips" | "note" | "recover" => {
            super::rows::row(cx, &mut args, need, &mut slot)?
        }
        "jobs" => {
            cx.visible(a(1)?)?;
            match (a(2)?, n) {
                ("history", 3) => {}
                // A test copy's data folder, as its row gives it: absolute, no `..`, and only the
                // session's own processes on it ever go (`sessions/jobs.rs`).
                ("stop", 5 | 7) => {
                    let copy = args.get(6).map_or(Path::new("/"), Path::new);
                    let up = copy.components().any(|c| c == Component::ParentDir);
                    let bad = n == 7 && a(5)? != "--copy" || !copy.is_absolute() || up;
                    number(a(3)?).and(number(a(4)?))?;
                    (!bad && !a(n - 1)?.contains(char::is_control))
                        .then_some(())
                        .ok_or(REFUSED)?;
                }
                _ => return Err(REFUSED),
            }
        }
        _ => return Err(REFUSED),
    }
    if slot && top {
        args.extend(["--slot".into(), cx.device.into()]);
    }
    Ok(args)
}
