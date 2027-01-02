//! A skill as an agent reads it, one way for every agent: its words filled in as Claude Code fills
//! them (code.claude.com/docs/en/skills), after what its front matter asks of the agent. The agent
//! runs the commands inside itself, so they obey the chat's level.

use crate::Run;
use regex::{Captures, Regex};
use std::path::Path;

/// The skill `name` in the file `path` with `args`, what follows its name, filled in; none where
/// the file can't be read.
pub fn text(run: Option<&Run>, name: &str, path: &Path, args: &str) -> Option<String> {
    let whole = std::fs::read_to_string(path).ok()?;
    let (front, body) = split(&whole);
    // Before the skill, as a long one is cut at its end.
    let mut said = asks(front, body);
    if !said.is_empty() {
        said = format!("\nBefore you follow it:{said}\n");
    }
    let body = fill(run, path, front, body.trim(), args.trim());
    let folder = path.parent()?.display();
    Some(format!(
        "<skill name=\"{name}\">\nIts folder: {folder}\n{said}\n{body}\n</skill>"
    ))
}

/// The `description:` of a SKILL.md's front matter, its lines joined, a `>` or `|` block's too.
pub fn described(text: &str) -> String {
    let mut lines = split(text).0.lines();
    let Some(first) = lines.find_map(|l| l.strip_prefix("description:")) else {
        return String::new();
    };
    let first = first.trim();
    let block = first.starts_with(['>', '|']);
    let rest = (lines.take_while(|l| l.starts_with([' ', '\t']))).map(str::trim);
    let all = std::iter::once(first).filter(|_| !block).chain(rest);
    let d = all.filter(|l| !l.is_empty()).collect::<Vec<_>>().join(" ");
    let d = match block {
        true => d,
        false => d.trim_matches(['"', '\'']).to_string(),
    };
    match d.char_indices().nth(200) {
        Some((end, _)) => {
            let cut = &d[..end];
            format!("{}…", cut.rsplit_once(' ').map_or(cut, |(whole, _)| whole))
        }
        None => d,
    }
}

/// The tools the skill in the file `path` says run unasked while it's followed, each as its rule:
/// `Bash(git add *)`, `Edit`.
pub fn tools(run: &Run, path: &Path) -> Vec<String> {
    let whole = std::fs::read_to_string(path).unwrap_or_default();
    let said = field(split(&whole).0, "allowed-tools");
    let (mut all, mut depth) = (vec![String::new()], 0);
    for c in fill(Some(run), path, "", &said, "").chars() {
        match c {
            '(' => depth += 1,
            ')' => depth -= 1,
            _ => {}
        }
        match depth == 0 && (c == ',' || c.is_whitespace()) {
            true => all.push(String::new()),
            false => all.last_mut().unwrap().push(c),
        }
    }
    all.retain(|t| !t.is_empty());
    all
}

/// A file's front matter and the text after it: all text unless `---` opens it and closes again.
pub(super) fn split(whole: &str) -> (&str, &str) {
    let inside = whole.strip_prefix("---");
    let Some((front, rest)) = inside.and_then(|t| t.split_once("\n---")) else {
        return ("", whole);
    };
    (front, rest.split_once('\n').map_or("", |(_, body)| body))
}

/// A front matter field on one line, a YAML list's items with commas between.
// shortcut: reads plain values, `[a, b]` and `- a` lines only; take a YAML crate if a skill needs more.
fn field(front: &str, key: &str) -> String {
    let mut lines = front.lines();
    let first = lines.find_map(|l| l.strip_prefix(key)?.strip_prefix(':'));
    let first = first.unwrap_or("").split(" #").next().unwrap_or("").trim();
    let bare = |s: &str| s.trim().trim_matches(['"', '\'']).to_string();
    if let Some(list) = first.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
        return list.split(',').map(bare).collect::<Vec<_>>().join(", ");
    }
    if !matches!(first, "" | ">" | "|" | ">-" | "|-") {
        return bare(first);
    }
    (lines.take_while(|l| l.starts_with([' ', '\t', '-'])))
        .map(|l| bare(l.trim().trim_start_matches("- ")))
        .collect::<Vec<_>>()
        .join(", ")
}

/// What a skill asks for beyond its text, a line each.
fn asks(front: &str, body: &str) -> String {
    let mut said = String::new();
    // Only the skill's own commands: never one its arguments bring.
    if Regex::new(r"(?m)(?:^|\s)!`[^`\n]+`|^[ \t]*```!").is_ok_and(|r| r.is_match(body)) {
        let shell = match field(front, "shell").as_str() {
            "powershell" => " in PowerShell",
            _ => "",
        };
        said += &format!(
            "\n- Where it has !`a command` or a ```! block, run that command{shell} yourself first, under this chat's permissions, and read its output in that place. If it's refused or fails, stop and say so."
        );
    }
    if field(front, "context") == "fork" {
        let kind = Some(field(front, "agent")).filter(|a| !a.is_empty());
        let kind = kind.map_or_else(String::new, |a| format!(" of type {a}"));
        let wait = match field(front, "background").to_lowercase().as_str() {
            "false" | "no" | "off" | "0" => "wait for it",
            _ => "let it run in the background",
        };
        said += &format!(
            "\n- It runs in a subagent: start one of your own{kind} with the text below as its whole task, {wait}, and answer with its result. Without subagents, follow it yourself."
        );
    }
    for (key, before, after) in [
        (
            "allowed-tools",
            "It is made to use",
            "; this chat's permissions still decide",
        ),
        ("disallowed-tools", "Until it's done, don't use", ""),
    ] {
        let tools = field(front, key);
        if !tools.is_empty() {
            said += &format!("\n- {before} these tools: {tools}{after}.");
        }
    }
    said
}

/// `body` with its words filled in, in one pass so a value is never filled in again: `$ARGUMENTS`,
/// `$ARGUMENTS[0]`, `$0`, the names its `arguments` field gives them, and an adapter's own
/// `${WORDS}`. One `\` before keeps a word as it is; arguments no word took follow at the end.
fn fill(run: Option<&Run>, path: &Path, front: &str, body: &str, args: &str) -> String {
    let named = field(front, "arguments");
    let named: Vec<&str> = (named.split([' ', ',']).filter(|n| !n.is_empty())).collect();
    let mut any: Vec<String> = named.iter().map(|n| regex::escape(n)).collect();
    any.sort_by_key(|n| std::cmp::Reverse(n.len()));
    // `$^` never matches: a skill that names none.
    let any = if any.is_empty() {
        "$^".into()
    } else {
        any.join("|")
    };
    let word = format!(
        r"(\\*)(?:\$\{{(?<own>\w+)\}}|\$ARGUMENTS\[(?<at>\d+)\]|\$(?<all>ARGUMENTS)\b|\$(?<n>\d+)\b|\$(?<name>{any})\b)"
    );
    let Ok(word) = Regex::new(&word) else {
        return body.to_string();
    };
    let words = words(args);
    let mut took = false;
    let filled = word.replace_all(body, |c: &Captures| {
        let (whole, before) = (&c[0], &c[1]);
        if let Some(own) = c.name("own") {
            let own = run.and_then(|run| {
                (crate::adapters::all().into_iter())
                    .find_map(|a| a.skill_word(run, path, own.as_str()))
            });
            return own.map_or_else(|| whole.to_string(), |v| format!("{before}{v}"));
        }
        if before.len() == 1 {
            return whole[1..].to_string();
        }
        let at = c.name("at").or(c.name("n"));
        let value = match (at, c.name("name")) {
            (Some(at), _) => at.as_str().parse().ok().and_then(|n: usize| words.get(n)),
            (_, Some(name)) => {
                (named.iter().position(|n| *n == name.as_str())).and_then(|n| words.get(n))
            }
            _ => {
                took = true;
                return format!("{before}{args}");
            }
        };
        took |= value.is_some();
        match value {
            Some(v) => format!("{before}{v}"),
            None if at.is_some() => whole.to_string(),
            None => before.to_string(),
        }
    });
    match took || args.is_empty() {
        true => filled.into_owned(),
        false => format!("{filled}\n\nARGUMENTS: {args}"),
    }
}

/// Arguments split as a shell does, quotes and `\` kept together; at each space where a quote never
/// closes.
fn words(args: &str) -> Vec<String> {
    let (mut all, mut word, mut quote) = (vec![], None::<String>, None);
    let mut chars = args.chars();
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some(q), _) if c == q => quote = None,
            (None, '"' | '\'') => {
                quote = Some(c);
                word.get_or_insert_default();
            }
            (None, _) if c.is_whitespace() => all.extend(word.take()),
            (None | Some('"'), '\\') => {
                let next = chars.next().unwrap_or('\\');
                let word = word.get_or_insert_default();
                if quote.is_some() && !matches!(next, '"' | '\\' | '$' | '`') {
                    word.push('\\');
                }
                word.push(next);
            }
            _ => word.get_or_insert_default().push(c),
        }
    }
    if quote.is_some() {
        return args.split_whitespace().map(String::from).collect();
    }
    all.extend(word);
    all
}

/// A command line's words as the one string a skill's arguments are, any that holds more than a
/// plain word in quotes, so `words` gives them back.
pub fn joined(given: &[&str]) -> String {
    let plain =
        |w: &str| !w.is_empty() && !w.contains(|c: char| c.is_whitespace() || "'\"\\".contains(c));
    (given.iter())
        .map(|w| match plain(w) {
            true => w.to_string(),
            false => format!("'{}'", w.replace('\'', r"'\''")),
        })
        .collect::<Vec<_>>()
        .join(" ")
}
