//! The PR tabs' pictures of people [D614, D615]: each one the host's read names, fetched in the
//! background on a bounded pool and kept as `<data>/avatars/<login>.png`, so API reads never wait
//! on PNG downloads.

use super::find_cli;
use brigadier_frames::system;
use serde_json::Value;
use std::collections::{BTreeMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, LazyLock, Mutex, Once};
use std::thread;

const WORKERS: usize = 4;
const MAX_QUEUE: usize = 512;

struct Job {
    dir: PathBuf,
    login: String,
    url: String,
    key: String,
}

static QUEUE: LazyLock<(Mutex<VecDeque<Job>>, Condvar)> =
    LazyLock::new(|| (Mutex::new(VecDeque::new()), Condvar::new()));
static IN_FLIGHT: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);
static STARTED: Once = Once::new();
static SEQ: AtomicU64 = AtomicU64::new(0);

fn start_workers() {
    STARTED.call_once(|| {
        for _ in 0..WORKERS {
            let _ = thread::Builder::new()
                .name("avatar-dl".into())
                .spawn(worker);
        }
    });
}

fn worker() {
    let (lock, cv) = &*QUEUE;
    loop {
        let job = {
            let mut q = lock.lock().unwrap_or_else(|e| e.into_inner());
            loop {
                if let Some(job) = q.pop_front() {
                    break job;
                }
                q = cv.wait(q).unwrap_or_else(|e| e.into_inner());
            }
        };
        download(&job);
        IN_FLIGHT
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&job.key);
    }
}

fn download(job: &Job) {
    let target = job.dir.join(format!("{}.png", job.login));
    if target.exists() {
        return;
    }
    let Some(curl) = find_cli("curl") else {
        return;
    };
    if std::fs::create_dir_all(&job.dir).is_err() {
        return;
    }
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let part = job
        .dir
        .join(format!(".{}.{}.{seq}.part", job.login, std::process::id()));
    let mut command = Command::new(&curl);
    command
        .args(["-sSfL", "--max-time", "5", &job.url, "-o"])
        .arg(&part);
    let got = system::run(&mut command, 8).is_ok_and(|o| o.status.success());
    if !got || std::fs::rename(&part, &target).is_err() {
        let _ = std::fs::remove_file(&part);
    }
}

/// Enqueues every login in a GraphQL read whose picture isn't kept yet and returns immediately.
pub(super) fn keep(dir: &Path, data: &Value) {
    let mut found = BTreeMap::new();
    walk(data, &mut found);
    for url in found.values_mut() {
        url.push_str(if url.contains('?') { "&s=64" } else { "?s=64" });
    }
    enqueue(dir, found);
}

/// Enqueues GitHub logins signed in here (gh's accounts) without blocking the caller.
pub fn keep_github_logins(dir: &Path, logins: &[String]) {
    let found = (logins.iter().filter(|login| plain(login)))
        .map(|login| {
            (
                login.clone(),
                format!("https://github.com/{login}.png?size=64"),
            )
        })
        .collect();
    enqueue(dir, found);
}

/// Enqueues missing, non-in-flight avatars onto the bounded background worker pool.
fn enqueue(dir: &Path, mut found: BTreeMap<String, String>) {
    found.retain(|login, _| !dir.join(format!("{login}.png")).exists());
    if found.is_empty() {
        return;
    }
    start_workers();
    let (lock, cv) = &*QUEUE;
    let mut in_flight = IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner());
    let mut q = lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut added = false;
    for (login, url) in found {
        if q.len() >= MAX_QUEUE {
            break;
        }
        let key = dir
            .join(format!("{login}.png"))
            .to_string_lossy()
            .into_owned();
        if !in_flight.insert(key.clone()) {
            continue;
        }
        q.push_back(Job {
            dir: dir.to_path_buf(),
            login,
            url,
            key,
        });
        added = true;
    }
    drop(q);
    drop(in_flight);
    if added {
        cv.notify_all();
    }
}

/// Each `{login, avatarUrl}` in `v`, a login only a plain name so its file stays in the folder.
fn walk(v: &Value, found: &mut BTreeMap<String, String>) {
    match v {
        Value::Object(map) => {
            if let (Some(login), Some(url)) = (
                map.get("login").and_then(Value::as_str),
                map.get("avatarUrl").and_then(Value::as_str),
            ) && plain(login)
                && url.starts_with("https://")
            {
                found.insert(login.to_string(), url.to_string());
            }
            map.values().for_each(|v| walk(v, found));
        }
        Value::Array(list) => list.iter().for_each(|v| walk(v, found)),
        _ => {}
    }
}

/// The app's `/avatar/` name check (main.ts's PLAIN).
fn plain(login: &str) -> bool {
    let mut chars = login.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
        && login.len() <= 128
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}
