//! A review's findings, from its reviewer's own answer: at most five, most severe first, each with
//! a stable id and the commit that introduced its line; one its author rejected before, about code
//! unchanged since, is left out. Then its author's answer to each: fixed, or rejected with its
//! reason, kept with the review's record for the next review of the same worker.

use super::*;

/// The most findings one review delivers, most severe first, as its brief asks (proposed).
pub(super) const MOST: usize = 5;

/// One finding as the reviewer numbered it: its heading's words after the number, and its body.
struct Said {
    head: String,
    body: String,
}

/// Its findings under numbered headings; else, where it counts some, under numbered lines at the
/// margin ("1. …", "**2. …**"), each the next number, so a list inside one isn't a new one.
fn parse(text: &str) -> Vec<Said> {
    let out = parse_as(text, false);
    match out.is_empty() && count(text, "findings:").is_some_and(|n| n > 0) {
        true => parse_as(text, true),
        false => out,
    }
}

fn parse_as(text: &str, plain: bool) -> Vec<Said> {
    let mut out: Vec<Said> = vec![];
    for line in text.lines() {
        let t = line.trim_start();
        let marked = match plain {
            true => line.starts_with(|c: char| c.is_ascii_digit() || c == '*'),
            false => t.starts_with('#'),
        };
        let next = out.len() as u64 + 1;
        let head = marked.then(|| {
            let t = t.trim_start_matches('#').trim().trim_start_matches('*');
            let (n, rest) = t.split_once(['.', ')'])?;
            let n = n.trim().parse::<u64>().ok()?;
            (!plain || n == next).then_some(())?;
            Some(rest.trim().trim_matches('*').trim().to_string())
        });
        match head.flatten() {
            Some(head) => out.push(Said {
                head,
                body: String::new(),
            }),
            None if count(line, "findings:").is_some() || count(line, "checks:").is_some() => {}
            None if line.trim_start().to_lowercase().starts_with("checks:") => {}
            None => {
                if let Some(s) = out.last_mut() {
                    s.body += line;
                    s.body.push('\n');
                }
            }
        }
    }
    out
}

/// Where a finding is: its path and line, from "path:line — title".
fn place(head: &str) -> Option<(String, u64)> {
    let loc = head.split(['—', '–']).next()?.trim().trim_matches('`');
    let (path, line) = loc.rsplit_once(':')?;
    let line = line.split(['-', ',']).next()?.trim().parse().ok()?;
    Some((path.trim().to_string(), line))
}

/// Its title: the heading's words after its place.
fn title(head: &str) -> String {
    head.split_once(['—', '–'])
        .map_or(head, |(_, t)| t)
        .trim()
        .to_string()
}

/// Two titles alike, by their letters and digits alone.
fn alike(a: &str, b: &str) -> bool {
    let norm = |s: &str| -> String {
        s.chars()
            .filter(|c| c.is_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect()
    };
    !norm(a).is_empty() && norm(a) == norm(b)
}

/// The span of the reviewed checkout `path` is in, with its path there: the span whose repository
/// names the path's first folder, else the one checkout holding it, else the reviewer's own
/// worktree `own` at its head for a session's review, which has no range. None where several
/// checkouts hold it and it names none: its finding can't be placed in one.
fn span_of(review: &Value, own: &Path, path: &str) -> Option<(Value, String)> {
    let spans = review["spans"].as_array().cloned().unwrap_or_default();
    let named = spans.iter().find_map(|s| {
        let repo = s["repo"].as_str().filter(|r| !r.is_empty())?;
        let rest = path.strip_prefix(repo)?.strip_prefix('/')?;
        Some((s.clone(), rest.to_string()))
    });
    if named.is_some() {
        return named;
    }
    let held: Vec<Value> = (spans.into_iter())
        .filter(|s| {
            Path::new(s["at"].as_str().unwrap_or(""))
                .join(path)
                .exists()
        })
        .collect();
    match held.len() {
        0 => Some((
            json!({"repo": "", "at": own.display().to_string(), "head": "HEAD"}),
            path.to_string(),
        )),
        1 => held.into_iter().next().map(|s| (s, path.to_string())),
        _ => None,
    }
}

/// The commit that introduced `path:line` in the reviewed checkout, by `git blame` at its head: its
/// short hash and subject, or "before this change" where it's the base's or older, so a finding on
/// a line this change didn't make says so. A session's review names the line's last commit [D125].
fn commit(span: &Value, path: &str, line: u64) -> Option<String> {
    let (at, head) = (span["at"].as_str()?, span["head"].as_str()?);
    let l = format!("{line},{line}");
    let blame = git(at, &["blame", "--porcelain", "-L", &l, head, "--", path])?;
    let sha = blame.split_whitespace().next()?.to_string();
    let base = span["base"].as_str().unwrap_or("");
    let old = !base.is_empty() && git(at, &["merge-base", "--is-ancestor", &sha, base]).is_some();
    if old {
        return Some(format!(
            "before this change (at its base {})",
            &base[..base.len().min(9)]
        ));
    }
    let subject = git(at, &["log", "-1", "--format=%s", &sha]).unwrap_or_default();
    let how = if base.is_empty() {
        "last changed in"
    } else {
        "introduced in"
    };
    Some(format!("{how} {} \"{subject}\"", &sha[..sha.len().min(9)]))
}

/// The lines around a finding's anchor that say it's the same code: three either side (proposed).
const AROUND: usize = 3;

/// Whether finding `path:line` "`head`" is one its author rejected before (`rejected`), about code
/// unchanged since: the lines around its old anchor still stand together in the file, wherever
/// they moved, and its title is alike or its line is where the old one went.
fn repeated(rejected: &[Value], span: &Value, path: &str, line: u64, head: &str) -> bool {
    let (Some(at), Some(now)) = (span["at"].as_str(), span["head"].as_str()) else {
        return false;
    };
    let file = |rev: &str| git(at, &["show", &format!("{rev}:{path}")]);
    let Some(text) = file(now) else {
        return false;
    };
    let lines: Vec<&str> = text.lines().collect();
    rejected.iter().any(|r| {
        let (Some(was), Some(old)) = (r["head"].as_str(), r["line"].as_u64()) else {
            return false;
        };
        if r["path"] != path || r["repo"] != span["repo"] {
            return false;
        }
        let Some(before) = file(was) else {
            return false;
        };
        let before: Vec<&str> = before.lines().collect();
        let mid = (old as usize).saturating_sub(1).min(before.len());
        let from = mid.saturating_sub(AROUND);
        let block = &before[from..(mid + AROUND + 1).min(before.len())];
        if block.is_empty() {
            return false;
        }
        // Where the block stands now, its anchor's line there.
        let moved = (lines.windows(block.len()).position(|w| w == block))
            .map(|i| (i + mid - from + 1) as u64);
        moved.is_some_and(|m| m == line || alike(r["title"].as_str().unwrap_or(""), &title(head)))
    })
}

/// The batch from reviewer answer `said` for the job `key` of reviewer record `review`.
pub(super) struct Batch {
    /// The author's text.
    pub text: String,
    /// How many it delivers; None where its answer isn't in its form, given as it is.
    pub kept: Option<u64>,
    /// How many it raised.
    pub found: u64,
    /// Each delivered: `{id, path, line, title, repo, head}`, `head` the commit it was seen at.
    pub list: Vec<Value>,
    /// How many were left out as rejected before, about unchanged code.
    pub repeated: u64,
}

pub(super) fn batch(key: &str, review: &Value, own: &Path, said: &str) -> Batch {
    let all = parse(said);
    if all.is_empty() {
        // Not in its form: its count where it said none, else its words as they are.
        let none = count(said, "findings:") == Some(0);
        return Batch {
            text: if none {
                String::new()
            } else {
                said.trim().into()
            },
            kept: none.then_some(0),
            found: 0,
            list: vec![],
            repeated: 0,
        };
    }
    let rejected = review["rejected"].as_array().cloned().unwrap_or_default();
    let short = &key[..key.len().min(6)];
    let (mut text, mut list, mut again) = (String::new(), vec![], 0);
    for s in &all {
        // Its place in the checkout it names: path there, line, span.
        let at = place(&s.head);
        let span =
            (at.as_ref()).and_then(|(p, l)| span_of(review, own, p).map(|(s, p)| (s, p, *l)));
        if let Some((span, p, l)) = &span
            && repeated(&rejected, span, p, *l, &s.head)
        {
            again += 1;
            continue;
        }
        if list.len() == MOST {
            continue;
        }
        let id = format!("{short}-{}", list.len() + 1);
        // A plan has no commits yet: its findings name none, never the line's older commit.
        let named = match review["plan"].is_string() {
            true => String::new(),
            false => {
                let named = (span.as_ref())
                    .and_then(|(sp, p, l)| commit(sp, p, *l))
                    .unwrap_or_else(|| "its commit couldn't be named".into());
                format!(" · {named}")
            }
        };
        text += &format!("### {id} · {}{named}\n{}\n", s.head, s.body.trim());
        let (path, line) = match &span {
            Some((_, p, l)) => (p.clone(), *l),
            None => at.clone().unwrap_or_default(),
        };
        let repo = span
            .as_ref()
            .map_or(Value::Null, |(s, ..)| s["repo"].clone());
        // The commit the reviewer saw its line at, for a rejection's later compare.
        let seen = (span.as_ref()).map_or(Value::Null, |(s, ..)| s["head"].clone());
        let seen = if seen == "HEAD" { Value::Null } else { seen };
        list.push(
            json!({"id": id, "path": path, "line": line, "title": title(&s.head),
            "repo": repo, "head": seen}),
        );
    }
    Batch {
        text: text.trim_end().to_string(),
        kept: Some(list.len() as u64),
        found: all.len() as u64,
        list,
        repeated: again,
    }
}

/// Its author's answer to each of `list` from its fix turn's last message `said`: `Fixed <id>` or
/// `Rejected <id>: <reason>` lines, each finding with its `outcome` and `reason`; one it didn't
/// answer has none.
pub(super) fn outcomes(said: &str, list: &[Value]) -> Vec<Value> {
    let mut out = list.to_vec();
    for line in said.lines() {
        let t = line.trim_start_matches(|c: char| " -*•`>#".contains(c));
        let lower = t.to_lowercase();
        let (how, rest) = match () {
            _ if lower.starts_with("fixed") => ("fixed", &t["fixed".len()..]),
            _ if lower.starts_with("rejected") => ("rejected", &t["rejected".len()..]),
            _ => continue,
        };
        // The one id right after its word; the rest of the line, a rejection's reason.
        let rest = rest.trim_start_matches(|c: char| " *`:".contains(c));
        let Some(f) = out.iter_mut().find(|f| {
            let id = f["id"].as_str().unwrap_or("");
            !id.is_empty()
                && rest.starts_with(id)
                && !rest[id.len()..].starts_with(|c: char| c.is_ascii_alphanumeric())
        }) else {
            continue;
        };
        let id_len = f["id"].as_str().unwrap_or("").len();
        f["outcome"] = how.into();
        if how == "rejected" {
            // Past the id's own closing quote, never one that opens the reason.
            let why = &rest[id_len..];
            let why = why.strip_prefix('`').unwrap_or(why);
            let why = why
                .trim_start_matches(|c: char| " *:—–-".contains(c))
                .trim();
            f["reason"] = why.into();
        }
    }
    out
}
