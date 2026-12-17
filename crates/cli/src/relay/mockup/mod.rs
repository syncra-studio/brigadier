//! `brigadier mockup`: visual mockups (1–6 live pages of the real app on localhost, static images
//! or self-contained HTML pages), stored inside the session folder
//! (`sessions/<owner>/mockups/<mid>/`) and rendered inline in the chat thread + a clean
//! Preview/Compare tab.

mod detect;
mod gate;
mod setup;
mod words;

use crate::agent::refuse;
use crate::{owner, workers};
use brigadier_core::mockup::{self as record, Kind, Mockup, OptionItem, Viewport};
use brigadier_core::{self as core};
use gate::loopback;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::SystemTime;
pub use words::HELP;

const KEYS: [&str; 6] = ["A", "B", "C", "D", "E", "F"];
const TITLE_MAX: usize = 60;
/// What an HTML option may load from beside it: copied into its set's `assets/` and served there
/// (app/main/browser/mockupCheck.ts).
const ASSETS: [&str; 15] = [
    "css", "js", "mjs", "json", "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "woff", "woff2",
    "ttf", "otf",
];

/// The session that owns the mockup: for a worker, its lead's session so the card shows in the
/// user's thread and survives after the worker ends.
fn owner_session(data: &Path, me: &str) -> String {
    workers::link(data, me).map_or_else(|| me.to_string(), |link| link.parent)
}

/// A new mockup id, claimed by making its folder: another process's claim of the same id fails
/// here, so two workers posting at once never share, or clean up, one folder.
fn claim(dir: &Path) -> io::Result<String> {
    fs::create_dir_all(record::dir(dir))?;
    let mut at = brigadier_frames::log::now_ms();
    loop {
        let mid = format!("m-{at}");
        if !record::path(dir, &mid).exists() {
            match fs::create_dir(record::files_dir(dir, &mid)) {
                Ok(()) => return Ok(mid),
                Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
                Err(_) => {}
            }
        }
        at += 1;
    }
}

/// Whether `mid` is a mockup id: it names files.
fn valid(mid: &str) -> bool {
    let digits = mid.strip_prefix("m-").unwrap_or("");
    (1..=20).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit())
}

/// A replaced set's files and pictures, moved aside until its new ones are posted: each
/// `(where it was, where it is now)`.
fn set_aside(owner_dir: &Path, mid: &str) -> io::Result<Vec<(PathBuf, PathBuf)>> {
    let pictures = KEYS.map(|k| {
        owner_dir
            .join("attachments")
            .join(format!("mockup-{mid}-{k}"))
    });
    let mut moved = Vec::new();
    for was in [record::files_dir(owner_dir, mid)]
        .into_iter()
        .chain(pictures)
    {
        if !was.exists() {
            continue;
        }
        let aside = was.with_extension("was");
        let _ = fs::remove_dir_all(&aside);
        if let Err(e) = fs::rename(&was, &aside) {
            put_back(&moved);
            return Err(e);
        }
        moved.push((was, aside));
    }
    Ok(moved)
}

/// A replaced set's files and pictures back where they were: its new set wasn't posted.
fn put_back(moved: &[(PathBuf, PathBuf)]) {
    for (was, aside) in moved {
        let _ = fs::remove_dir_all(was);
        let _ = fs::rename(aside, was);
    }
}

/// Copies the files beside an HTML option that it may load (stylesheets, scripts, images,
/// fonts) into `to`, under the names its page asks for them by.
fn copy_assets(page: &Path, to: &Path) -> io::Result<()> {
    let Some(folder) = page.parent() else {
        return Ok(());
    };
    for entry in fs::read_dir(folder)?.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let served = !name.starts_with('.')
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
            && name
                .rsplit_once('.')
                .is_some_and(|(_, ext)| ASSETS.contains(&ext));
        if served && entry.file_type()?.is_file() {
            fs::create_dir_all(to)?;
            fs::copy(entry.path(), to.join(name))?;
        }
    }
    Ok(())
}

/// Detects whether a file is an HTML mockup or a static image still, returning `(Kind, ext)`.
fn detect_kind(path: &Path) -> Result<(Kind, &'static str), String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    match ext.as_str() {
        "html" | "htm" => Ok((Kind::Html, "html")),
        "png" => Ok((Kind::Image, "png")),
        "jpg" | "jpeg" => Ok((Kind::Image, "jpg")),
        "webp" => Ok((Kind::Image, "webp")),
        "gif" => Ok((Kind::Image, "gif")),
        "svg" => Ok((Kind::Image, "svg")),
        _ => Err(format!(
            "{} must be an .html file or an image (.png, .jpg, .webp, .gif, .svg).",
            path.display()
        )),
    }
}

struct ParsedOption {
    name: String,
    why: Option<String>,
    file: String,
}

fn stem_of(file: &str) -> String {
    Path::new(file)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Option")
        .to_string()
}

fn parse_option_spec(raw: &str) -> Result<ParsedOption, String> {
    let parts: Vec<&str> = raw.split('|').map(str::trim).collect();
    let (name, why, file) = match parts.as_slice() {
        [file] if !file.is_empty() => (String::new(), None, (*file).to_string()),
        [name, file] if !file.is_empty() => ((*name).to_string(), None, (*file).to_string()),
        [name, why, file] if !file.is_empty() => (
            (*name).to_string(),
            (!why.is_empty()).then(|| (*why).to_string()),
            (*file).to_string(),
        ),
        _ => {
            return Err(format!(
                "Invalid --option {raw:?}. Use \"<name>|<why>|<file>\" or \"<name>|<file>\"."
            ));
        }
    };
    Ok(ParsedOption {
        name: if name.is_empty() {
            stem_of(&file)
        } else {
            name
        },
        why,
        file,
    })
}

fn resolve_file(cwd: &Path, raw: &str) -> Result<PathBuf, String> {
    let p = Path::new(raw);
    let full = if p.is_absolute() {
        p.to_path_buf()
    } else {
        cwd.join(p)
    };
    let meta = fs::metadata(&full).map_err(|_| format!("File not found: {}", full.display()))?;
    if !meta.is_file() || meta.len() == 0 {
        return Err(format!(
            "File is empty or not a regular file: {}",
            full.display()
        ));
    }
    Ok(full)
}

fn cleanup(owner_dir: &Path, mid: &str, att_ids: &[String], replaced: Option<&Mockup>) {
    let _ = fs::remove_dir_all(record::files_dir(owner_dir, mid));
    // A replaced set keeps its record as it was.
    let _ = match replaced {
        Some(was) => record::write(owner_dir, was),
        None => fs::remove_file(record::path(owner_dir, mid)),
    };
    for att_id in att_ids {
        let _ = fs::remove_dir_all(owner_dir.join("attachments").join(att_id));
    }
}

fn save_attachment(
    session_dir: &Path,
    owner: &str,
    mid: &str,
    key: &str,
    ext: &str,
    bytes: &[u8],
    at: u64,
) -> io::Result<(String, String)> {
    let att_id = format!("mockup-{mid}-{key}");
    let to = session_dir.join("attachments").join(&att_id);
    fs::create_dir_all(&to)?;
    core::write_atomic(&to.join(format!("{key}.{ext}")), bytes)?;
    Ok((
        att_id.clone(),
        format!("/attachment/{owner}/{att_id}?v={at}"),
    ))
}

/// Agent command: `brigadier mockup …`.
pub(super) fn run(
    data: &Path,
    me: &str,
    arg: Option<&str>,
    value: &dyn Fn(&str) -> Option<String>,
) -> Value {
    let owner = owner_session(data, me);
    let owner_dir = core::session_dir(data, &owner);

    if arg == Some("list") {
        let all = record::all(&owner_dir);
        // What was picked comes from the thread's marks, as the app's Mockups tab has it.
        let thread = crate::a2ui::read(&owner_dir).unwrap_or_default();
        let text = record::listing(&all, thread.mockup_marks());
        let mockups = record::marked(all, thread.mockup_marks());
        return json!({"ok": true, "mockups": mockups, "text": text});
    }

    let Ok(spec) = core::load(data, me) else {
        return refuse("Could not load your session.");
    };
    let cwd = PathBuf::from(&spec.cwd);
    if arg == Some("setup") {
        return setup::run(&spec.dir, &cwd, value("--dir").as_deref());
    }

    // Collect options from `--option`, `--file`, or positional arg.
    let trimmed = |k| {
        value(k)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let mut parsed: Vec<ParsedOption> = Vec::new();
    if let Some(opts) = value("--option") {
        for line in opts.lines().map(str::trim).filter(|l| !l.is_empty()) {
            match parse_option_spec(line) {
                Ok(o) => parsed.push(o),
                Err(e) => return refuse(&e),
            }
        }
    }
    if let Some(file) = trimmed("--file") {
        let name = trimmed("--name").unwrap_or_else(|| stem_of(&file));
        parsed.push(ParsedOption {
            name,
            why: trimmed("--why"),
            file,
        });
    }
    if parsed.is_empty()
        && let Some(pos) = arg.map(str::trim).filter(|s| !s.is_empty())
    {
        match parse_option_spec(pos) {
            Ok(o) => parsed.push(o),
            Err(e) => return refuse(&e),
        }
    }
    if parsed.is_empty() {
        return refuse(
            "Pass at least one option with `--option \"<name>|<why>|<file or localhost URL>\"` or `--file <path>`.",
        );
    }
    if parsed.len() > KEYS.len() {
        return refuse("At most 6 mockup options per set.");
    }
    let app = setup::app(&spec.dir, &cwd);
    let html = |o: &ParsedOption| {
        !o.file.contains("://") && matches!(detect_kind(Path::new(&o.file)), Ok((Kind::Html, _)))
    };
    if value("--standalone").is_none()
        && let Some(app) = app.as_ref().filter(|_| parsed.iter().any(html))
    {
        return refuse(&gate::standalone(app));
    }
    let fixtures = match trimmed("--fixtures").map(|f| cwd.join(f)) {
        Some(f) if !f.is_dir() => return refuse(&format!("No folder at {}.", f.display())),
        Some(f) => Some(f),
        None => setup::existing(&spec.dir, &cwd, app.as_ref()),
    };

    // `--replace <mid>`: the set drawn again in place, under its id, its card's newest row.
    let replacing = match trimmed("--replace") {
        Some(mid) => match valid(&mid)
            .then(|| record::read(&record::path(&owner_dir, &mid)))
            .flatten()
        {
            Some(was) => Some(was),
            None => {
                return refuse(&format!(
                    "No mockup {mid} here: `brigadier mockup list` has them."
                ));
            }
        },
        None => None,
    };

    let title = match value("--title").map(|t| core::title::clean(&t)) {
        Some(Ok(t)) if t.chars().count() <= TITLE_MAX => t,
        Some(Ok(_)) => return refuse("--title must be 60 characters or fewer."),
        Some(Err(_)) => return refuse("--title cannot be empty."),
        None => (replacing.as_ref().map(|was| was.title.clone()))
            .or_else(|| parsed.first().map(|o| o.name.clone()))
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| "Mockup".into()),
    };

    let viewport = match value("--viewport")
        .as_deref()
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        None | Some("") | Some("desktop") => Viewport::Desktop,
        Some("mobile") => Viewport::Mobile,
        Some(other) => {
            return refuse(&format!(
                "--viewport takes desktop or mobile, not {other:?}."
            ));
        }
    };

    let recommended = value("--recommended")
        .map(|r| r.trim().to_ascii_uppercase())
        .filter(|r| !r.is_empty());

    let claimed = match &replacing {
        Some(was) => set_aside(&owner_dir, &was.id).map(|aside| (was.id.clone(), aside)),
        None => claim(&owner_dir).map(|mid| (mid, Vec::new())),
    };
    let at = brigadier_frames::log::now_ms();
    let (mid, aside) = match claimed {
        Ok(claimed) => claimed,
        Err(e) => return refuse(&format!("Could not create mockup folder: {e}")),
    };
    let dest_dir = record::files_dir(&owner_dir, &mid);
    if let Err(e) = fs::create_dir_all(&dest_dir) {
        put_back(&aside);
        return refuse(&format!("Could not create mockup folder: {e}"));
    }

    let mut created_atts: Vec<String> = Vec::new();
    let mut summary_warnings = Vec::new();
    let built = (|| -> Result<Mockup, String> {
        let mut items = Vec::with_capacity(parsed.len());
        for (idx, opt) in parsed.into_iter().enumerate() {
            let key = KEYS[idx].to_string();
            let (kind, file, path, url, shot) = if loopback(&opt.file) {
                (Kind::Url, String::new(), None, opt.file, None)
            } else if opt.file.contains("://") {
                return Err(format!("{} isn't a localhost preview.", opt.file));
            } else {
                let src = resolve_file(&cwd, &opt.file)?;
                let (kind, ext) = detect_kind(&src)?;
                let bytes =
                    fs::read(&src).map_err(|e| format!("Could not read {}: {e}", src.display()))?;
                if ext == "png" {
                    gate::drawn(&bytes).map_err(|e| {
                        format!("Option {key} was refused: {}.", e.trim_end_matches('.'))
                    })?;
                }
                let file_name = format!("{key}.{ext}");
                let dest = dest_dir.join(&file_name);
                fs::write(&dest, &bytes)
                    .map_err(|e| format!("Could not save {}: {e}", dest.display()))?;
                let path = Some(dest.to_string_lossy().to_string());
                if kind == Kind::Html {
                    copy_assets(&src, &dest_dir.join("assets")).map_err(|e| {
                        format!("Could not copy the files beside {}: {e}", src.display())
                    })?;
                    let url = format!("mockup://{owner}/{mid}/{key}?{at}");
                    (kind, file_name, path, url, None)
                } else {
                    let (att_id, att) =
                        save_attachment(&owner_dir, &owner, &mid, &key, ext, &bytes, at)
                            .map_err(|e| format!("Could not save image attachment: {e}"))?;
                    created_atts.push(att_id);
                    (kind, file_name, path, att.clone(), Some(att))
                }
            };
            let (shot, warnings) = if shot.is_some() {
                (shot, Vec::new())
            } else {
                let (png, warnings) = gate::capture(&url, viewport).map_err(|e| {
                    let e = e.trim_end_matches(['.', ' ']);
                    format!("Option {key} ({url}) was refused: {e}. Fix it and post the set again.")
                })?;
                let (att_id, att) =
                    save_attachment(&owner_dir, &owner, &mid, &key, "png", &png, at)
                        .map_err(|e| format!("Could not save option {key}'s picture: {e}"))?;
                created_atts.push(att_id);
                if !warnings.is_empty() {
                    summary_warnings.push(format!("{key}: {}", warnings.join("; ")));
                }
                (Some(att), warnings)
            };
            let recommended = recommended
                .as_deref()
                .is_some_and(|r| r == key || r == (idx + 1).to_string());
            items.push(OptionItem {
                key,
                name: opt.name,
                why: opt.why,
                kind,
                file,
                path,
                url,
                shot,
                recommended,
                warnings,
            });
        }
        let mockup = Mockup {
            id: mid.clone(),
            session: owner.clone(),
            title: title.clone(),
            viewport,
            items,
            at,
            worker: (me != owner).then(|| me.to_string()),
            fixtures: fixtures.map(|f| f.to_string_lossy().into_owned()),
        };
        record::write(&owner_dir, &mockup)
            .map_err(|e| format!("Could not save mockup record: {e}"))?;
        let note = json!({"event": "mockup", "id": mid, "mockup": mockup});
        let reply = owner::call(data, &owner, json!({"op": "note", "data": note}))
            .map_err(|e| format!("Could not post mockup to thread: {e}"))?;
        if reply["ok"] != true {
            let why = reply["error"]
                .as_str()
                .unwrap_or("the session refused the event");
            return Err(format!("Could not post mockup to thread: {why}"));
        }
        Ok(mockup)
    })();
    let mockup = match built {
        Ok(m) => m,
        Err(e) => {
            cleanup(&owner_dir, &mid, &created_atts, replacing.as_ref());
            put_back(&aside);
            return refuse(&e);
        }
    };
    for (_, was) in &aside {
        let _ = fs::remove_dir_all(was);
    }

    let mut lines = vec![format!(
        "{} mockup \"{title}\" ({}) inline in the chat ({} {}).",
        if replacing.is_some() {
            "Replaced"
        } else {
            "Shown"
        },
        mockup.id,
        mockup.items.len(),
        if mockup.items.len() == 1 {
            "option"
        } else {
            "options"
        }
    )];
    for item in &mockup.items {
        lines.push(format!(
            "- {} · {}: {}",
            item.key,
            item.name,
            item.path.as_deref().unwrap_or(&item.url)
        ));
    }
    if !summary_warnings.is_empty() {
        lines.push(format!("Warnings: {}", summary_warnings.join(" | ")));
    }
    json!({"ok": true, "mockup": mockup, "text": lines.join("\n")})
}

/// A call's mockup id and option key, checked: they name files.
fn named(args: &[String]) -> io::Result<(&str, &str)> {
    let mid = args.get(3).map(String::as_str).unwrap_or("");
    let key = args.get(4).map(String::as_str).unwrap_or("");
    if !valid(mid) {
        return Err(io::Error::other("Invalid mockup id."));
    }
    if !KEYS.contains(&key) {
        return Err(io::Error::other("Invalid option key."));
    }
    Ok((mid, key))
}

/// App & mobile RPC:
/// - `brigadier mockup <session>` -> list session's mockups
/// - `brigadier mockup <session> page <mid> <key>` -> return raw HTML of an HTML option (mobile)
/// - `brigadier mockup <session> alive <mid> <key>` -> whether a live option's server still answers
/// - `brigadier mockup <session> send <text> --cid <cid> [--no-answer]` -> Build's message, as `send`
pub(crate) fn app(data: &Path, args: &[String]) -> io::Result<Value> {
    let session = args.get(1).map(String::as_str).unwrap_or("");
    core::check_id(session)?;
    let dir = core::session_dir(data, session);
    match args.get(2).map(String::as_str) {
        None => Ok(json!({"ok": true, "mockups": record::all(&dir)})),
        Some("page") => {
            let (mid, key) = named(args)?;
            let file = record::files_dir(&dir, mid).join(format!("{key}.html"));
            let html = fs::read_to_string(&file)?;
            Ok(json!({"ok": true, "html": html}))
        }
        Some("alive") => {
            let (mid, key) = named(args)?;
            let mockup = record::read(&record::path(&dir, mid));
            let alive = (mockup.as_ref().and_then(|m| m.option(key)))
                .is_some_and(|o| o.kind == Kind::Url && gate::alive(&o.url));
            Ok(json!({"ok": true, "alive": alive}))
        }
        // Build's message: from older clients, as any plain message, it answers a question waiting, never queues behind
        // it. `--no-answer`: the card it was for closed, so it answers nothing else waiting, a question or a plan.
        Some("send") => {
            let answer = !args.iter().any(|a| a == "--no-answer");
            let send: Vec<String> = [&["send".into(), session.into()], &args[3..]].concat();
            let send: Vec<String> = send.into_iter().filter(|a| a != "--no-answer").collect();
            crate::send::message(data, &send, answer)
        }
        Some(other) => Err(io::Error::other(format!(
            "Unknown mockup subcommand: {other}"
        ))),
    }
}

/// Watches a session's `mockups/` folder for changes and returns the full sorted list when updated.
#[derive(Default)]
pub struct Watch {
    seen: HashMap<String, Option<SystemTime>>,
}

impl Watch {
    pub fn changed(&mut self, data: &Path, session: &str, force: bool) -> Option<Vec<Mockup>> {
        let dir = core::session_dir(data, session);
        let mdir = record::dir(&dir);
        let mut current: HashMap<String, Option<SystemTime>> = HashMap::new();
        for entry in fs::read_dir(&mdir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.extension().is_some_and(|e| e == "json")
                && let Some(name) = path.file_name().and_then(|n| n.to_str())
            {
                let mtime = entry.metadata().ok().and_then(|m| m.modified().ok());
                current.insert(name.to_string(), mtime);
            }
        }
        if !force && current == self.seen {
            return None;
        }
        self.seen = current;
        Some(record::all(&dir))
    }
}
