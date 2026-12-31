//! Session commit listing with full 40-character IDs for `brigadier now`.

use super::super::text::{git_result, head};
use crate::Spec;
use serde_json::{Value, json};

/// Maximum session commits listed with full 40-char IDs before folding older ones.
const GIT_SESSION_COMMITS_MAX: usize = 24;
/// Maximum bytes of session commit lines listed before folding older ones.
const GIT_SESSION_COMMITS_CAP: usize = 1_300;
/// Fallback recent repo commits shown when this session has made none yet.
const GIT_FALLBACK_COMMITS: usize = 5;
/// Character cap on a single commit subject line.
const GIT_SUBJECT_CHARS: usize = 100;

fn parse_commits(log: &str) -> Vec<(String, String)> {
    log.lines()
        .filter_map(|l| {
            let (sha, subj) = l.split_once('\t')?;
            Some((sha.to_string(), head(subj.trim(), GIT_SUBJECT_CHARS)))
        })
        .collect()
}

fn format_commit_list(
    heading: &str,
    rows: &[(String, String)],
    total: usize,
    list_cmd: &str,
    scope: &str,
) -> (String, Value) {
    let mut out = format!("- {heading}:\n");
    let mut kept: Vec<&(String, String)> = Vec::new();
    let mut used = 0usize;
    for row in rows.iter().take(GIT_SESSION_COMMITS_MAX) {
        let line = format!("  {} {}\n", row.0, row.1);
        if !kept.is_empty() && used + line.len() > GIT_SESSION_COMMITS_CAP {
            break;
        }
        used += line.len();
        out += &line;
        kept.push(row);
    }
    let omitted = total.saturating_sub(kept.len());
    if omitted > 0 {
        let noun = if omitted == 1 { "commit" } else { "commits" };
        out += &format!("  ({omitted} older {noun} omitted: `{list_cmd}`)\n");
    }
    let j = json!({
        "commits_scope": scope,
        "commits": kept.iter().map(|(h, s)| format!("{h} {s}")).collect::<Vec<_>>(),
        "session_commits": if scope == "session" {
            json!(kept.iter().map(|(h, s)| json!({"id": h, "subject": s})).collect::<Vec<_>>())
        } else {
            json!([])
        },
        "session_commits_total": if scope == "session" { total } else { 0 },
        "session_commits_omitted": if scope == "session" { omitted } else { 0 },
        "session_commits_cmd": list_cmd,
    });
    (out, j)
}

fn fallback_commits(cwd: &str) -> (String, Value) {
    let n = GIT_FALLBACK_COMMITS.to_string();
    match git_result(cwd, &["log", "-n", &n, "--format=%H%x09%s"]) {
        Ok(log) if !log.is_empty() => {
            let rows = parse_commits(&log);
            let total = git_result(cwd, &["rev-list", "--count", "HEAD"])
                .ok()
                .and_then(|s| s.trim().parse::<usize>().ok())
                .unwrap_or(rows.len());
            format_commit_list(
                "Last commits",
                &rows,
                total,
                "git log --format=\"%H %s\"",
                "repo",
            )
        }
        Ok(_) => (String::new(), json!({})),
        Err(e) => (
            format!("- Last commits: could not read ({})\n", head(&e, 100)),
            json!({"commits_error": e}),
        ),
    }
}

/// Lists this session's own commits (full 40-char ID + subject, newest first), naming how many
/// older ones are left out and the exact git command that lists all of them.
pub(super) fn render(spec: &Spec, cwd: &str) -> (String, Value) {
    let fetch_n = (GIT_SESSION_COMMITS_MAX + 1).to_string();
    let base = crate::worktrees::base_commit(&spec.dir)
        .or_else(|| spec.start_commit.clone())
        .or_else(|| {
            crate::rewind::Store::of(spec)
                .and_then(|s| s.records().into_iter().find_map(|r| r.before.head))
        });

    let range_spec: Option<(String, String, String, Vec<String>)> = if let Some(ref b) = base
        && git_result(cwd, &["merge-base", "--is-ancestor", b, "HEAD"]).is_ok()
    {
        let r = format!("{b}..HEAD");
        let short = &b[..b.len().min(7)];
        Some((
            format!("since {short}"),
            format!("git log {r} --format=\"%H %s\""),
            r.clone(),
            vec!["rev-list".into(), "--count".into(), r],
        ))
    } else if let Some(br) = crate::worktrees::base(&spec.dir)
        && git_result(
            cwd,
            &["rev-parse", "--verify", "--quiet", &format!("{br}^{{commit}}")],
        )
        .is_ok()
    {
        let r = format!("{br}..HEAD");
        Some((
            format!("since {br}"),
            format!("git log {r} --format=\"%H %s\""),
            r.clone(),
            vec!["rev-list".into(), "--count".into(), r],
        ))
    } else {
        None
    };

    if let Some((since_lbl, list_cmd, range, count_args)) = range_spec {
        match git_result(cwd, &["log", "-n", &fetch_n, &range, "--format=%H%x09%s"]) {
            Ok(log) => {
                let rows = parse_commits(&log);
                if !rows.is_empty() {
                    let total = if rows.len() > GIT_SESSION_COMMITS_MAX {
                        let refs: Vec<&str> = count_args.iter().map(String::as_str).collect();
                        git_result(cwd, &refs)
                            .ok()
                            .and_then(|s| s.trim().parse::<usize>().ok())
                            .unwrap_or(rows.len())
                    } else {
                        rows.len()
                    };
                    return format_commit_list(
                        &format!("Session commits ({total} {since_lbl}, newest first)"),
                        &rows,
                        total,
                        &list_cmd,
                        "session",
                    );
                }
                let (fb_txt, mut fb_j) = fallback_commits(cwd);
                fb_j["session_commits_cmd"] = list_cmd.into();
                return (
                    format!("- Session commits: none yet ({since_lbl})\n{fb_txt}"),
                    fb_j,
                );
            }
            Err(e) => {
                return (
                    format!("- Session commits: could not read ({})\n", head(&e, 100)),
                    json!({"commits_error": e}),
                );
            }
        }
    }

    if spec.created > 0 {
        let secs = spec.created / 1000;
        let since_arg = format!("--since=@{secs}");
        let list_cmd = format!("git log {since_arg} --format=\"%H %s\"");
        if let Ok(log) = git_result(
            cwd,
            &["log", "-n", &fetch_n, &since_arg, "--format=%H%x09%s"],
        ) {
            let rows = parse_commits(&log);
            if !rows.is_empty() {
                let total = if rows.len() > GIT_SESSION_COMMITS_MAX {
                    git_result(cwd, &["rev-list", "--count", &since_arg, "HEAD"])
                        .ok()
                        .and_then(|s| s.trim().parse::<usize>().ok())
                        .unwrap_or(rows.len())
                } else {
                    rows.len()
                };
                return format_commit_list(
                    &format!("Session commits ({total} since session start, newest first)"),
                    &rows,
                    total,
                    &list_cmd,
                    "session",
                );
            }
        }
    }

    fallback_commits(cwd)
}
