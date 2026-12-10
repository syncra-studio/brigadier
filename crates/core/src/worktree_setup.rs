//! A worktree session's setup script [D202]: run once before the first launch, in a trusted
//! project only, and its state for the thread.

use crate::{Spec, projects, write_atomic};

#[path = "worktree_steps.rs"]
mod steps;
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;
pub use steps::{Startup, begin, begin_build, cut_build, finish, finish_build};

/// In a session's folder: held while its build output copies in beside its agent [D56].
pub const COPY_LOCK: &str = "copy.lock";
/// In a session's folder: where each build folder is cloned before it moves into place whole.
/// Uses `.noindex` on macOS so Spotlight never indexes build artifacts during staging.
pub const COPY_STAGE: &str = if cfg!(target_os = "macos") {
    "copying.noindex"
} else {
    "copying"
};
/// What a build that waits for the copy says.
pub const COPYING: &str =
    "Brigadier: this worktree's build output is still copying in; this waits for it to finish.";

/// Whether session `dir`'s build output is still copying in.
pub fn copying(dir: &Path) -> bool {
    let lock = dir.join(COPY_LOCK);
    lock.exists() && matches!(brigadier_frames::take_lock(&lock), Ok(None))
}

/// Waits while the build output of the session whose folder or worktree holds `at` copies in, up
/// to `most`, saying so once on stderr: another session working in that worktree waits too.
/// Whether it waited.
pub fn copied(at: &Path, most: std::time::Duration) -> bool {
    let Some(dir) = at.ancestors().find(|d| copying(d)) else {
        return false;
    };
    let at = std::time::Instant::now();
    eprintln!("{COPYING}");
    while copying(dir) && at.elapsed() < most {
        std::thread::sleep(std::time::Duration::from_millis(500));
    }
    true
}

/// Each script's record in its holder's folder: handed over with the worktree, cleared to run again.
pub const SCRIPT_FILES: [&str; 6] = [
    "setup.started",
    "setup.exit",
    "setup.log",
    "background.started",
    "background.exit",
    "background.log",
];

/// POSIX shell used by `wrap`: `/bin/sh` on Unix; Git for Windows' `sh.exe` on Windows.
fn sh_bin() -> Option<String> {
    #[cfg(unix)]
    {
        Some("/bin/sh".into())
    }
    #[cfg(windows)]
    {
        // Git for Windows ships sh.exe beside git.exe (usually `Git\bin\sh.exe` or `Git\usr\bin\sh.exe`).
        let candidates = [
            r"C:\Program Files\Git\bin\sh.exe",
            r"C:\Program Files\Git\usr\bin\sh.exe",
            r"C:\Program Files (x86)\Git\bin\sh.exe",
        ];
        if let Some(found) = candidates.iter().find(|p| Path::new(p).is_file()) {
            return Some((*found).into());
        }
        crate::adapters::setup::find("sh", &[]).map(|p| p.display().to_string())
    }
}

/// The recorded wrapper launch anchors setup to its input, including after restore [D290].
pub fn setup_launch(item: &serde_json::Value) -> bool {
    let is_sh = item["argv"][0]
        .as_str()
        .is_some_and(|p| p == "/bin/sh" || p.ends_with("\\sh.exe") || p.ends_with("/sh.exe"));
    let ends_marker = |v: &serde_json::Value, name: &str| {
        v.as_str()
            .is_some_and(|p| p.ends_with(&format!("/{name}")) || p.ends_with(&format!("\\{name}")))
    };
    item["kind"] == "spawned"
        && is_sh
        && item["argv"][1] == "-c"
        && (ends_marker(&item["argv"][5], "setup.started")
            || ends_marker(&item["argv"][10], "background.started"))
}

/// The first launch of a worktree session in a trusted project with a setup script runs the
/// script first, in the worktree, once: its stdin is empty so it can't take the message meant for
/// the agent, its output goes to `setup.log`, and how it ended to `setup.exit`. A failure doesn't
/// stop the agent (proposed). A script started before and never ended was interrupted: it's
/// recorded so and not run again. Past the project's time limit its process group is ended and it
/// timed out. Then its background script starts, the same way once but with no limit, in a group
/// of its own beside the agent, which never waits for it (`background.*`); archive and delete end it.
pub fn wrap(data: &Path, spec: &Spec, argv: Vec<String>) -> Vec<String> {
    // Once per worktree, recorded with whoever holds it: an "Existing worktree" session's runs
    // its holder's, in the worktree that record names [D263, D1080].
    // shortcut: two sharers' first launches at once after a restore may mark the other's run
    // interrupted; give setup its own lock if that shows up.
    let Some(holder) = crate::share::holder(data, spec) else {
        return argv;
    };
    let dir = &holder.dir;
    let worktree =
        crate::worktrees::folder(dir).unwrap_or_else(|| crate::worktrees::default_in(dir));
    let started = dir.join("setup.started");
    if started.exists() && !dir.join("setup.exit").exists() {
        let _ = write_atomic(&dir.join("setup.exit"), b"interrupted");
    }
    if started.exists() || dir.join("background.started").exists() {
        return argv;
    }
    let Some(project) = projects::list(data)
        .unwrap_or_default()
        .into_iter()
        .find(|p| Some(&p.id) == spec.project.as_ref())
        .filter(|p| p.trusted == Some(true))
    else {
        return argv;
    };
    let (setup, background) = (project.setup.trim(), project.background.trim());
    if setup.is_empty() && background.is_empty() {
        return argv;
    }
    let path = |name: &str| dir.join(name).display().to_string();
    // An empty marker skips its script; `setup_launch` knows the wrapper by either.
    let marker = |script: &str, name: &str| {
        if script.is_empty() {
            String::new()
        } else {
            path(name)
        }
    };
    // One script, given as an argument: its own process group (setsid, else bash's job control),
    // each tail update replacing its capped log atomically, and at the limit, if given, the group ended.
    // shortcut: the raw log grows for as long as the script runs; rotate it if a long-lived one fills a disk.
    // Stopped itself, it ends the group within the host's 2 s before its KILL (runner/stop.rs),
    // so the group never outlives it; its waits are `wait`s, which a signal cuts short.
    let Some(sh) = sh_bin() else {
        return argv;
    };
    let run = r#"s=$(command -v setsid) || set -m
(cd "$4" && exec ${s:+"$s"} "$0" -c "$1") </dev/null >"$2.raw" 2>&1 &
pid=$!
set +m
end() {
    kill -TERM -"$pid" 2>/dev/null
    n=$1
    while [ "$n" -gt 0 ] && kill -0 -"$pid" 2>/dev/null; do sleep 1; n=$((n - 1)); done
    kill -KILL -"$pid" 2>/dev/null
}
log=$2
tidy() {
    tail -c 8192 "$log.raw" >"$log.tmp" && mv -f "$log.tmp" "$log"
    rm -f "$log.raw"
}
trap 'end 1; tidy; exit 143' TERM INT HUP
left=${5:-1}
while kill -0 "$pid" 2>/dev/null && [ "$left" -gt 0 ]; do
    tail -c 8192 "$2.raw" >"$2.tmp" && mv -f "$2.tmp" "$2"
    sleep 1 &
    wait "$!"
    [ -z "$5" ] || left=$((left - 1))
done
if kill -0 "$pid" 2>/dev/null; then
    end 5
    { wait "$pid"; } 2>/dev/null
    code="timed out"
else
    { wait "$pid"; } 2>/dev/null
    code=$?
fi
tidy
printf '%s\n' "$code" >"$3.tmp" && mv -f "$3.tmp" "$3""#;
    let line = r#"if [ -n "$2" ] && (set -C; : >"$2") 2>/dev/null; then
    "$0" -c "${11}" "$0" "$1" "$3" "$4" "$5" "${10}"
fi
if [ -n "$7" ] && (set -C; : >"$7") 2>/dev/null; then
    s=$(command -v setsid) || set -m
    ${s:+"$s"} "$0" -c "${11}" "$0" "$6" "$8" "$9" "$5" "" </dev/null >/dev/null 2>&1 &
    set +m
    printf '%s\n' "$!" >"$7"
fi
shift 11; exec "$@""#;
    let head = [sh.clone(), "-c".into(), line.into(), sh];
    let files = [
        setup.to_string(),
        marker(setup, "setup.started"),
        path("setup.log"),
        path("setup.exit"),
        worktree.display().to_string(),
        background.to_string(),
        marker(background, "background.started"),
        path("background.log"),
        path("background.exit"),
        (project.setup_minutes() * 60).to_string(),
        run.to_string(),
    ];
    head.into_iter().chain(files).chain(argv).collect()
}

/// How one of the session's scripts went (`setup` or `background`), for its thread: null when none
/// ran; else running, done, failed (with its code), timed out (after how many minutes) or
/// interrupted. `alive` says whether what waits on it still runs.
fn script_state(dir: &Path, name: &str, alive: impl Fn() -> bool) -> serde_json::Value {
    let started = dir.join(format!("{name}.started"));
    if !started.exists() {
        return serde_json::Value::Null;
    }
    let exit_path = dir.join(format!("{name}.exit"));
    let exit = fs::read_to_string(&exit_path).ok();
    let (state, code) = match exit.as_deref().map(str::trim) {
        None if alive() => ("running", None),
        None | Some("interrupted") => ("interrupted", None),
        Some("timed out") => ("timedOut", None),
        Some("0") => ("done", Some(0)),
        Some(code) => ("failed", code.parse::<i64>().ok()),
    };
    // Measured, so a limit changed since never misstates how long it ran.
    let minutes = (state == "timedOut")
        .then(|| {
            let at = |p: &Path| fs::metadata(p).and_then(|m| m.modified()).ok();
            at(&exit_path)?.duration_since(at(&started)?).ok()
        })
        .flatten()
        .map(|d| (d.as_secs() / 60).max(1));
    let tail = (|| -> io::Result<String> {
        let mut log = File::open(dir.join(format!("{name}.log")))?;
        let start = log.metadata()?.len().saturating_sub(8192);
        log.seek(SeekFrom::Start(start))?;
        let mut bytes = vec![];
        log.take(8192).read_to_end(&mut bytes)?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    })()
    .unwrap_or_default();
    serde_json::json!({"state": state, "code": code, "tail": tail, "minutes": minutes})
}

/// The ordered worktree steps reached so far; Local checkout sessions have no record.
pub fn setup_state(dir: &Path, alive: bool) -> serde_json::Value {
    let Some(mut setup) = steps::read(dir) else {
        return serde_json::Value::Null;
    };
    // The background script's monitor writes its pid into its marker once started.
    // shortcut: a reused pid reads as still running; record its start time if that shows up.
    let monitor = || {
        let started = dir.join("background.started");
        let pid = fs::read_to_string(&started).unwrap_or_default();
        match pid.trim().parse() {
            Ok(pid) => brigadier_frames::procs::alive(pid),
            // Empty only during the brief launch window before `printf "$!"`; once the host isn't
            // alive or the empty marker is stale, report interrupted rather than stuck running.
            Err(_) => {
                alive
                    && fs::metadata(&started)
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|m| std::time::SystemTime::now().duration_since(m).ok())
                        .is_some_and(|age| age < std::time::Duration::from_secs(10))
            }
        }
    };
    let scripts = [
        ("setupScript", script_state(dir, "setup", || alive)),
        ("background", script_state(dir, "background", monitor)),
    ];
    for (kind, script) in scripts.into_iter().filter(|(_, s)| s.is_object()) {
        let state = script["state"].as_str().unwrap();
        let failed = !matches!(state, "running" | "done");
        setup["steps"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({
                "kind": kind, "state": if failed { "failed" } else { state },
                "error": if failed { script["tail"].clone() } else { serde_json::Value::Null },
                "code": script["code"], "interrupted": state == "interrupted",
                "timedOut": state == "timedOut", "minutes": script["minutes"]
            }));
    }
    setup
}
