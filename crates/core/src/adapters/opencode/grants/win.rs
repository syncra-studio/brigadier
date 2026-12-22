//! A Windows command's words, and whether a path one names stays inside the folders allowed.

use super::unquote_once;
use std::path::{Component, Path, PathBuf};

/// Splits a Windows command line into tokens, keeping quoted paths with spaces intact while
/// separating PowerShell array elements, groups and blocks outside quotes; None on unclosed quotes.
pub(super) fn win_words(r: &str) -> Option<Vec<String>> {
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

pub(super) fn named_inside_win(roots: &[PathBuf], word: &str) -> bool {
    // A listed file's own facts (`Where-Object { $_.Name -like … }`) name no other folder.
    let facts = [
        "name",
        "basename",
        "extension",
        "length",
        "lastwritetime",
        "psiscontainer",
    ];
    if (word.strip_prefix("$_.")).is_some_and(|p| facts.contains(&p.to_ascii_lowercase().as_str()))
    {
        return true;
    }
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
