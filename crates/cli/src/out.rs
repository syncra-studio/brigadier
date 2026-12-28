//! What a command prints.

use super::{flag, has, index};
use brigadier_core as core;
use brigadier_frames::{log, procs};
use serde_json::{Value, json};
use std::io::{self, ErrorKind, Write};
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

/// Whether the reader of what was just written is still there. One that left (`… | head`) has all
/// it wanted: never an error, so a command ends as it did, and one that streams stops.
pub fn heard(wrote: io::Result<()>) -> io::Result<bool> {
    match wrote {
        Err(e) if e.kind() == ErrorKind::BrokenPipe => Ok(false),
        wrote => wrote.map(|()| true),
    }
}

/// `thread <id>`: the thread the app draws, from the same fold.
pub(crate) fn thread(data: &Path, id: &str) -> io::Result<Value> {
    let spec = core::load(data, id)?;
    let mut saved = core::thread::Saved::default();
    // A visible setup marker guarantees SPAWNED is logged before this read starts.
    let setup = core::worktrees::setup_state(&spec.dir, true);
    saved.advance(&spec.dir, false)?;
    let mut thread = saved.thread;
    index::end_lost(data, id, &mut thread, false);
    let child = (thread.status_fold().child.as_ref()).filter(|c| !c.exited);
    let alive = child.is_some_and(|c| procs::same_in(&procs::all(), c.pid, c.start_us).is_some());
    thread.sync_setup(setup, alive);
    let mut page = thread.session(id, "", None, None);
    crate::made::live(data, id, &mut page);
    Ok(page)
}

/// `read <id> [--follow] [--hash] [--tail N]`: a session's items, one a line.
pub(crate) fn read(data: &Path, id: &str, args: &[String]) -> io::Result<Value> {
    let spec = core::load(data, id)?;
    let started = Instant::now();
    if let Some(n) = flag(args, "--tail") {
        let items = core::tail(&spec.dir, &spec, n.parse().unwrap_or(50))?;
        return Ok(
            json!({"ok": true, "items": items.len(), "ms": started.elapsed().as_secs_f64() * 1000.0}),
        );
    }
    let quiet = has(args, "--hash");
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    let mut count = 0u64;
    if !has(args, "--follow") {
        // An FNV-1a hash over the lines, so two reads can be compared exactly.
        let mut hash: u64 = 0xcbf29ce484222325;
        core::read(&spec.dir, |item| {
            count += 1;
            let line = format!("{item}\n");
            for b in line.bytes() {
                hash = (hash ^ b as u64).wrapping_mul(0x100000001b3);
            }
            if !quiet {
                let _ = stdout.write_all(line.as_bytes());
            }
        })?;
        heard(stdout.flush())?;
        return Ok(
            json!({"ok": true, "items": count, "hash": format!("{hash:016x}"), "ms": started.elapsed().as_millis() as u64}),
        );
    }
    // Follow: the same normaliser over the same frames, as they arrive.
    let mut reader = log::Reader::open(&spec.dir.join("log"), 0, 0)?;
    let mut norm = core::norm::Norm::default();
    let mut items = vec![];
    loop {
        while let Some(frame) = reader.frame()? {
            norm.push(&frame, &mut items);
            for item in items.drain(..) {
                if !heard(writeln!(stdout, "{item}"))? {
                    return Ok(Value::Null);
                }
            }
        }
        if !heard(stdout.flush())? {
            return Ok(Value::Null);
        }
        thread::sleep(Duration::from_millis(100));
    }
}

/// Every email in `text` half hidden, "gol•••••@•••••.com": the app's `maskEmails` rule
/// (app/shared/accounts.ts), so an agent's thread never shows a full address [D135].
pub(crate) fn mask_emails(text: &str) -> String {
    const DOTS: &str = "•••••";
    let part = |c: char| !c.is_whitespace() && !"@;,()<>\"'".contains(c);
    let (mut out, mut rest) = (String::new(), text);
    while let Some(at) = rest.find('@') {
        let before = &rest[..at];
        let start = before.len()
            - before
                .chars()
                .rev()
                .take_while(|&c| part(c))
                .map(char::len_utf8)
                .sum::<usize>();
        let after = &rest[at + 1..];
        let run = &after[..after.find(|c| !part(c)).unwrap_or(after.len())];
        // The last dot with two letters or more after it ends the domain, as the regex's greedy match.
        let letters = |i: usize| {
            run[i + 1..]
                .bytes()
                .take_while(u8::is_ascii_alphabetic)
                .count()
        };
        match run
            .rmatch_indices('.')
            .map(|(i, _)| i)
            .find(|&i| i > 0 && letters(i) >= 2)
        {
            Some(dot) if start < at => {
                let end = dot + 1 + letters(dot);
                let local: String = before[start..].chars().take(3).collect();
                out += &format!("{}{local}{DOTS}@{DOTS}{}", &before[..start], &run[dot..end]);
                rest = &after[end..];
            }
            _ => {
                out += &rest[..=at];
                rest = after;
            }
        }
    }
    out + rest
}

/// An answer as a shell gets it [D135]: every account email Brigadier knows, and any `email`
/// field, half hidden by `mask_emails`. Only those: a file such as `icon@2x.png` or a remote such
/// as `git@host:repo` stays usable.
pub fn mask_json(data: &Path, v: &mut Value) {
    let usage = crate::usage::load(data);
    let mut known: Vec<String> = (usage.as_object().into_iter().flatten())
        .filter_map(|(_, e)| e["email"].as_str().filter(|e| e.contains('@')))
        .map(str::to_ascii_lowercase)
        .collect();
    // A longer one first, so one that ends another isn't found inside it.
    known.sort_by_key(|e| std::cmp::Reverse(e.len()));
    masked(v, false, &known);
}

fn masked(v: &mut Value, email: bool, known: &[String]) {
    match v {
        Value::String(s) if email => *s = mask_emails(s),
        Value::String(s) => {
            for e in known {
                let mut from = 0;
                while let Some(i) = s[from..].to_ascii_lowercase().find(e.as_str()) {
                    let at = from + i..from + i + e.len();
                    let hidden = mask_emails(&s[at.clone()]);
                    from = at.start + hidden.len();
                    s.replace_range(at, &hidden);
                }
            }
        }
        Value::Array(a) => a.iter_mut().for_each(|x| masked(x, false, known)),
        Value::Object(o) => (o.iter_mut()).for_each(|(k, x)| masked(x, k == "email", known)),
        _ => {}
    }
}
