//! `brigadier mockup`: lightweight visual mockups (1–6 self-contained HTML pages, static images or
//! local preview URLs)
//! stored inside the session folder (`sessions/<owner>/mockups/<mid>/`) and rendered inline in the
//! chat thread + a clean Preview/Compare tab.

use crate::agent::refuse;
use crate::{browser, owner, workers};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use brigadier_core::mockup::{self as record, Kind, Mockup, OptionItem, Viewport};
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::SystemTime;

const KEYS: [&str; 6] = ["A", "B", "C", "D", "E", "F"];
const TITLE_MAX: usize = 60;

/// Agent help text for `brigadier help mockup`.
pub const HELP: &str = "brigadier mockup --title \"<short name>\" --option \"<name>|<why>|<file or localhost URL>\"… [--viewport desktop|mobile] [--recommended A] [--json]
brigadier mockup --title \"<short name>\" --file <file> [--name \"<name>\"] [--why \"<line>\"] [--viewport desktop|mobile] [--json]
brigadier mockup list [--json]

Shows 1 to 6 visual mockup options inline in the chat and in a Preview/Compare tab, from self-contained HTML files (inline CSS/JS, no external network), static image files (.png, .jpg, .webp, .svg), or local preview URLs (http://localhost:<port>/…, 127.0.0.1 or [::1]; other web addresses are refused). A URL option is captured as a picture when posted, so it still shows after the server stops.

When to use:
- When the user asks for mockups/options (or uses /mockup): build 2-3 contrasting options right away.
- On a big greenfield screen or major redesign: ask first with your normal question tool (\"Sketch 2-3 quick options first\" vs \"Just build it\").
- Never for small fixes or routine features in an existing design system: build those directly and preview with `brigadier show <url>`.

Each --option takes \"<name>|<why>|<path or URL>\" (or \"<name>|<path>\" or \"<path>\"). Read the project's existing tokens/copy first so options feel real. When the project has a dev server and its own component kit, prefer real kit routes: run it with `brigadier preview`, build each option as a page there, and pass its localhost URL. Post each mockup set as soon as it is ready. Don't hold finished sets back to show several at once.

The user annotates with numbered pins or replies in chat; then either post a revised mockup or build the chosen option into the real app using its saved file path or URL as reference.";

/// The session that owns the mockup: for a worker, its lead's session so the card shows in the
/// user's thread and survives after the worker ends.
fn owner_session(data: &Path, me: &str) -> String {
    workers::link(data, me).map_or_else(|| me.to_string(), |link| link.parent)
}

fn new_id(dir: &Path) -> String {
    static LAST: AtomicU64 = AtomicU64::new(0);
    let next = |floor: u64| {
        let was = LAST.try_update(Ordering::SeqCst, Ordering::SeqCst, |l| {
            Some(l.max(floor) + 1)
        });
        was.map_or(floor + 1, |l| l.max(floor) + 1)
    };
    let mut at = next(brigadier_frames::log::now_ms().saturating_sub(1));
    while record::path(dir, &format!("m-{at}")).exists() {
        at = next(at);
    }
    format!("m-{at}")
}

/// Whether `raw` is an http(s) address on this computer: localhost, 127.0.0.1 or [::1], any port.
fn loopback(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    let (scheme, rest) = lower.split_once("://").unwrap_or_default();
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) if !p.ends_with(']') => (h, Some(p)),
        _ => (authority, None),
    };
    matches!(scheme, "http" | "https")
        && !raw.contains(['\\', ' ', '\t', '\n'])
        && matches!(host, "localhost" | "127.0.0.1" | "[::1]")
        && port.is_none_or(|p| p.parse::<u16>().is_ok_and(|n| n > 0))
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

/// The caller's side, before the daemon: an option's relative file found in the caller's folder
/// goes as its full path; one not there stays as typed, for the session's folder.
pub fn caller_paths(mut args: Vec<String>) -> Vec<String> {
    let Ok(here) = std::env::current_dir() else {
        return args;
    };
    if args.first().map(String::as_str) != Some("mockup") {
        return args;
    }
    let values = super::spec("mockup").map_or(&[][..], |s| s.1);
    // `file` the whole value (`--file`), else the last of "<name>|<why>|<file>".
    let full = |raw: &str, whole: bool| {
        let (head, file) = match raw.rsplit_once('|') {
            Some((h, f)) if !whole => (Some(h), f),
            _ => (None, raw),
        };
        let found = here.join(file.trim());
        if file.trim().is_empty() || file.contains("://") || !found.is_file() {
            return raw.to_string();
        }
        let found = found.to_string_lossy();
        head.map_or_else(|| found.to_string(), |h| format!("{h}|{found}"))
    };
    for i in 1..args.len() {
        let before = args[i - 1].as_str();
        args[i] = match before {
            "--file" => full(&args[i], true),
            "--option" => full(&args[i], false),
            _ if !args[i].starts_with('-') && !values.contains(&before) => full(&args[i], false),
            _ => continue,
        };
    }
    args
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

fn cleanup(owner_dir: &Path, mid: &str, att_ids: &[String]) {
    let _ = fs::remove_dir_all(record::files_dir(owner_dir, mid));
    let _ = fs::remove_file(record::path(owner_dir, mid));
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

fn capture_html_shot(
    session_dir: &Path,
    owner: &str,
    mid: &str,
    key: &str,
    url: &str,
    viewport: Viewport,
    at: u64,
) -> (Option<(String, String)>, Vec<String>) {
    let vp = match viewport {
        Viewport::Desktop => "desktop",
        Viewport::Mobile => "mobile",
    };
    let checked = browser::check(url, vp);
    let warnings: Vec<String> = checked["errors"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(String::from))
        .collect();
    let Some(b64) = checked["png"].as_str().filter(|s| !s.is_empty()) else {
        return (None, warnings);
    };
    let Ok(png) = B64.decode(b64) else {
        return (None, warnings);
    };
    let shot = save_attachment(session_dir, owner, mid, key, "png", &png, at).ok();
    (shot, warnings)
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

    let title = match value("--title").map(|t| core::title::clean(&t)) {
        Some(Ok(t)) if t.chars().count() <= TITLE_MAX => t,
        Some(Ok(_)) => return refuse("--title must be 60 characters or fewer."),
        Some(Err(_)) => return refuse("--title cannot be empty."),
        None => parsed
            .first()
            .map(|o| o.name.clone())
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

    let mid = new_id(&owner_dir);
    let at = brigadier_frames::log::now_ms();
    let dest_dir = record::files_dir(&owner_dir, &mid);
    if let Err(e) = fs::create_dir_all(&dest_dir) {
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
                let file_name = format!("{key}.{ext}");
                let dest = dest_dir.join(&file_name);
                fs::write(&dest, &bytes)
                    .map_err(|e| format!("Could not save {}: {e}", dest.display()))?;
                let path = Some(dest.to_string_lossy().to_string());
                if kind == Kind::Html {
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
                let (saved, warnings) =
                    capture_html_shot(&owner_dir, &owner, &mid, &key, &url, viewport, at);
                if !warnings.is_empty() {
                    summary_warnings.push(format!("{key}: {}", warnings.join("; ")));
                }
                created_atts.extend(saved.as_ref().map(|(att_id, _)| att_id.clone()));
                (saved.map(|(_, att_url)| att_url), warnings)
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
            cleanup(&owner_dir, &mid, &created_atts);
            return refuse(&e);
        }
    };

    let mut lines = vec![format!(
        "Shown mockup \"{title}\" ({}) inline in the chat ({} {}).",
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

/// App & mobile RPC:
/// - `brigadier mockup <session>` -> list session's mockups
/// - `brigadier mockup <session> page <mid> <key>` -> return raw HTML of an HTML option (mobile)
/// - `brigadier mockup <session> send <text> --cid <cid>` -> Build's message, as `send`
pub(crate) fn app(data: &Path, args: &[String]) -> io::Result<Value> {
    let session = args.get(1).map(String::as_str).unwrap_or("");
    core::check_id(session)?;
    let dir = core::session_dir(data, session);
    match args.get(2).map(String::as_str) {
        None => Ok(json!({"ok": true, "mockups": record::all(&dir)})),
        Some("page") => {
            let mid = args.get(3).map(String::as_str).unwrap_or("");
            let key = args.get(4).map(String::as_str).unwrap_or("");
            if !mid.starts_with("m-")
                || mid.len() <= 2
                || mid.len() > 22
                || !mid[2..].chars().all(|c| c.is_ascii_digit())
            {
                return Err(io::Error::other("Invalid mockup id."));
            }
            if !KEYS.contains(&key) {
                return Err(io::Error::other("Invalid option key."));
            }
            let file = record::files_dir(&dir, mid).join(format!("{key}.html"));
            let html = fs::read_to_string(&file)?;
            Ok(json!({"ok": true, "html": html}))
        }
        // Build's message: never the answer to a question waiting on its own card, which stays open.
        Some("send") => {
            let send = [&["send".into(), session.into()], &args[3..]].concat();
            crate::send::message(data, &send, false)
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
