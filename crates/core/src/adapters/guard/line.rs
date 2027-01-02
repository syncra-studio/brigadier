//! A shell line read as its steps, for the hooks that let a line of `brigadier` commands through
//! (archived-bench D68).

use crate::agent::{Runs, filter, piped, plain_words, runs};

/// Whether a shell line runs only agent commands by the bare name, each perhaps with its output
/// to `/dev/null` or filters piped after it, and `cd`s, joined by `;`, `&&`, `||` or new lines.
/// Claude Code's Auto sends any compound past the allow rules to its classifier, which refused a
/// lead's `brigadier send … 2>&1 | tail -3` (archived-bench D68); plain words only, so nothing else
/// runs. `auto`: the level is past Ask, so what Brigadier starts for a command (`Runs::Ours`) is too.
pub fn calls(line: &str, auto: bool) -> bool {
    let mut any = false;
    let words = |s: &str| plain_words(s).filter(|w| !w.is_empty());
    // Only to and from `/dev/null`: a file's name says nothing of what it holds.
    fn quiet(mut s: &str) -> &str {
        const NULL: [&str; 9] = [
            " 2>>", " 1>>", " &>>", " >>", " 2>", " 1>", " &>", " >", " <",
        ];
        let ends =
            |s: &'_ str, all: &[&str]| all.iter().find(|r| s.ends_with(**r)).map(|r| r.len());
        loop {
            let to = s.strip_suffix("/dev/null").map_or("", str::trim_end);
            s = match (ends(s, &[" 2>&1", " 1>&2", " >&2"]), ends(to, &NULL)) {
                (Some(n), _) => s[..s.len() - n].trim_end(),
                (_, Some(n)) => to[..to.len() - n].trim_end(),
                _ => return s,
            };
        }
    }
    for step in steps(line).into_iter().filter(|s| !s.trim().is_empty()) {
        // Its new lines are inside quotes, a brief's: `steps` cut at every other one.
        let step = step.replace('\n', " ");
        let stages: Vec<&str> = (piped(&step).into_iter())
            .map(|s| quiet(s.trim()))
            .collect();
        let Some(first) = words(stages[0]) else {
            return false;
        };
        let filters = stages[1..]
            .iter()
            .all(|s| words(s).is_some_and(|w| filter(&w)));
        let cd = first[0] == "cd" && first.len() == 2;
        // The bare name, as the allow rules have it, never another program called brigadier.
        let ours = first[0] == "brigadier"
            && match runs(stages[0]) {
                Some(Runs::Nothing) => true,
                Some(Runs::Ours) => auto,
                _ => false,
            };
        if !(filters && (cd || ours)) {
            return false;
        }
        any |= ours;
    }
    any
}

/// A line's steps at `;`, `&&`, `||` and new lines outside quotes; one it misreads isn't plain
/// words, so the line is refused rather than let through.
fn steps(line: &str) -> Vec<&str> {
    let (mut parts, mut from, mut quote, mut escaped) = (vec![], 0, None, false);
    let mut chars = line.char_indices().peekable();
    while let Some((at, ch)) = chars.next() {
        if std::mem::take(&mut escaped) {
            continue;
        }
        let next = chars.peek().map(|&(_, n)| n);
        match (quote, ch) {
            (Some('"'), '\\') => escaped = true,
            (None, '\\') if !cfg!(windows) && next != Some('\n') => escaped = true,
            (Some(q), ch) if ch == q => quote = None,
            (None, '\'' | '"') => quote = Some(ch),
            (None, ';' | '\n') => {
                parts.push(&line[from..at]);
                from = at + 1;
            }
            (None, '&' | '|') if next == Some(ch) => {
                parts.push(&line[from..at]);
                chars.next();
                from = at + 2;
            }
            _ => {}
        }
    }
    parts.push(&line[from..]);
    parts
}

/// The line as one command of plain words, its new lines (inside its quotes) made spaces; None when
/// it is more than one or has any shell syntax but quotes.
pub fn one(line: &str) -> Option<String> {
    let [step] = steps(line)
        .into_iter()
        .filter(|s| !s.trim().is_empty())
        .collect::<Vec<_>>()[..]
    else {
        return None;
    };
    let step = step.replace('\n', " ");
    plain_words(&step)
        .filter(|w| !w.is_empty())
        .map(|_| step.trim().to_string())
}

/// Whether the line runs `brigadier`, by any path, anywhere in it: in a step, a pipe, a shell's script.
pub fn runs_brigadier(line: &str) -> bool {
    let named = |f: &str, _| (f == "brigadier").then(String::new);
    super::started(line, &named, 0, false).is_some()
}

/// The program a word names, its folders off. On Windows `C:\…\PowerShell.exe` is `powershell`: any
/// case, `.exe` optional; and PowerShell's short names are the commands they stand for.
pub(super) fn program(word: &str, windows_paths: bool) -> String {
    let name = word.rsplit('/').next().unwrap_or(word);
    if !windows_paths {
        return name.into();
    }
    let name = name.rsplit('\\').next().unwrap_or(name).to_lowercase();
    match name.strip_suffix(".exe").unwrap_or(&name) {
        "iex" | "invoke-expression" => "eval".into(),
        "set-location" | "sl" | "chdir" | "push-location" | "pushd" => "cd".into(),
        "start" | "saps" => "start-process".into(),
        "spps" => "stop-process".into(),
        "gps" => "get-process".into(),
        name => name.into(),
    }
}

/// `cmd /c ""C:\a b\x.exe" y"` without its outer two quotes, as cmd reads it: the last is the first
/// with nothing after it to open. Both or neither, so what follows is read as it was.
pub(super) fn one_quote(line: &str) -> String {
    let (mut line, mut from) = (line.to_string(), 0);
    while let Some(at) = line[from..].find("\"\"").map(|at| from + at) {
        from = at + 1;
        let flag = line[..at].trim_end();
        let flag = flag.strip_suffix(['c', 'C', 'k', 'K', 'r', 'R']);
        if !flag.is_some_and(|f| f.ends_with('/')) {
            continue;
        }
        let mut open = false;
        let last = line[from..].match_indices('"').find(|(i, _)| {
            let next = line[from + i + 1..].chars().next();
            let ends = next.is_none_or(|n| n.is_whitespace() || ";|&<>)".contains(n));
            open = !open;
            open && ends
        });
        if let Some((i, _)) = last {
            line.remove(from + i);
            line.remove(at);
            from = at;
        }
    }
    line
}

/// `env -S`'s words as env splits them: at spaces outside quotes, the quotes dropped; `;` and the
/// like are plain characters there, not a command's end.
pub(super) fn split_string(line: &str) -> Vec<String> {
    let (mut words, mut word, mut quote, mut any) = (vec![], String::new(), None, false);
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        match (quote, c) {
            // env's escapes: `\\` and `\'` only inside single quotes; `\_` a space, `\c` the end.
            (Some('\''), '\\') => match chars.next() {
                Some(n @ ('\\' | '\'')) => word.push(n),
                Some(n) => word.extend(['\\', n]),
                None => word.push('\\'),
            },
            (_, '\\') => match chars.next() {
                Some('c') | None => break,
                Some('_') => word.push(' '),
                Some('n') => word.push('\n'),
                Some('t') => word.push('\t'),
                Some(n) => word.push(n),
            },
            (None, '\'' | '"') => (quote, any) = (Some(c), true),
            (Some(q), c) if c == q => quote = None,
            (None, c) if c.is_whitespace() => {
                if any || !word.is_empty() {
                    words.push(std::mem::take(&mut word));
                }
                any = false;
            }
            (_, c) => word.push(c),
        }
    }
    if any || !word.is_empty() {
        words.push(word);
    }
    words
}
