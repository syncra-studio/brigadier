//! Per-conversation files, recorded before removal so delete can retry after a failure.

use super::Claude;
use crate::adapters::setup::{first_field, newest};
use crate::adapters::{Cut, Failed, Fork, Forked, Rewound, cli_home, drop_lines};
use crate::fold::Boundary;
use crate::{Run, Spec};
use brigadier_frames::log;
use brigadier_frames::system::s;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::{fs, io};

fn manifest(spec: &Spec, resume: &str) -> PathBuf {
    spec.dir.join(format!("claude-{resume}.paths"))
}

fn recorded(spec: &Spec, resume: &str) -> io::Result<Vec<PathBuf>> {
    match fs::read(manifest(spec, resume)) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e),
    }
}

/// Claude's temp roots for this session: each folder a host recorded, then the defaults.
fn temp_roots(spec: &Spec) -> BTreeSet<(PathBuf, PathBuf)> {
    let mut roots = BTreeSet::new();
    // Its spawn frames alone: normalizing a long log's every line, once per conversation, took seconds.
    let mut reader = log::Reader::open(&spec.dir.join("log"), 0, 0).ok();
    while let Some(Ok(Some(frame))) = reader.as_mut().map(|r| r.next_with(|k| k == log::SPAWNED)) {
        let item = match frame.kind == log::SPAWNED {
            true => serde_json::from_slice(&frame.data).unwrap_or(serde_json::Value::Null),
            false => continue,
        };
        if item["backend"] == "claude" {
            let temp = s(&item, &["temp_dir"]);
            let cwd = s(&item, &["cwd"]);
            if !temp.is_empty() && !cwd.is_empty() {
                roots.insert((PathBuf::from(temp), PathBuf::from(cwd)));
            }
        }
    }
    // Older hosts did not record TMPDIR; macOS also documents /private/tmp as its default.
    roots.insert((std::env::temp_dir(), PathBuf::from(&spec.cwd)));
    #[cfg(target_os = "macos")]
    roots.insert((PathBuf::from("/private/tmp"), PathBuf::from(&spec.cwd)));
    roots
}

/// Its per-folder scratch folders under `claude-<uid>` (Unix) or `%TEMP%\claude-*` (Windows).
pub fn scratch(spec: &Spec) -> Vec<PathBuf> {
    #[cfg(not(unix))]
    {
        let user = std::env::var("USERNAME").unwrap_or_default();
        let prefix = if user.is_empty() {
            "claude".to_string()
        } else {
            format!("claude-{user}")
        };
        temp_roots(spec)
            .into_iter()
            .flat_map(|(temp, cwd)| {
                let slug = project_slug(&cwd);
                [
                    temp.join(&prefix).join(&slug),
                    temp.join("claude").join(&slug),
                ]
            })
            .collect()
    }
    #[cfg(unix)]
    {
        temp_roots(spec)
            .into_iter()
            .map(|(temp, cwd)| {
                temp.join(format!("claude-{}", unsafe { libc::getuid() }))
                    .join(project_slug(&cwd))
            })
            .collect()
    }
}

/// One conversation's scratch folders.
pub fn scratch_of(spec: &Spec, resume: &str) -> Vec<PathBuf> {
    scratch(spec).into_iter().map(|d| d.join(resume)).collect()
}

/// What every conversation in its folder shares: its project folder, memory and scratch.
pub fn shared(spec: &Run) -> Vec<PathBuf> {
    let dir = project_dir(spec);
    let mut dirs = vec![dir.join("memory"), dir];
    dirs.extend(scratch(spec));
    dirs
}

/// Its transcript and the folder beside it, transcripts it set aside (`<id>.orphaned-…`,
/// `<id>.jsonl.superseded-…`), and per session in its home: checkpoints, environment, task list,
/// debug log; and its temp folders.
pub fn external(spec: &Run, resume: &str) -> Vec<PathBuf> {
    let mut paths = recorded(spec, resume).unwrap_or_default();
    paths.push(cli_home(spec, ".claude", "debug").join(format!("{resume}.txt")));
    for rest in ["file-history", "session-env", "tasks"] {
        paths.push(cli_home(spec, ".claude", rest).join(resume));
    }
    // Each folder it ran in: a note's side chat moves with its note into the session [D287].
    let dirs: BTreeSet<PathBuf> = (temp_roots(spec).into_iter())
        .map(|(_, cwd)| cli_home(spec, ".claude", "projects").join(project_slug(&cwd)))
        .collect();
    for dir in dirs {
        paths.extend([dir.join(format!("{resume}.jsonl")), dir.join(resume)]);
        paths.extend(
            fs::read_dir(&dir)
                .into_iter()
                .flatten()
                .flatten()
                .filter(|e| {
                    e.file_name()
                        .to_string_lossy()
                        .starts_with(&format!("{resume}."))
                })
                .map(|e| e.path()),
        );
    }
    paths.extend(scratch_of(spec, resume));
    paths.extend(unclosed(spec, resume));
    paths.sort();
    paths.dedup();
    // Keep shared lastSessionId, plugin usage rows and project memory; no project-wide purge.
    paths
}

/// What a run of it that was killed left, which only the run itself removes: its
/// `sessions/<pid>.json` naming this conversation, the key beside it and the socket it names. Its
/// shell snapshot stays: nothing names it, and its time can be another run's.
fn unclosed(spec: &Run, resume: &str) -> Vec<PathBuf> {
    let sessions = cli_home(spec, ".claude", "sessions");
    let mut paths = vec![];
    for entry in fs::read_dir(&sessions).into_iter().flatten().flatten() {
        let path = entry.path();
        let Some(pid) = (path.extension() == Some("json".as_ref()))
            .then(|| path.file_stem()?.to_str()?.parse::<i32>().ok())
            .flatten()
        else {
            continue;
        };
        let Some(v) = fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        else {
            continue;
        };
        // A run still going keeps its own.
        if s(&v, &["sessionId"]) != resume || brigadier_frames::procs::alive(pid) {
            continue;
        }
        let socket = PathBuf::from(s(&v, &["messagingSocketPath"]));
        if socket.is_absolute() && socket.file_name() == Some(format!("{pid}.sock").as_ref()) {
            paths.push(socket);
        }
        let key = |name: &str| name.starts_with(&format!("{pid}.")) && name.ends_with(".key");
        let names = fs::read_dir(&sessions).into_iter().flatten().flatten();
        paths.extend(
            names
                .filter(|e| key(&e.file_name().to_string_lossy()))
                .map(|e| e.path()),
        );
        paths.push(path);
    }
    paths
}

pub fn forget(spec: &Run, resume: &str) -> io::Result<()> {
    recorded(spec, resume)?;
    crate::write_atomic(
        &manifest(spec, resume),
        &serde_json::to_vec(&external(spec, resume))?,
    )?;
    drop_lines(
        &cli_home(spec, ".claude", "history.jsonl"),
        "sessionId",
        resume,
    )?;
    Ok(())
}

/// Where the CLI keeps transcripts for a working folder: its real path with every
/// non-alphanumeric character turned into '-'.
pub(super) fn project_dir(spec: &Run) -> PathBuf {
    cli_home(spec, ".claude", "projects").join(project_slug(Path::new(&spec.cwd)))
}

/// Its transcript: the CLI keeps writing to the one in the folder it started in, also after a
/// note's side chat moves into its session [D287], so it's looked for in each folder it ran in.
pub(super) fn transcript(spec: &Run, resume: &str) -> PathBuf {
    let name = format!("{resume}.jsonl");
    (temp_roots(spec).into_iter())
        .map(|(_, cwd)| {
            cli_home(spec, ".claude", "projects")
                .join(project_slug(&cwd))
                .join(&name)
        })
        .find(|path| path.exists())
        .unwrap_or_else(|| project_dir(spec).join(name))
}

/// Whether its transcript is gone. A fork's first launch resumes its source, whose transcript is in
/// the source's folder.
pub(super) fn lost(spec: &Run, resume: &str) -> bool {
    !spec.branch && !transcript(spec, resume).exists()
}

/// The folder each transcript was written in, from its first line, linked profiles' too.
pub(super) fn projects(name: &str) -> Vec<PathBuf> {
    (crate::account::cli_homes(name, ".claude").iter())
        .flat_map(|home| newest(&home.join("projects"), ".jsonl", 1, 300))
        .filter_map(|p| first_field(&p, &["cwd"]).map(PathBuf::from))
        .collect()
}

/// Resolved through its nearest existing parent: delete removes a worktree before its files.
fn project_slug(cwd: &Path) -> String {
    crate::git::watch::resolved(cwd)
        .display()
        .to_string()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

/// Whether the record of `conv` still holds `entry`, in any folder: checks the session's own
/// project slug first (fast path), then falls back to scanning other project dirs.
pub(super) fn holds(spec: &Run, conv: &str, entry: &str) -> bool {
    let file_has = |path: &Path| {
        use std::io::BufRead;
        let Ok(file) = std::fs::File::open(path) else {
            return false;
        };
        std::io::BufReader::new(file)
            .lines()
            .map_while(Result::ok)
            .any(|line| line.contains(entry))
    };
    let projects = cli_home(spec, ".claude", "projects");
    let name = format!("{conv}.jsonl");
    let own = projects
        .join(project_slug(Path::new(&spec.cwd)))
        .join(&name);
    if own.is_file() {
        return file_has(&own);
    }
    let dirs = std::fs::read_dir(projects);
    (dirs.into_iter().flatten().flatten()).any(|d| file_has(&d.path().join(&name)))
}

/// Its CLI makes a fork only on the fork's first launch, `--resume <conv>
/// --resume-session-at=<entry> --fork-session` [D1089]: until then nothing is made, so there is
/// nothing to list or remove, and `fork` hands back the source's own `conv`.
impl Fork for Claude {
    fn fork(
        &self,
        spec: &Run,
        at: &Boundary,
        _next: Option<&Boundary>,
        _cwd: &Path,
    ) -> Result<Forked, Failed> {
        match &at.end {
            Some(entry) if holds(spec, &at.conv, entry) => Ok(Forked {
                conv: at.conv.clone(),
                turns: 0,
            }),
            _ => Err(Failed::Refused(
                "Claude's record of this conversation no longer has that point.".into(),
            )),
        }
    }

    fn forks(&self, _spec: &Run, _conv: &str) -> Option<Vec<String>> {
        Some(vec![])
    }

    fn unfork(
        &self,
        _spec: &Run,
        _conv: &str,
        _before: &[String],
        _owned: &BTreeSet<String>,
    ) -> Result<(), String> {
        Ok(())
    }
}

/// Its record's assistant texts and tool calls, as counted for a transcript's check.
pub(super) fn counts(spec: &Run, resume: &str) -> Option<(u64, u64)> {
    let text = std::fs::read_to_string(transcript(spec, resume)).ok()?;
    let (mut texts, mut tools) = (0, 0);
    for v in text
        .lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
        .filter(|v| v["type"] == "assistant")
    {
        for b in v["message"]["content"].as_array().into_iter().flatten() {
            match s(b, &["type"]) {
                "text" => texts += 1,
                "tool_use" => tools += 1,
                _ => {}
            }
        }
    }
    Some((texts, tools))
}

/// Nothing changes in its record now: the next launch loads only up to the entry, as the SDK's
/// `resume_session_at` does, and a turn's new entries branch from there.
pub fn rewind(spec: &Run, resume: &str, cut: &Cut) -> Result<Rewound, Failed> {
    let Some(entry) = cut.kept.and_then(|k| k.end.as_deref()) else {
        return Ok(Rewound {
            fresh: true,
            ..Rewound::default()
        });
    };
    match std::fs::read_to_string(transcript(spec, resume)) {
        Ok(text) if text.contains(entry) => Ok(Rewound {
            pin: Some(entry.into()),
            ..Rewound::default()
        }),
        _ => Err(Failed::Refused(
            "Claude's record of this conversation no longer has that point.".into(),
        )),
    }
}
