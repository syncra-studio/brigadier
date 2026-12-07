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

fn parse(text: &str) -> Vec<Said> {
    let mut out: Vec<Said> = vec![];
    for line in text.lines() {
        let t = line.trim_start();
        let head = t.starts_with('#').then(|| {
            let t = t.trim_start_matches('#').trim();
            let (n, rest) = t.split_once(['.', ')'])?;
            n.trim().parse::<u64>().ok()?;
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

/// The span of the reviewed checkout `path` is in: its own record, or the reviewer's own worktree
/// `own` at its head for a session's review, which has no range.
fn span_of(review: &Value, own: &Path, path: &str) -> Value {
    let spans = review["spans"].as_array().cloned().unwrap_or_default();
    (spans.into_iter())
        .find(|s| {
            Path::new(s["at"].as_str().unwrap_or(""))
                .join(path)
                .exists()
        })
        .unwrap_or_else(|| json!({"repo": "", "at": own.display().to_string(), "head": "HEAD"}))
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

/// Whether finding `path:line` "`head`" is one its author rejected before (`rejected`), about a
/// file unchanged since: its title alike or its line the same.
fn repeated(rejected: &[Value], span: &Value, path: &str, line: u64, head: &str) -> bool {
    rejected.iter().any(|r| {
        let same = r["path"] == path
            && (r["line"] == line || alike(r["title"].as_str().unwrap_or(""), &title(head)));
        let (Some(was), Some(at), Some(now)) = (
            r["head"].as_str(),
            span["at"].as_str(),
            span["head"].as_str(),
        ) else {
            return false;
        };
        same && r["repo"] == span["repo"]
            && git(at, &["diff", "--quiet", was, now, "--", path]).is_some()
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
    /// Each delivered: `{id, path, line, title, repo}`.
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
        let at = place(&s.head);
        let span = at.as_ref().map(|(p, _)| span_of(review, own, p));
        if let (Some((p, l)), Some(span)) = (&at, &span)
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
                let named = (at.as_ref().zip(span.as_ref()))
                    .and_then(|((p, l), sp)| commit(sp, p, *l))
                    .unwrap_or_else(|| "its commit couldn't be named".into());
                format!(" · {named}")
            }
        };
        text += &format!("### {id} · {}{named}\n{}\n", s.head, s.body.trim());
        let (path, line) = at.clone().unwrap_or_default();
        let repo = span.as_ref().map_or(Value::Null, |s| s["repo"].clone());
        list.push(
            json!({"id": id, "path": path, "line": line, "title": title(&s.head), "repo": repo}),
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
        let how = match () {
            _ if lower.starts_with("fixed") => "fixed",
            _ if lower.starts_with("rejected") => "rejected",
            _ => continue,
        };
        for f in out.iter_mut() {
            let id = f["id"].as_str().unwrap_or("").to_string();
            let Some((_, rest)) = t.split_once(id.as_str()).filter(|_| !id.is_empty()) else {
                continue;
            };
            f["outcome"] = how.into();
            if how == "rejected" {
                // Past the id's own closing quote, never one that opens the reason.
                let rest = rest.strip_prefix('`').unwrap_or(rest);
                let why = rest
                    .trim_start_matches(|c: char| " *:—–-".contains(c))
                    .trim();
                f["reason"] = why.into();
            }
        }
    }
    out
}
