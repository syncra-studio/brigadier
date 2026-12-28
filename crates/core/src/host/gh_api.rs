//! GitHub's API through the user's own gh. Every call reads the reply's headers too: the ETag, so a
//! look that finds nothing new is a free 304 [D207], what is left of the rate limit, so background
//! looks leave the user some, and the page where an organization's single sign-on is approved.

use super::{GH_SECS, Gh, Repo, cache, failed, invalidate_cli_if_missing};
use brigadier_frames::system;
use serde_json::Value;

/// Proposed: this many reads go out at once.
const AT_ONCE: usize = 8;

/// What one REST read found: its body and ETag, None when nothing changed since the ETag sent, or
/// why it couldn't be read.
pub(super) type Read = Result<Option<(Value, Option<String>)>, String>;

struct Reply {
    status: u16,
    etag: Option<String>,
    body: Value,
    /// What gh itself said, for a reply with no message of its own.
    failed: String,
    stderr: String,
}

/// One `gh api` call on `repo`'s host, its headers noted for the next ones.
fn call(gh: &Gh, repo: &Repo, args: &[&str]) -> Result<Reply, String> {
    let mut command = gh.command();
    command
        .args(["api", "-i", "--hostname", &repo.host])
        .args(args);
    let out = system::run(&mut command, GH_SECS).inspect_err(|_| {
        invalidate_cli_if_missing("gh", &gh.path);
    })?;
    // gh prints the status line and headers, a blank line, then the body; a 304 or an error exits
    // non-zero with the same shape.
    let text = String::from_utf8_lossy(&out.stdout);
    let (mut status, mut etag, mut at) = (0, None, 0);
    let mut quota = cache::Headers::default();
    for line in text.split_inclusive('\n') {
        at += line.len();
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if status == 0 {
            let code = line.split(' ').nth(1).and_then(|s| s.parse().ok());
            status = code.unwrap_or(0);
        } else if let Some((key, value)) = line.split_once(':') {
            let value = value.trim();
            match key.to_ascii_lowercase().as_str() {
                "etag" => etag = Some(value.to_string()),
                "x-ratelimit-remaining" => quota.remaining = value.parse().ok(),
                "x-ratelimit-limit" => quota.limit = value.parse().ok(),
                "x-ratelimit-reset" => quota.reset = value.parse().ok(),
                "x-ratelimit-resource" => quota.resource = Some(value.to_string()),
                "retry-after" => quota.retry_after = value.parse().ok(),
                "x-github-sso" => {
                    let url = value.split(';').find_map(|p| p.trim().strip_prefix("url="));
                    if let Some(url) = url {
                        cache::note_sso(&repo.host, url);
                    }
                }
                _ => {}
            }
        }
    }
    cache::note_quota(&repo.host, gh.login.as_deref(), &quota);
    Ok(Reply {
        status,
        etag,
        body: serde_json::from_str(text.get(at..).unwrap_or("")).unwrap_or_default(),
        failed: failed(&out),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
    })
}

/// One GraphQL read on `repo` through `gh` [D207], `$owner` and `$name` set: its data, and why a part
/// of it couldn't be read; or why none could, forgetting the account only on real auth/access errors.
pub(super) fn graphql(
    gh: &Gh,
    repo: &Repo,
    query: &str,
    vars: &[(&str, &str)],
) -> Result<(Value, Option<String>), String> {
    let (owner, name) = repo.path.split_once('/').unwrap_or((&repo.path, ""));
    let set = [("query", query), ("owner", owner), ("name", name)];
    let fields: Vec<String> = (set.iter().chain(vars))
        .map(|(key, value)| format!("{key}={value}"))
        .collect();
    let mut args = vec!["graphql"];
    args.extend(fields.iter().flat_map(|f| ["-f", f.as_str()]));
    let reply = call(gh, repo, &args)?;
    let why = (reply.body["errors"].as_array().into_iter().flatten())
        .filter_map(|e| e["message"].as_str())
        .collect::<Vec<_>>()
        .join("\n");
    if reply.body["data"].is_object() {
        if cache::is_rate_limit(&why) {
            cache::note_rate_limit(&repo.host);
        }
        return Ok((reply.body["data"].clone(), (!why.is_empty()).then_some(why)));
    }
    let why = match why.is_empty() {
        true => reply.failed,
        false => why,
    };
    cache::handle_error(repo, gh, &format!("{why}\n{}", reply.stderr), 0);
    Err(why)
}

/// `path` read through gh, sent with the ETag it was last kept with.
pub(super) fn rest(gh: &Gh, repo: &Repo, path: &str, etag: Option<&str>) -> Read {
    let sent = etag.map(|e| format!("If-None-Match: {e}"));
    let mut args = vec![path];
    if let Some(sent) = &sent {
        args.extend(["-H", sent]);
    }
    let reply = call(gh, repo, &args)?;
    match reply.status {
        304 => Ok(None),
        200..=299 => Ok(Some((reply.body, reply.etag))),
        _ => Err(refused(gh, repo, reply)),
    }
}

/// One REST write: `args` are gh's own, the method, path and fields.
pub(super) fn write(gh: &Gh, repo: &Repo, args: &[&str]) -> Result<Value, String> {
    let reply = call(gh, repo, args)?;
    match reply.status {
        200..=299 => Ok(reply.body),
        _ => Err(refused(gh, repo, reply)),
    }
}

fn refused(gh: &Gh, repo: &Repo, reply: Reply) -> String {
    let said = reply.body["message"].as_str();
    let why = said.map_or(reply.failed, String::from);
    let combined = format!("{why}\n{}", reply.stderr);
    cache::handle_error(repo, gh, &combined, reply.status);
    why
}

/// Each of `paths` read with its ETag, a few at once.
pub(super) fn rest_all(gh: &Gh, repo: &Repo, paths: &[(String, Option<String>)]) -> Vec<Read> {
    paths
        .chunks(AT_ONCE)
        .flat_map(|chunk| {
            std::thread::scope(|s| {
                let reads: Vec<_> = (chunk.iter())
                    .map(|(path, etag)| s.spawn(|| rest(gh, repo, path, etag.as_deref())))
                    .collect();
                let joined = reads.into_iter().map(|r| r.join());
                joined
                    .map(|r| r.unwrap_or_else(|_| Err("The read stopped.".into())))
                    .collect::<Vec<_>>()
            })
        })
        .collect()
}

/// Whether `path` still reads as it did at the last look, asked with the ETag kept in memory. The
/// first look, one kept too long and any failure all say no, so the caller reads it in full.
pub(super) fn unchanged(gh: &Gh, repo: &Repo, path: &str) -> bool {
    let key = format!("{}@{}/{path}", gh.login.as_deref().unwrap_or(""), repo.host);
    let was = cache::etag(&key);
    match rest(gh, repo, path, was.as_deref()) {
        Ok(None) => true,
        Ok(Some((_, Some(tag)))) => {
            cache::keep_etag(key, tag);
            false
        }
        _ => false,
    }
}
