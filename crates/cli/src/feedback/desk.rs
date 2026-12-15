//! Collect bounded diagnostic excerpts and file the exact draft the reporter reviewed.
use super::{FILE_SECS, READ_SECS, details, gh_run, last_url, signed_in, write};
use base64::{Engine, engine::general_purpose::STANDARD};
use brigadier_core::{check_id, feedback as fb, session_dir};
use brigadier_frames::log;
use regex::Regex;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::LazyLock;

static PRIVATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r#"(?ix)-----BEGIN\s+[^\r\n]*PRIVATE\sKEY-----[\s\S]*?(?:-----END\s+[^\r\n]*PRIVATE\sKEY-----|\z)|(?:authorization|cookie|set-cookie|api[_-]?key|access[_-]?key|secret|password|passwd|token)["']?\s*[:=]\s*[^\r\n]+|bearer\s+[^\s]+|(?:github_pat_|gh[pousr]_|sk-|xox[baprs]-|AKIA)[A-Za-z0-9_-]+|\beyJ[\w-]+\.[\w-]+\.[\w-]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|/(?:Users|home)/[^/\s]+|[a-z]:\\Users\\[^\\\s]+"#
).expect("feedback redactions")
});
fn clean(text: &str) -> String {
    PRIVATE.replace_all(text, "[hidden]").into_owned()
}

fn recent_file(path: &Path) -> io::Result<String> {
    let mut file = File::open(path)?;
    let meta = file.metadata()?;
    // The app and daemon write on different schedules. Leave a stale log out.
    if meta
        .modified()?
        .elapsed()
        .is_ok_and(|age| age.as_secs() > 600)
    {
        return Ok(String::new());
    }
    let size = meta.len();
    file.seek(SeekFrom::Start(size.saturating_sub(16384)))?;
    let mut buf = vec![];
    file.take(16384).read_to_end(&mut buf)?;
    let text = clean(&String::from_utf8_lossy(&buf));
    let complete = if size > 16384 {
        text.split_once('\n').map_or("", |(_, s)| s)
    } else {
        &text
    };
    Ok(last_lines(complete, 12))
}

fn last_lines(text: &str, count: usize) -> String {
    let mut lines: Vec<_> = text.lines().rev().take(count).collect();
    lines.reverse();
    lines
        .into_iter()
        .map(|l| l.chars().take(400).collect::<String>())
        .collect::<Vec<_>>()
        .join("\n")
}

fn agent_log(path: &Path) -> io::Result<String> {
    let mut reader = log::Reader::open(path, 0, 0)?;
    let bytes = path.metadata()?.len();
    if bytes > 1024 * 1024 {
        reader.sync_to(bytes - 1024 * 1024)?;
    }
    let mut lines = VecDeque::new();
    let since = log::now_ms().saturating_sub(600_000);
    // Skip the content of turns, prompts and tool results. These frames are the runner's diagnostics.
    while let Some(f) = reader.next_with(|kind| kind == log::ERR)? {
        if f.ts < since {
            continue;
        }
        let stderr;
        let what = match f.kind {
            log::ERR => {
                stderr = last_lines(&clean(&String::from_utf8_lossy(&f.data)), 3);
                stderr.trim()
            }
            log::SPAWNED => "Agent started",
            log::EXITED => "Agent exited",
            log::STOPPED => "Agent stopped",
            _ => continue,
        };
        lines.push_back(format!("{}  {what}", f.ts));
        if lines.len() > 12 {
            lines.pop_front();
        }
    }
    Ok(lines.into_iter().collect::<Vec<_>>().join("\n"))
}
pub(super) fn context(data: &Path, session: Option<&String>) -> io::Result<Value> {
    let agent = if let Some(id) = session {
        check_id(id)?;
        agent_log(&session_dir(data, id).join("log")).unwrap_or_default()
    } else {
        String::new()
    };
    let excerpt = |name| recent_file(&data.join(name)).unwrap_or_default();
    Ok(
        json!({"ok":true, "system":details(data).1.join(" · "), "app":excerpt("app.log"),"daemon":excerpt("daemon.log"),"agent":agent}),
    )
}

/// A note with no title is one issue: its title is the note's first line, and it is checked as a
/// whole for an issue it repeats.
#[derive(Deserialize)]
struct Note {
    #[serde(default)]
    screenshot: bool,
    #[serde(default)]
    title: String,
    body: String,
}
pub(super) fn prepare(data: &Path, raw: &str) -> io::Result<Value> {
    let note: Note = serde_json::from_str(raw)?;
    let one = note.title.trim().is_empty();
    let body = clean(note.body.trim());
    let title = match one {
        true => clean(&super::title(&body)),
        false => clean(note.title.trim()),
    };
    let reply = write(
        data,
        &if one {
            body.clone()
        } else {
            format!("{title}\n\n{body}")
        },
    )?;
    let reports: Vec<fb::Report> =
        serde_json::from_value(reply["reports"].clone()).unwrap_or_default();
    // The bar's note goes as the user wrote it, with the duplicate the writer found when it saw one report.
    let drafts: Vec<Value> = if one || reports.len() <= 1 {
        let duplicate = (reports.len() == 1)
            .then(|| reports[0].duplicate.as_ref())
            .flatten();
        vec![
            json!({"title":title,"body":body,"duplicate":duplicate.map(|d|d.number),
            "duplicate_title":duplicate.map(|d|clean(&d.title)),"duplicate_url":duplicate.map(|d|&d.url)}),
        ]
    } else {
        reports
            .iter()
            .map(|report| {
                json!({"title":clean(&report.title),"body":clean(&fb::issue_body(report, "", &[])),
            "duplicate":report.duplicate.as_ref().map(|d|d.number)})
            })
            .collect()
    };
    let access = note
        .screenshot
        .then(signed_in)
        .flatten()
        .map(|gh| check_attachment(&gh));
    Ok(
        json!({"ok":true,"drafts":drafts,"browser_attachment":matches!(access, Some(Ok(false))),
        "screenshot_notice":access.and_then(Result::err)}),
    )
}

// gh can create the issue even when its attachment fails. Check before any public write.
fn check_attachment(gh: &Path) -> Result<bool, &'static str> {
    let repo = format!("repos/{}", fb::REPO);
    let access = gh_run(
        gh,
        &[
            "api",
            "--hostname",
            "github.com",
            &repo,
            "--jq",
            ".permissions.push",
        ],
        READ_SECS,
    );
    match access
        .as_ref()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| out.stdout.trim_ascii())
    {
        Some(b"false") => return Ok(false),
        Some(b"true") => {}
        _ => {
            return Err(
                "Couldn’t confirm GitHub write access for this screenshot. Try again or uncheck Screenshot.",
            );
        }
    }
    let help = gh_run(gh, &["issue", "create", "--help"], READ_SECS)
        .map_err(|_| "Couldn’t check the GitHub CLI. Try again or uncheck Screenshot.")?;
    if !help.status.success() || !String::from_utf8_lossy(&help.stdout).contains("--attach") {
        return Err(
            "Update GitHub CLI to version 2.99 or later, or uncheck Screenshot to post without it.",
        );
    }
    Ok(true)
}

#[derive(Deserialize)]
struct Post {
    title: String,
    body: String,
    #[serde(default)]
    parts: Vec<String>,
    duplicate: Option<u64>,
    image: Option<String>,
}

// The first part is the description. Each remaining part is one reviewed, fenced section.
fn trim_logs(parts: &[String], keep: usize) -> String {
    let mut body = parts[0].clone();
    for part in &parts[1..] {
        let log = part.starts_with("### App log\n")
            || part.starts_with("### Daemon log\n")
            || part.starts_with("### Agent log\n");
        if !log {
            body.push_str("\n\n");
            body.push_str(part);
        } else if keep > 0 {
            let lines: Vec<_> = part.lines().collect();
            if lines.len() >= 5 {
                body.push_str("\n\n");
                body.push_str(&lines[..3].join("\n"));
                body.push('\n');
                body.push_str(&lines[(lines.len() - 1).saturating_sub(keep).max(3)..].join("\n"));
            }
        }
    }
    body.push_str("\n\nLog excerpts were trimmed to fit the GitHub link.");
    body
}

pub(super) fn issue_url(title: &str, body: &str) -> String {
    let repo = fb::REPO;
    let (title, body) = (super::encode(title), super::encode(body));
    format!("https://github.com/{repo}/issues/new?title={title}&body={body}")
}

impl Post {
    fn browser(&self) -> Value {
        let body = self.body.as_str();
        let handoff = |url: String, text: Option<&str>| json!({"ok":true,"browser":true,"url":url,"text":text});
        if let Some(issue) = self.duplicate {
            return handoff(
                format!(
                    "https://github.com/{}/issues/{issue}#new_comment_field",
                    fb::REPO
                ),
                Some(body),
            );
        }
        // Windows opens external URLs through ShellExecute, which also limits their length.
        let limit = if cfg!(windows) { 2000 } else { super::MAX_URL };
        let url = issue_url(&self.title, body);
        if url.len() <= limit {
            return handoff(url, None);
        }
        // Keep the latest complete lines from each log. Preserve the report and every other selected section.
        if !self.parts.is_empty() && self.parts.join("\n\n") == body {
            // Diagnostics contain at most twelve lines per log.
            for keep in (0..=12).rev() {
                let url = issue_url(&self.title, &trim_logs(&self.parts, keep));
                if url.len() <= limit {
                    return handoff(url, None);
                }
            }
        }
        // The description itself is longer than a link. Hand over the complete reviewed text first.
        handoff(issue_url(&self.title, ""), Some(body))
    }
}
pub(super) fn post(raw: &str) -> io::Result<Value> {
    let post: Post = serde_json::from_str(raw)?;
    if post.title.trim().is_empty() || post.body.trim().is_empty() || post.body.len() > 64_000 {
        return Err(io::Error::other(
            "The issue needs a title and a body of at most 64 KB.",
        ));
    }
    let Some(gh) = signed_in() else {
        // No GitHub CLI on this computer: GitHub opens with the report filled in instead.
        if super::gh().is_none() {
            return Ok(post.browser());
        }
        return Err(io::Error::other("Sign in to GitHub and try again."));
    };
    let tmp = tempfile::tempdir()?;
    let body = tmp.path().join("report.md");
    fs::write(&body, &post.body)?;
    let number = post.duplicate.unwrap_or_default().to_string();
    let mut args = if post.duplicate.is_some() {
        vec!["issue", "comment", &number]
    } else {
        vec!["issue", "create", "--title", &post.title]
    };
    let repo = format!("github.com/{}", fb::REPO);
    args.extend([
        "--repo",
        &repo,
        "--body-file",
        body.to_str()
            .ok_or_else(|| io::Error::other("Invalid temporary path"))?,
    ]);
    let image = tmp.path().join("screenshot.png");
    let attachment;
    if let Some(png) = &post.image {
        if png.len() > 14_000_000 {
            return Err(io::Error::other("Screenshot exceeds GitHub’s image limit."));
        }
        let bytes = STANDARD.decode(png).map_err(io::Error::other)?;
        if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err(io::Error::other("Invalid screenshot."));
        }
        if !check_attachment(&gh).map_err(io::Error::other)? {
            if post.parts.is_empty() {
                return Err(io::Error::other(
                    "Update Brigadier to send this screenshot using your browser.",
                ));
            }
            return Ok(post.browser());
        }
        fs::write(&image, bytes)?;
        attachment = format!(
            "{}#Annotated screenshot",
            image
                .to_str()
                .ok_or_else(|| io::Error::other("Invalid screenshot path"))?
        );
        args.extend(["--attach", &attachment]);
    }
    let output = gh_run(&gh, &args, FILE_SECS).map_err(io::Error::other)?;
    let url = last_url(&output.stdout);
    if let Some(url) = url {
        let warning = (!output.status.success()).then(|| {
            let details = clean(&String::from_utf8_lossy(&output.stderr));
            if post.image.is_some() {
                format!("GitHub posted the report but could not confirm the screenshot upload. Open the link to check it. {}", details.trim())
            } else {
                details
            }
        });
        return Ok(json!({"ok":true,"url":url,"warning":warning}));
    }
    let reason = clean(&String::from_utf8_lossy(&output.stderr));
    Err(io::Error::other(if reason.trim().is_empty() {
        "GitHub did not return an issue link."
    } else {
        reason.trim()
    }))
}
