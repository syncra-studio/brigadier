//! Session grants and saved rules, matched as OpenCode matches them: a grant answers the asks it
//! covers for this session only, and a rule the user saved in OpenCode never lets an Ask turn skip
//! an ask [D166, D193, D266].

use super::http::Server;
use super::server::Shared;
use serde_json::{Value, json};
use std::collections::{HashSet, VecDeque};
use std::path::{Component, Path, PathBuf};

/// A new session grant `{action, save}`. It also answers the asks already waiting that it covers,
/// as OpenCode's own lasting answer would, but only for this session [D193].
pub(super) fn grant(server: &Server, state: &Shared, g: Value) {
    let mut st = state.lock().unwrap();
    st.grants.push(g);
    let covered: Vec<Value> = (st.asked.values())
        .filter(|a| granted(&st.grants, a))
        .cloned()
        .collect();
    drop(st);
    covered.iter().for_each(|a| allow(server, a));
}

/// Why a turn can't run: the rules the user saved in OpenCode for this project ("always") that
/// would let it skip an ask the session's rules make, since OpenCode checks them after the
/// session's own [D166, D266]. Named, never changed. None when nothing would skip an ask.
pub(super) fn skipping(server: &Server, state: &Shared) -> Option<String> {
    let (session, rules) = {
        let st = state.lock().unwrap();
        (
            st.session.clone(),
            st.rules.as_array().cloned().unwrap_or_default(),
        )
    };
    if !rules.iter().any(|r| r["effect"] == "ask") {
        return None;
    }
    let get = |path: &str| -> Result<Value, String> {
        match server.request("GET", path, &Value::Null) {
            Ok((code, body)) if code < 300 => {
                serde_json::from_str(&body).map_err(|e| e.to_string())
            }
            other => Err(format!("{other:?}")),
        }
    };
    let saved = get(&format!("/api/session/{session}")).and_then(|info| {
        let project = info["data"]["projectID"].as_str().unwrap_or("").to_string();
        get(&format!("/api/permission/saved?projectID={project}"))
    });
    let saved = match saved {
        Ok(v) => v["data"].as_array().cloned().unwrap_or_default(),
        Err(e) => {
            return Some(format!(
                "Brigadier couldn't check the rules OpenCode saved for this project, so this turn doesn't start under Ask: {e}"
            ));
        }
    };
    let text = |v: &Value, k: &str| v[k].as_str().unwrap_or("").to_string();
    let named: Vec<String> = (saved.iter())
        .filter(|r| skips(&rules, &text(r, "action"), &text(r, "resource")))
        .map(|r| {
            format!(
                "{} {:?} (id {})",
                text(r, "action"),
                text(r, "resource"),
                text(r, "id")
            )
        })
        .collect();
    (!named.is_empty()).then(|| format!(
        "OpenCode has rules saved for this project that let it act without asking: {}. This chat runs under Ask, so Brigadier doesn't start a turn while they're there. Remove them in OpenCode (opencode api permission.saved.remove --param id=<id>) to go on.",
        named.join(", ")
    ))
}

/// Whether any resource covered by this saved pattern would ask. Walk the wildcard states
/// together, including later allow exceptions: sampling a pattern misses `?` and secret paths.
fn skips(rules: &[Value], action: &str, resource: &str) -> bool {
    let rules: Vec<&Value> = rules
        .iter()
        .filter(|r| matches(r["action"].as_str().unwrap_or(""), action))
        .collect();
    let patterns: Vec<Vec<char>> = std::iter::once(resource)
        .chain(rules.iter().map(|r| r["resource"].as_str().unwrap_or("")))
        .map(norm_chars)
        .collect();
    let step = |p: &[char], at: &[usize], c: Option<char>| {
        let mut next: Vec<usize> = match c {
            None => vec![0],
            Some(c) => at
                .iter()
                .filter_map(|&i| match p.get(i) {
                    Some('*') => Some(i),
                    Some('?') => Some(i + 1),
                    Some(&ch) if ch == c => Some(i + 1),
                    _ => None,
                })
                .collect(),
        };
        let mut i = 0;
        while i < next.len() {
            let n = next[i];
            if p.get(n) == Some(&'*') && !next.contains(&(n + 1)) {
                next.push(n + 1);
            }
            i += 1;
        }
        next.sort_unstable();
        next.dedup();
        next
    };
    let mut letters: HashSet<char> = patterns
        .iter()
        .flatten()
        .copied()
        .filter(|c| !matches!(c, '*' | '?'))
        .collect();
    // All other characters make the same transitions as one another.
    if let Some(c) = (0..=0x10ffff)
        .filter_map(char::from_u32)
        .find(|c| !letters.contains(c))
    {
        letters.insert(c);
    }
    let start: Vec<Vec<usize>> = patterns.iter().map(|p| step(p, &[], None)).collect();
    let mut seen = HashSet::from([start.clone()]);
    let mut queue = VecDeque::from([start]);
    while let Some(at) = queue.pop_front() {
        let accepts = |i: usize| at[i].contains(&patterns[i].len());
        if accepts(0)
            && rules
                .iter()
                .enumerate()
                .rev()
                .find(|(i, _)| accepts(i + 1))
                .is_none_or(|(_, r)| r["effect"] == "ask")
        {
            return true;
        }
        for &c in &letters {
            let next: Vec<Vec<usize>> = patterns
                .iter()
                .zip(&at)
                .map(|(p, at)| step(p, at, Some(c)))
                .collect();
            if !next[0].is_empty() && seen.insert(next.clone()) {
                queue.push_back(next);
            }
        }
    }
    false
}

/// Answers an ask `once` for a grant that covers it.
pub(super) fn allow(server: &Server, ask: &Value) {
    let (session, id) = (
        ask["sessionID"].as_str().unwrap_or(""),
        ask["id"].as_str().unwrap_or(""),
    );
    let path = format!("/api/session/{session}/permission/{id}/reply");
    if let Err(e) = server.request("POST", &path, &json!({"decision": "once"})) {
        eprintln!("OpenCode {path}: {e}");
    }
}

/// Whether a grant covers every resource of an ask, by OpenCode's own matching rules.
pub(super) fn granted(grants: &[Value], ask: &Value) -> bool {
    let resources = ask["resources"].as_array().cloned().unwrap_or_default();
    // One `brigadier` agent command's grant covers them all [D2026].
    // and a `brigadier …` pattern covers nothing else (`helper`, later `mcp call`).
    let agent = |v: &Value| crate::agent::call(v.as_str().unwrap_or(""));
    let ours = |v: &Value| {
        let text = v.as_str().unwrap_or("");
        if !cfg!(windows) {
            return text.split_whitespace().next().is_some_and(is_brigadier_exe);
        }
        let tokens =
            win_words(text).unwrap_or_else(|| text.split_whitespace().map(String::from).collect());
        let mut it = tokens.iter().map(String::as_str);
        let first = match it.next() {
            Some("&" | ".") => it.next(),
            first => first,
        };
        first.is_some_and(|w| is_brigadier_exe(unquote_once(w)))
    };
    grants.iter().any(|g| {
        let save = g["save"].as_array().cloned().unwrap_or_default();
        g["action"] == ask["action"]
            && resources.iter().all(|r| {
                let mine = agent(r);
                save.iter().any(|p| {
                    (mine && (agent(p) || ours(p)))
                        || !(ours(p) && ours(r))
                            && matches(p.as_str().unwrap_or(""), r.as_str().unwrap_or(""))
                })
            })
    })
}

/// The folders it reaches without asking besides the project: those it may write, and the drawings
/// and pictures Brigadier keeps for its chat and, for a worker, its lead's, which its brief names.
pub(super) fn folders(spec: &crate::Spec) -> Vec<String> {
    let mut all = crate::background::writable(spec);
    for dir in std::iter::once(spec.dir.clone()).chain(crate::folder::parent(spec)) {
        let kept = [crate::board::dir(&dir), dir.join("attachments")];
        all.extend(kept.map(|p| p.display().to_string()));
    }
    all
}

/// Whether a shell ask only the Auto path rules made names nothing outside the project and the
/// folders it may write: each path, resolved against the project, stays inside one [D130, D152,
/// C82]. A risky command's own later rule still asks.
pub(super) fn inside(rules: &Value, dir: &str, writes: &[String], ask: &Value) -> bool {
    let rules = rules.as_array().map_or(&[][..], Vec::as_slice);
    let text = |v: &Value, k: &str| v[k].as_str().unwrap_or("").to_string();
    let last = |r: &str| {
        (rules.iter().rev())
            .find(|x| matches(&text(x, "action"), "shell") && matches(&text(x, "resource"), r))
    };
    let resources = ask["resources"].as_array().map_or(&[][..], Vec::as_slice);
    // The project first: a relative word is joined to it alone; each folder as named and as real.
    let roots: Vec<PathBuf> = (std::iter::once(dir).chain(writes.iter().map(String::as_str)))
        .flat_map(|d| {
            [
                PathBuf::from(d),
                brigadier_frames::canonical(d).unwrap_or_default(),
            ]
        })
        .collect();
    ask["action"] == "shell"
        && !dir.is_empty()
        && !resources.is_empty()
        && resources.iter().all(|r| {
            let r = r.as_str().unwrap_or("");
            // A part of the command the rules already allow (`; lsof …`) doesn't hold it back.
            last(r).is_some_and(|x| {
                text(x, "effect") == "allow"
                    || super::control::PATHS.contains(&text(x, "resource").as_str())
                        && words(r).iter().all(|w| named_inside(&roots, w))
            })
        })
}

/// The words of a command the path rules judge. Pure daemon IPC calls (`a2ui` without `--file`,
/// `schedule`, `keep`, `search`) take JSON or text rather than paths; the brief or message of a
/// plain `brigadier start` or `send` (no `cd`, no shell around it) is prose, not a path.
fn words(r: &str) -> Vec<String> {
    let split = || match cfg!(windows) {
        true => win_words(r).unwrap_or_else(|| vec!["$".into()]),
        // An escaped space (`Application\ Support`) is part of its word; an escaped backslash isn't.
        false => (r.replace("\\\\", "\u{2}").replace("\\ ", "\u{1}"))
            .split_whitespace()
            .map(|w| w.replace('\u{1}', " ").replace('\u{2}', "\\"))
            .collect(),
    };
    let Some(w) = crate::agent::call(r)
        .then(|| crate::agent::plain_words(r))
        .flatten()
        .filter(|w| w.first().is_some_and(|p| is_brigadier_exe(p)))
    else {
        return split();
    };
    match w.get(1).map(String::as_str) {
        Some("a2ui") if !w.iter().any(|x| x == "--file") => vec![],
        Some("schedule" | "keep" | "search") => vec![],
        Some("start" | "send") => (0..w.len())
            .filter(|&i| {
                let prose = i > 1
                    && !w[i - 1].starts_with('-')
                    && w[i].contains(char::is_whitespace)
                    && !w[i].starts_with(['/', '~', '.', '-'])
                    && !w[i].contains("..");
                !prose
            })
            .map(|i| w[i].clone())
            .collect(),
        _ => w,
    }
}

/// A command's word, if it names a path, resolved against the project: `~` is home; a redirect's
/// file (2>/dev/null) and an option's value (--out=/x) count; a word with a variable never is inside.
fn named_inside(roots: &[PathBuf], word: &str) -> bool {
    if cfg!(windows) {
        return named_inside_win(roots, word);
    }
    let w = word.trim_matches(['\'', '"']);
    let w = w
        .rfind(['<', '>'])
        .map_or(w, |i| w[i + 1..].trim_start_matches('&'));
    let w = w.rsplit_once('=').map_or(w, |(_, v)| v);
    // `$HOME` names a path with no slash in it, so an expansion asks before anything else.
    if w.contains(['$', '`']) {
        return false;
    }
    if !(w.contains('/') || w.starts_with('~') || w.starts_with("..")) {
        return true;
    }
    let path = match w.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with('/') => {
            format!(
                "{}{rest}",
                std::env::home_dir().unwrap_or_default().display()
            )
        }
        Some(_) => return false,
        None => w.into(),
    };
    let mut out = PathBuf::new();
    for c in roots[0].join(path).components() {
        match c {
            Component::ParentDir => drop(out.pop()),
            Component::CurDir => {}
            c => out.push(c),
        }
    }
    // As the shell sees it (macOS's /tmp is /private/tmp), a new file by its folder.
    let real = |p: &Path| brigadier_frames::canonical(p).ok();
    let out = real(&out)
        .or_else(|| Some(real(out.parent()?)?.join(out.file_name()?)))
        .unwrap_or(out);
    out == Path::new("/dev/null")
        || roots
            .iter()
            .any(|r| !r.as_os_str().is_empty() && out.starts_with(r))
}

fn unquote_once(s: &str) -> &str {
    match (s.as_bytes().first(), s.as_bytes().last()) {
        (Some(q @ (b'"' | b'\'')), Some(last)) if s.len() >= 2 && q == last => &s[1..s.len() - 1],
        _ => s,
    }
}

fn is_brigadier_exe(word: &str) -> bool {
    if !cfg!(windows) {
        return word == "brigadier" || word.ends_with("/brigadier");
    }
    let base = word.rsplit(['/', '\\']).next().unwrap_or(word);
    base.eq_ignore_ascii_case("brigadier") || base.eq_ignore_ascii_case("brigadier.exe")
}

/// Splits a Windows command line into tokens, keeping quoted paths with spaces intact while
/// separating PowerShell array elements, groups and blocks outside quotes; None on unclosed quotes.
fn win_words(r: &str) -> Option<Vec<String>> {
    let (mut out, mut cur, mut quote, mut chars) =
        (vec![], String::new(), None, r.chars().peekable());
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some(q), c) if c == q => {
                cur.push(c);
                match chars.next_if_eq(&q) {
                    Some(q) => cur.push(q),
                    None => quote = None,
                }
            }
            (Some(_), c) => cur.push(c),
            (None, '\'' | '"') => (quote, _) = (Some(c), cur.push(c)),
            (None, c) if c.is_whitespace() || ",;(){}|".contains(c) => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            (None, c) => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    quote.is_none().then_some(out)
}

fn named_inside_win(roots: &[PathBuf], word: &str) -> bool {
    let w = unquote_once(word);
    let w = unquote_once(
        w.rfind(['<', '>'])
            .map_or(w, |i| w[i + 1..].trim_start_matches('&').trim_start()),
    );
    let w = unquote_once(w.rsplit_once('=').map_or(w, |(_, v)| v.trim_start()));
    let flag_ok = |f: &str| {
        !f.is_empty()
            && f.chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_?".contains(c))
    };
    let w = match w.strip_prefix('-').and_then(|s| s.split_once(':')) {
        Some((flag, rest)) if flag_ok(flag) => unquote_once(rest.trim_start()),
        _ => w,
    };
    let parts: Vec<&str> = w.split('%').collect();
    let percent_var = parts.len() >= 3
        && (parts[1..parts.len() - 1].iter())
            .any(|s| !s.is_empty() && !s.contains(char::is_whitespace));
    let spliced = ["'/", "/'", "'\\", "\\'", ":'", "':", "'.", ".'"];
    if w.contains(['$', '`', '"']) || percent_var || spliced.iter().any(|p| w.contains(p)) {
        return false;
    }
    let lower = w.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return true;
    }
    if lower.starts_with("file:") {
        return false;
    }
    let drive = w.len() >= 2 && w.as_bytes()[0].is_ascii_alphabetic() && w.as_bytes()[1] == b':';
    if drive && (!matches!(w.as_bytes().get(2), Some(b'/' | b'\\')) || w[2..].contains(':')) {
        return false;
    }
    if !drive && let Some((head, rest)) = w.split_once(':') {
        return head.trim_start_matches('\'').len() != 1
            && named_inside_win(roots, head)
            && named_inside_win(roots, rest.trim_start());
    }
    let sub_path = (w.split_whitespace().skip(1))
        .any(|s| s.starts_with(['/', '\\', '~', '<', '>']) || s.starts_with(".."));
    let embedded_dotdot = (w.split(['/', '\\'])).any(|s| {
        s.contains("..") && s != ".." && s.contains(|c: char| c.is_whitespace() || c == '(')
    });
    if sub_path || embedded_dotdot {
        return false;
    }
    if w == "/dev/null" || w.eq_ignore_ascii_case("nul") {
        return true;
    }
    if !(drive || w.contains(['/', '\\']) || w.starts_with('~') || w.starts_with("..")) {
        return true;
    }
    let path = match w.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => {
            format!(
                "{}{rest}",
                std::env::home_dir().unwrap_or_default().display()
            )
        }
        Some(_) => return false,
        None => brigadier_frames::plain(w),
    };
    let mut out = PathBuf::new();
    for c in roots[0].join(path).components() {
        match c {
            Component::ParentDir if !out.pop() => return false,
            Component::ParentDir | Component::CurDir => {}
            Component::Normal(s) if s.to_string_lossy().ends_with(['.', ' ']) => return false,
            c => out.push(c),
        }
    }
    let out = crate::adapters::guard::worker::real(&out);
    roots
        .iter()
        .any(|r| !r.as_os_str().is_empty() && win_under(&out, r))
}

fn win_under(path: &Path, root: &Path) -> bool {
    let mut p = path.components();
    root.components().all(|rc| {
        p.next().is_some_and(|pc| match (pc, rc) {
            (Component::Normal(a), Component::Normal(b)) => a
                .to_string_lossy()
                .eq_ignore_ascii_case(&b.to_string_lossy()),
            _ => pc == rc,
        })
    })
}

fn norm_chars(s: &str) -> Vec<char> {
    s.chars()
        .map(|c| match cfg!(windows) {
            true if c == '\\' => '/',
            true => c.to_ascii_lowercase(),
            false => c,
        })
        .collect()
}

/// OpenCode's whole-value wildcard: `*` any run, `?` one character; `cmd *` also matches `cmd`.
fn matches(pattern: &str, value: &str) -> bool {
    fn go(p: &[char], v: &[char]) -> bool {
        match (p.first(), v.first()) {
            (None, None) => true,
            (Some('*'), _) => go(&p[1..], v) || (!v.is_empty() && go(p, &v[1..])),
            (Some('?'), Some(_)) => go(&p[1..], &v[1..]),
            (Some(a), Some(b)) => a == b && go(&p[1..], &v[1..]),
            _ => false,
        }
    }
    let (p, v) = (norm_chars(pattern), norm_chars(value));
    go(&p, &v)
        || p.strip_suffix(&[' ', '*'])
            .is_some_and(|bare| bare == v.as_slice())
}
