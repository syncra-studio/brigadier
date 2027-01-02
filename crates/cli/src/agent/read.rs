//! `brigadier read`'s modes past the last messages and one reference [repo-merge D85; §2.7]: a range
//! in pages under the reply cap, each ending with the command for the next, and any record whole to
//! a file of the reader's own.

use super::{Call, LAST_MOST, cap_for, refuse};
use crate::relay::{archive, opened, sender};
use brigadier_core::{self as core, archive::Entry};
use serde_json::{Value, json};
use std::io::Write;
use std::path::Path;

/// One entry as every read shows it, under its reference.
/// An entry's files: a step's changed ones, a message's own by their path, a paste's too, as the
/// hand-off names them.
pub(crate) fn files(data: &Path, id: &str, e: &Entry) -> Vec<String> {
    let folder = core::message::sent(&core::session_dir(data, id));
    let sent = (e.sent.iter()).map(|f| folder.join(f).display().to_string());
    e.files.iter().cloned().chain(sent).collect()
}

/// Renders one archive entry; when `!full_steps`, tool calls and tool errors collapse to one
/// compact line each, and uniform worker report furniture is stripped on worker/peer entries.
pub(crate) fn shown_entry(data: &Path, id: &str, e: &Entry, full_steps: bool) -> String {
    let files = files(data, id, e);
    let at = match e.ts {
        0 => String::new(),
        ts => format!(" · {}", when(ts)),
    };
    if !full_steps && matches!(e.from, "tool" | "output" | "error") {
        let flat = e.text.split_whitespace().collect::<Vec<_>>().join(" ");
        let preview = match flat.char_indices().nth(140) {
            Some((cut, _)) => format!("{}…", &flat[..cut]),
            None => flat,
        };
        let ftag = match files.is_empty() {
            true => String::new(),
            false => format!(" (files: {})", files.join(", ")),
        };
        return format!("[{id}#{} {}{at}] {preview}{ftag}\n", e.at, sender(e));
    }
    let files = match files.is_empty() {
        true => String::new(),
        false => format!("\n(files: {})", files.join(", ")),
    };
    let asked = match e.asked.is_empty() {
        true => String::new(),
        false => format!("{}\nAnswered:\n", e.asked),
    };
    let cleaned = if matches!(e.from, "worker" | "peer") {
        let s = core::handoff::strip_worker_boilerplate(&e.text);
        if s.is_empty() {
            e.text.trim_end().to_string()
        } else {
            s
        }
    } else {
        e.text.trim_end().to_string()
    };
    format!(
        "[{id}#{} {}{at}]\n{asked}{cleaned}{files}\n\n",
        e.at,
        sender(e)
    )
}

/// `ms` as the local clock, "21:13", with its date on another day than today: "29 Nov 21:13",
/// and its year in another year.
pub(crate) fn when(ms: u64) -> String {
    let local = |ms: u64| core::os::local_time((ms / 1000) as i64);
    let (tm, now) = (local(ms), local(brigadier_frames::log::now_ms()));
    let months = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let month = months[tm.tm_mon as usize % 12];
    let day = match (tm.tm_year == now.tm_year, tm.tm_yday == now.tm_yday) {
        (true, true) => String::new(),
        (true, false) => format!("{} {month} ", tm.tm_mday),
        _ => format!("{} {month} {} ", tm.tm_mday, tm.tm_year + 1900),
    };
    format!("{day}{:02}:{:02}", tm.tm_hour, tm.tm_min)
}

pub(super) fn run_all(
    data: &Path,
    me: &str,
    id: &str,
    at: Option<&str>,
    call: &Call,
    rows: &[Value],
) -> Result<Value, Value> {
    let cap = cap_for(data, me);
    if call.extra.is_empty() {
        let row = rows
            .iter()
            .find(|r| r["id"] == id)
            .cloned()
            .unwrap_or_default();
        return run(data, me, id, at, call, &row, cap);
    }
    if call.value("--to").is_some() || call.has("--raw") || call.has("--note") {
        return Err(refuse("Pass one reference with --to, --raw or --note."));
    }
    let first = match at {
        Some(a) => format!("{id}#{a}"),
        None => id.to_string(),
    };
    let mut specs = vec![first];
    specs.extend(call.extra.iter().map(|s| (*s).to_string()));
    let mut flag_tail = String::new();
    for k in ["--around", "--last", "--limit"] {
        if let Some(v) = call.value(k) {
            flag_tail += &format!(" {k} {v}");
        }
    }
    for k in ["--user", "--steps"] {
        if call.has(k) {
            flag_tail += &format!(" {k}");
        }
    }
    crate::relay::pack_many(&specs, &flag_tail, cap, |tid, tat| {
        if core::check_id(tid).is_err() {
            return Err(refuse(&format!(
                "No session {tid:?}. `brigadier sessions` lists them."
            )));
        }
        let Some(row) = rows.iter().find(|r| r["id"] == tid) else {
            return Err(refuse(&format!(
                "No session {tid:?}. `brigadier sessions` lists them."
            )));
        };
        run(data, me, tid, tat, call, row, cap)
    })
}

pub(super) fn run(
    data: &Path,
    me: &str,
    id: &str,
    at: Option<&str>,
    call: &Call,
    row: &Value,
    cap: usize,
) -> Result<Value, Value> {
    // A worker reads only its own session tree [D65 Q6].
    if let Some(no) = crate::workers::outside(data, me, id) {
        return Err(no);
    }
    let (user, steps) = (call.has("--user"), call.has("--steps"));
    let reply = match (at, call.value("--to"), call.has("--raw")) {
        (None, None, false) if call.has("--note") => note(data, me, id, cap),
        (Some(at), Some(to), false) => Ok(range(data, id, row, (at, to), call, cap)),
        (Some(at), None, true) => Ok(raw(data, me, id, at)),
        (None, Some(_), _) => Err(refuse(
            "--to reads a range from a reference: brigadier read <id>#<from> --to <to>.",
        )),
        (None, _, true) => Err(refuse(
            "--raw writes out a reference: brigadier read <id>#<n> --raw.",
        )),
        (_, Some(_), true) => Err(refuse("--raw takes one reference, not a range.")),
        (Some(_), None, false) => call
            .number("--around", 3, LAST_MOST)
            .map(|n| crate::relay::read(data, id, row, at, n, user, steps, cap)),
        // `--limit`, as `sessions` takes it, reads as `--last`.
        (None, None, false)
            if call.value("--last").is_some() && call.value("--limit").is_some() =>
        {
            Err(refuse("--limit is --last's other name: pass one of them."))
        }
        (None, None, false) => call
            .number(
                if call.value("--limit").is_some() {
                    "--limit"
                } else {
                    "--last"
                },
                10,
                LAST_MOST,
            )
            .map(|n| crate::relay::read(data, id, row, at, n, user, steps, cap)),
    };
    // Your own worker's session says where it stands: a report in it may not have reached you [D26].
    // Last, by its last message, so the cap, which cuts from the start, keeps it.
    let all = brigadier_frames::procs::all();
    let standing = crate::workers::standing::mine(data, me, &all).remove(id);
    // A reviewer's own review record: its verdict, each finding and how its author answered.
    let record = (at.is_none() && !call.has("--note"))
        .then(|| crate::workers::review_record(data, id))
        .flatten();
    let reply = reply.map(|mut r| {
        if let Some(rec) = record.filter(|_| r["ok"] == true) {
            r["text"] = format!("{}\n\n{rec}", r["text"].as_str().unwrap_or("").trim_end()).into();
        }
        r
    });
    reply.map(|mut r| {
        if let Some(w) = standing.filter(|_| r["ok"] == true && !call.has("--raw")) {
            r["text"] = format!(
                "{}\n[{id} is your worker: {w}]\n",
                r["text"].as_str().unwrap_or("").trim_end()
            )
            .into();
            r["standing"] = w.into();
        }
        r
    })
}

/// Every entry from `at` to `to`, steps included (only the user's with `user`), as many as fit a
/// page; the page ends with the command for the next.
fn range(
    data: &Path,
    id: &str,
    row: &Value,
    (at, to): (&str, &str),
    call: &Call,
    cap: usize,
) -> Value {
    let (user, steps) = (call.has("--user"), call.has("--steps"));
    // In log order: a fork's inherited lines, then its own frames; either end need not be an entry.
    let key = |r: &str| match r.strip_prefix('i') {
        Some(n) => n.parse().ok().map(|n: u64| (0, n)),
        None => r.parse().ok().map(|n: u64| (1, n)),
    };
    let (Some(a), Some(b)) = (key(at), key(to)) else {
        return refuse("A range runs between two references, such as #12 --to 40 or #i3 --to i9.");
    };
    if b < a {
        return refuse(&format!("#{to} comes before #{at}."));
    }
    // With the answers given for the user, which aren't entries, in their place by reference (O50).
    let mut all = archive(data, id, true);
    all.extend(core::archive::answers_by(&core::session_dir(data, id)));
    all.sort_by_key(|e| key(&e.at));
    let within = |e: &&Entry| key(&e.at).is_some_and(|k| (a..=b).contains(&k));
    let flag = match (user, steps) {
        (true, true) => " --user --steps",
        (true, false) => " --user",
        (false, true) => " --steps",
        (false, false) => "",
    };
    // Room for the heading and the next page's line.
    let page = cap.saturating_sub(512).max(1_024);
    let (mut text, mut list, mut next) = (String::new(), vec![], None);
    let picked: Vec<&Entry> = (all.iter().filter(within))
        .filter(|e| !user || e.from == "user")
        .filter(|e| !(e.from == "agent" && core::fold::no_words(&e.text)))
        .collect();
    let msg = |e: &Entry, words: &str| json!({"ref": format!("{id}#{}", e.at), "from": sender(e), "ts": e.ts, "asked": e.asked, "text": words, "files": files(data, id, e)});
    // The JSON's bytes so far: `--json` gives it in place of the text, so it pages the same.
    let mut sent = 0;
    // Whole references only: entries sharing one frame page together, or `next` would point back.
    for group in picked.chunk_by(|x, y| x.at == y.at) {
        let at = &group[0].at;
        let mut one: String = group
            .iter()
            .map(|e| shown_entry(data, id, e, steps))
            .collect();
        let whole: Vec<Value> = group.iter().map(|e| msg(e, &e.text)).collect();
        let bytes: usize = whole.iter().map(|m| m.to_string().len() + 1).sum();
        if !text.is_empty() && (text.len() + one.len() > page || sent + bytes > page) {
            next = Some(at.clone());
            break;
        }
        // Too big for a page: cut, the JSON's texts too, with the command that writes it whole.
        if one.len() <= page && bytes <= page {
            (text, sent) = (text + &one, sent + bytes);
            list.extend(whole);
            continue;
        }
        let raw = format!("brigadier read {id}#{at} --raw");
        one = format!("{}…\n[cut: {raw} writes it whole]\n\n", start(&one, page));
        text += &one;
        // Measured as sent, escapes and all: each text shrinks till its message fits what's left,
        // and once nothing fits, the rest is the --raw file's alone.
        let mut left = page;
        for e in group {
            let mut words = start(&e.text, left);
            let m = loop {
                let mut m = msg(e, words);
                if words.len() < e.text.len() {
                    m["cut"] = raw.as_str().into();
                }
                let bytes = m.to_string().len() + 1;
                if bytes <= left || words.is_empty() {
                    break m;
                }
                // In proportion: escapes make a byte of text cost more than one.
                words = start(words, words.len() * left / bytes);
            };
            // Its files alone pass what's left: its reference, how many, and the --raw command.
            let m = match m.to_string().len() + 1 > left {
                true => json!({"ref": m["ref"], "from": m["from"], "text": "", "files": [],
                    "files_cut": e.files.len(), "cut": raw}),
                false => m,
            };
            let bytes = m.to_string().len() + 1;
            if bytes > left {
                break;
            }
            left -= bytes;
            list.push(m);
        }
        if let Some(m) = list.last_mut() {
            m["cut"] = raw.as_str().into();
        }
        // It filled the page: the next reference starts the next.
        sent = page;
    }
    if text.is_empty() {
        text = "[nothing in this range]\n".into();
    }
    if let Some(n) = &next {
        text += &format!("[more: brigadier read {id}#{n} --to {to}{flag}]\n");
    }
    let mut reply = opened(data, id, row, text, list, 0);
    reply["next"] = next.map(|n| format!("{id}#{n}")).into();
    reply
}

/// The first `max` bytes of `s`, on a character boundary.
fn start(s: &str, max: usize) -> &str {
    &s[..s.floor_char_boundary(max)]
}

/// The hand-off a renewal would send now, from the same records: every fact it carries, fresh. Over
/// the cap, its head (where things stand) is printed and the whole goes to the reader's `tmp/`.
fn note(data: &Path, me: &str, id: &str, cap: usize) -> Result<Value, Value> {
    let built = core::load(data, id).and_then(|spec| {
        let f = core::fold(&spec.dir, true)?.fold;
        core::handoff::renewal(&spec, &f, "rebirth", "note")
    });
    let note = built.map_err(|e| refuse(&format!("{id}'s note can't be built: {e}")))?;
    // Room under the cap for the worker line `run` adds.
    let head = cap.saturating_sub(512).max(1_024);
    if note.len() <= head {
        return Ok(json!({"ok": true, "text": note, "note": note}));
    }
    let (dir, name) = (
        core::background::tmp(&core::session_dir(data, me)),
        format!("note-{id}.txt"),
    );
    let path = dir.join(&name);
    let wrote = create(&dir, &name).and_then(|mut file| file.write_all(note.as_bytes()));
    if let Err(e) = wrote {
        return Err(refuse(&format!("Couldn't write {}: {e}", path.display())));
    }
    let head = note.floor_char_boundary(head);
    let text = format!(
        "{}\n[cut: the whole note, {} bytes: {}]\n",
        &note[..head],
        note.len(),
        path.display()
    );
    Ok(json!({"ok": true, "text": text, "note": note, "path": path}))
}

/// The items under a reference, whole and uncapped, written to the reader's own `tmp/`.
fn raw(data: &Path, me: &str, id: &str, at: &str) -> Value {
    let dir = core::session_dir(data, id);
    let items = match core::archive::items(&dir, at) {
        Ok(items) if !items.is_empty() => items,
        Ok(_) => {
            return refuse(&format!(
                "{id} has no #{at}. `brigadier search` gives references."
            ));
        }
        Err(e) => return refuse(&format!("{id}'s log can't be read: {e}")),
    };
    let mut out = String::new();
    for item in &items {
        let s = |k: &str| item[k].as_str().unwrap_or("");
        let body = match s("kind") {
            "tool" if !s("command").is_empty() => s("command").to_string(),
            "tool" => s("input").to_string(),
            "tool_done" => s("output").to_string(),
            "input" => core::archive::answer(&dir, item).unwrap_or_else(|| {
                core::message::archived(&dir, s("text"), &item["parts"], Some(usize::MAX))
            }),
            "text" | "draw_page" => s("text").to_string(),
            "failed" => s("message").to_string(),
            _ if item["event"] == "summary" => s("text").to_string(),
            "compact_summary" => s("text").to_string(),
            _ if let Some(d) = core::archive::decision(item) => d,
            _ if let Some(e) = core::archive::noted(item, at) => e.text,
            // Only the kinds a read shows: no other record leaves its log, as a launch's argv may
            // hold an MCP server's credentials: no command prints a secret [D2026].
            _ => continue,
        };
        // A step's changed files, whole: what a range's cut entry points here for.
        let files: String = (item["changes"].as_array().into_iter().flatten())
            .filter_map(|c| c["path"].as_str())
            .map(|p| format!("(file: {p})\n"))
            .collect();
        let name = [s("kind"), s("name"), s("event")].join(" ");
        out += &format!(
            "[{id}#{at} {}]\n{body}\n{files}",
            name.split_whitespace().collect::<Vec<_>>().join(" ")
        );
    }
    if out.is_empty() {
        return refuse(&format!(
            "{id}#{at} is no message, step, summary or decision: `brigadier search` gives those."
        ));
    }
    let dir = core::background::tmp(&core::session_dir(data, me));
    let name = format!("read-{id}-{at}.txt");
    let path = dir.join(&name);
    let wrote = create(&dir, &name).and_then(|mut file| file.write_all(out.as_bytes()));
    if let Err(e) = wrote {
        return refuse(&format!("Couldn't write {}: {e}", path.display()));
    }
    let path = path.display().to_string();
    // The bare path, so a script can open it as printed.
    json!({"ok": true, "path": path, "bytes": out.len(), "text": format!("{path}\n")})
}

/// `name` made new in `dir`, neither followed as a link: the agent can write its own `tmp/`, and a
/// link it put there must not send the daemon's write outside its session (ARCHITECTURE).
/// Windows has no openat: `dir` is held open without delete sharing, so it can't be renamed or
/// swapped for a junction meanwhile, and the new file's own final path must be in it.
#[cfg(windows)]
pub(crate) fn create(dir: &Path, name: &str) -> std::io::Result<std::fs::File> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_NAME_NORMALIZED, FILE_SHARE_READ, FILE_SHARE_WRITE, GetFinalPathNameByHandleW,
    };
    let refused = || std::io::Error::other(format!("{} isn't a plain folder", dir.display()));
    let final_path = |f: &std::fs::File| {
        let mut buf = vec![0u16; 32768];
        let n = unsafe {
            GetFinalPathNameByHandleW(
                f.as_raw_handle(),
                buf.as_mut_ptr(),
                buf.len() as u32,
                FILE_NAME_NORMALIZED,
            )
        } as usize;
        (n > 0 && n < buf.len())
            .then(|| std::path::PathBuf::from(String::from_utf16_lossy(&buf[..n])))
    };
    let _ = std::fs::create_dir(dir);
    let pinned = (std::fs::OpenOptions::new().read(true))
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(dir)?;
    let meta = pinned.metadata()?;
    if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(refused());
    }
    let want = final_path(&pinned).ok_or_else(refused)?.join(name);
    // An earlier copy, or a link put in its place: only the name goes, never what it points at.
    let at = dir.join(name);
    if std::fs::symlink_metadata(&at).is_ok_and(|m| m.is_dir()) {
        let _ = std::fs::remove_dir(&at);
    } else {
        let _ = std::fs::remove_file(&at);
    }
    let file = (std::fs::OpenOptions::new().write(true).create_new(true))
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&at)?;
    match final_path(&file) == Some(want) {
        true => Ok(file),
        false => Err(refused()),
    }
}

#[cfg(unix)]
pub(crate) fn create(dir: &Path, name: &str) -> std::io::Result<std::fs::File> {
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::ffi::OsStrExt;
    let c = |b: &[u8]| std::ffi::CString::new(b).map_err(std::io::Error::other);
    let _ = std::fs::create_dir(dir);
    let (dir, name) = (c(dir.as_os_str().as_bytes())?, c(name.as_bytes())?);
    let flags = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    // SAFETY: plain calls on NUL-terminated paths; each fd returned is owned once, below.
    let fd = unsafe { libc::open(dir.as_ptr(), flags) };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    let dir = unsafe { OwnedFd::from_raw_fd(fd) };
    // An earlier copy, or a link put in its place: only the name goes, never what it points at.
    unsafe { libc::unlinkat(dir.as_raw_fd(), name.as_ptr(), 0) };
    let flags = libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    let fd = unsafe { libc::openat(dir.as_raw_fd(), name.as_ptr(), flags, 0o600 as libc::c_uint) };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(unsafe { std::fs::File::from_raw_fd(fd) })
}
