//! The message writer [D1029]: commit messages and PR text, written by a session's
//! own agent on a new conversation of its own, through the adapter's own launch and parse [D43].
//! Each conversation it makes is recorded in the session's `writers` file before anything else
//! happens to it, and forgotten when the reply is in; one that couldn't be is forgotten again by
//! the session's delete, so nothing it leaves outlives the session [D35].

use crate::adapters::{Adapter, Event};
use crate::fold::Fold;
use crate::{Run, Spec};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

/// A write gives up after this; a test prompt sooner [D617].
pub const WRITE_SECS: u64 = 60;
/// How often a write under way looks whether it's told to stop.
const POLL: Duration = Duration::from_millis(250);
/// Words a failure says when the computer is offline: only then does a local model write [D1029].
const OFFLINE: [&str; 9] = [
    "offline",
    "network",
    "ENOTFOUND",
    "EAI_AGAIN",
    "getaddrinfo",
    "resolve host",
    "ECONNREFUSED",
    "ENETUNREACH",
    "Unable to connect",
];

/// Settings' Write with model; None until one is saved, the session's own agent writing meanwhile [D1224].
#[derive(Serialize, Deserialize)]
pub struct Choice {
    pub backend: String,
    pub model: String,
}

pub fn choice(data: &Path) -> std::io::Result<Option<Choice>> {
    let profile: Value = match fs::read(data.join("profile.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    parse_choice(profile["git_writer"].clone())
}

/// Shared validation for the CLI setter and the saved app setting.
pub fn parse_choice(value: Value) -> std::io::Result<Option<Choice>> {
    if value.is_null() {
        return Ok(None);
    }
    let choice: Choice = serde_json::from_value(value)?;
    if crate::adapters::get(&choice.backend).is_none() || choice.model.trim().is_empty() {
        return Err(std::io::Error::other(
            "The chosen message writer needs an available agent and a model.",
        ));
    }
    Ok(Some(choice))
}

/// Why the writer wrote nothing; `offline` when the failure reads as no network, `sign_in` when its
/// agent said it isn't signed in.
#[derive(Debug)]
pub struct Failure {
    pub offline: bool,
    pub sign_in: bool,
    pub why: String,
}

fn fail(why: impl Into<String>) -> Failure {
    let why = why.into();
    let offline = OFFLINE
        .iter()
        .any(|w| why.to_lowercase().contains(&w.to_lowercase()));
    Failure {
        offline,
        sign_in: false,
        why,
    }
}

/// One of Settings' values as saved (the CLI's `settings` owns the keys and defaults); None unset.
pub fn git_setting(key: &str) -> Option<String> {
    let saved = fs::read(crate::data_dir().join("settings.json")).unwrap_or_default();
    let saved: Value = serde_json::from_slice(&saved).unwrap_or_default();
    saved[key].as_str().map(String::from)
}

/// A Behavior switch: on unless turned off [D26].
pub fn switch(key: &str) -> bool {
    git_setting(key).as_deref() != Some("false")
}

/// Leave out AI co-author lines: on unless turned off. Off, a CLI's own lines are its defaults again.
pub fn omit_coauthors() -> bool {
    git_setting("omit_ai_coauthors").as_deref() != Some("false")
}

/// The standing text's sentence while co-author lines are left out (`standing/commits.txt` ends on it).
pub(crate) const NO_ATTRIBUTION: &str = " No trailers or attribution in commits or PRs.";
const CONVENTIONAL_COMMITS: &str = "Follow Conventional Commits 1.0.0: a subject `type(scope): description`, where type is one of feat, fix, docs, style, refactor, perf, test, build, ci, chore or revert, the scope is optional, and the description is imperative and lowercase with no period; a `!` after the type or scope and a `BREAKING CHANGE:` footer for a breaking change; then, only when the change needs it, a blank line and a short body.";
const CONVENTIONAL_PRS: &str = "Give the title the Conventional Commits form `type(scope): description` (feat, fix, docs, refactor, perf, test, build, ci, chore…), and the body a short summary of what changed and why, then how it was tested.";

/// How `what` ("commit" or "pr") is written by the user's style; None: like the repository, as
/// Custom with no instructions is.
fn rules(what: &str) -> Option<String> {
    match git_setting(&format!("{what}_style"))
        .unwrap_or_default()
        .as_str()
    {
        "conventional" if what == "commit" => Some(CONVENTIONAL_COMMITS.into()),
        "conventional" => Some(CONVENTIONAL_PRS.into()),
        "custom" => {
            let text = git_setting(&format!("{what}_instructions")).unwrap_or_default();
            let text = text.trim();
            (!text.is_empty()).then(|| format!("Follow the user's instructions:\n{text}"))
        }
        _ => None,
    }
}

/// How a commit message is written, while the user's style says.
pub fn commit_rules() -> Option<String> {
    rules("commit")
}

/// How a pull request's title and description are written, while the user's style says.
pub fn pr_rules() -> Option<String> {
    rules("pr")
}

/// The commit style every agent is given: `commits` (`standing/commits.txt`) as it is, unless
/// Settings › Git changes it; the user's styles win over the repository's.
pub fn style(commits: &str) -> String {
    let commits = commits.trim();
    let way = commits.strip_suffix(NO_ATTRIBUTION).unwrap_or(commits);
    let no = if omit_coauthors() { NO_ATTRIBUTION } else { "" };
    let mut text = match commit_rules() {
        None => format!("{way}{no}"),
        Some(r) => format!(
            "Commit messages (the user's setting, over the repo's): {r}\n{}",
            no.trim()
        ),
    };
    if let Some(r) = pr_rules() {
        text = format!(
            "{}\nPull request titles and descriptions (the user's setting): {r}",
            text.trim_end()
        );
    }
    text.trim_end().to_string()
}

/// Writer text without co-author trailers that name an agent (people's stay) or generated-with
/// lines [D16]. An agent is named by its adapter's name or label, so none is listed here.
pub fn without_attribution(message: &str) -> String {
    // The test agent's word ("fake") would catch people's names.
    let agents: Vec<String> = (crate::adapters::all().iter())
        .filter(|a| a.name() != "fake")
        .flat_map(|a| [a.name().to_lowercase(), a.label().to_lowercase()])
        .collect();
    message
        .lines()
        .filter(|line| {
            let line = line
                .trim()
                .trim_start_matches(['🤖', '*', '_', '[', '>', '-', ' ', '\t'])
                .to_ascii_lowercase();
            let ai = agents.iter().any(|a| line.contains(a.as_str()));
            !(line.starts_with("co-authored-by:") && ai) && !line.starts_with("generated with ")
        })
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

fn clean(reply: &str) -> String {
    let lines: Vec<&str> = (reply.trim().lines())
        .filter(|line| !line.trim_start().starts_with("```"))
        .collect();
    let text = (lines.join("\n").trim())
        .trim_matches(|c| c == '"' || c == '`')
        .trim()
        .to_string();
    match omit_coauthors() {
        true => without_attribution(&text),
        false => text,
    }
}

/// The writer's own folder in the session's: its runs use it as theirs, so an adapter reading a
/// run's folder (its log, its own records) finds only the writer's conversations, never the
/// session's, and removes nothing of the session's [D35].
pub fn home(session: &Path) -> PathBuf {
    session.join("writer")
}

/// The lock a writer run holds shared and a delete takes whole.
pub fn writing(session: &Path) -> std::io::Result<fs::File> {
    OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(session.join("writer.lock"))
}

/// Creation takes the session fence briefly; background writing never blocks turn starts.
pub fn hold(session: &Path) -> std::io::Result<fs::File> {
    let _creating = crate::worktrees::lock(session)?;
    // An archived Local checkout can still supply its account for an independent project writer.
    if !session.join("session.json").is_file()
        || crate::session::lifecycle(session).1["op"].is_string()
    {
        return Err(std::io::Error::other(
            "This session is no longer available.",
        ));
    }
    let active = writing(session)?;
    active.lock_shared()?;
    fs::create_dir_all(home(session))?;
    Ok(active)
}

fn records(dir: &Path) -> PathBuf {
    dir.join("writers")
}

/// One line in the session's `writers` file, on disk before the run goes on.
fn note(dir: &Path, line: &Value) -> Result<(), String> {
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(records(dir))
        .map_err(|e| e.to_string())?;
    file.write_all(format!("{line}\n").as_bytes())
        .and_then(|_| file.sync_data())
        .map_err(|e| e.to_string())
}

/// Removes one writer conversation: the adapter's own forget, then every path it named [D35].
pub fn remove(a: &dyn Adapter, run: &Run, id: &str, named: &[String]) -> Result<(), String> {
    crate::check_id(id).map_err(|_| format!("unusual conversation id {id:?}, nothing removed"))?;
    a.forget(run, id)?;
    let paths = (a.external(run, id).into_iter()).chain(named.iter().map(PathBuf::from));
    for path in paths {
        let gone = match path.is_dir() {
            true => crate::os::remove_tree(&path),
            false => fs::remove_file(&path),
        };
        match gone {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Err(format!("{}: {e}", path.display()));
            }
            _ => {}
        }
    }
    note(&run.dir, &json!({"id": id, "gone": true}))
}

/// `write_until`, with nothing to stop it early.
pub fn write(
    a: &dyn Adapter,
    run: &Run,
    account: &str,
    prompt: &str,
    active: &fs::File,
    secs: u64,
) -> Result<String, Failure> {
    write_until(a, run, account, prompt, active, secs, &|| false)
}

/// One reply from `a` on a new conversation of `run` (its model, effort and account already the
/// writer's), as a clean message. `account`: the account id the run is on, "" for the computer's own.
/// Its agent is gone, with all it started, when this returns: after `secs`, or once `stop` says so.
pub fn write_until(
    a: &dyn Adapter,
    run: &Run,
    account: &str,
    prompt: &str,
    _active: &fs::File,
    secs: u64,
    stop: &dyn Fn() -> bool,
) -> Result<String, Failure> {
    // A linked profile that's gone is refused here too, so the CLI never makes an empty home.
    crate::account::require_available(run).map_err(fail)?;
    let own = crate::spec::Apart::new(run).map_err(|e| fail(e.to_string()))?;
    let launch = a.launch(&own.run, None, Some(prompt));
    let (exe, args) = launch
        .argv
        .split_first()
        .ok_or_else(|| fail("no command"))?;
    let mut command = Command::new(exe);
    command
        .args(args)
        .env_clear()
        .envs(launch.env)
        .current_dir(&run.cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let deadline = Instant::now() + Duration::from_secs(secs);
    let mut child = brigadier_frames::spawn::grouped(&mut command)
        .map(brigadier_frames::spawn::Tree)
        .map_err(|e| fail(format!("{} didn't start: {e}", a.label())))?;
    // Fed apart: one that never reads would hold the write past any deadline. Its stdin stays open
    // till `fed` goes, as a helper leaves once it closes.
    let (stdin, input) = (child.0.stdin.take(), launch.input);
    let (fed, over) = mpsc::channel::<()>();
    thread::spawn(move || {
        if let (Some(mut pipe), Some(input)) = (stdin.as_ref(), input) {
            let _ = pipe.write_all(input.as_bytes());
        }
        let _ = over.recv();
    });
    let (tx, rx) = mpsc::channel::<Option<String>>();
    type Pipe = Option<Box<dyn std::io::Read + Send>>;
    let out: Pipe = child.0.stdout.take().map(|p| Box::new(p) as _);
    let err: Pipe = child.0.stderr.take().map(|p| Box::new(p) as _);
    for pipe in [out, err].into_iter().flatten() {
        let tx = tx.clone();
        thread::spawn(move || {
            for line in BufReader::new(pipe).lines().map_while(Result::ok) {
                if tx.send(Some(line)).is_err() {
                    return;
                }
            }
            let _ = tx.send(None);
        });
    }
    drop(tx);
    let (mut id, mut named, mut said, mut text) = (None::<String>, vec![], vec![], String::new());
    let (mut ended, mut sign_in) = (0, false);
    let outcome: Result<(), String> = loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if stop() {
            break Err("stopped".into());
        }
        // Looked at before each line: output that never pauses would outlast the clock.
        let next = match left.is_zero() {
            true => Err(mpsc::RecvTimeoutError::Timeout),
            false => rx.recv_timeout(left.min(POLL)),
        };
        let line = match next {
            Ok(Some(line)) => line,
            Err(mpsc::RecvTimeoutError::Timeout) if !left.is_zero() => continue,
            Ok(None) if ended == 0 => {
                ended += 1;
                continue;
            }
            // What it said goes with it, so an offline failure still reads as one.
            Ok(None) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                break Err(format!(
                    "{} stopped before it answered\n{}",
                    a.label(),
                    said.join("\n")
                ));
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let late = format!("{} didn't answer in {secs} s", a.label());
                break Err(format!("{late}\n{}", said.join("\n")));
            }
        };
        let events = a.parse(&line);
        // A line it parses to nothing (an event it has no use for) is no words of its own.
        let unknown = events.iter().all(|e| matches!(e, Event::Unknown(_)));
        if !events.is_empty() && unknown && said.len() < 20 {
            said.push(line);
        }
        let tp = run.opts.contains_key("test_prompt");
        let mut done = None;
        let record_err = |said: &mut Vec<String>, done: &mut Option<Result<(), String>>, why| {
            said.push(why);
            if tp {
                *done = Some(Err(said.join("\n")));
            }
        };
        for event in events {
            match event {
                Event::Resume(conv) if id.as_deref() != Some(&conv) => {
                    let line = json!({"backend": a.name(), "account": account, "id": conv});
                    if let Err(e) = note(&run.dir, &line) {
                        done = Some(Err(e));
                    }
                    id = Some(conv);
                }
                Event::External(path) => {
                    let _ = note(&run.dir, &json!({"id": id, "external": path}));
                    named.push(path);
                }
                // A test prompt passes at its first words, thought or step [D70].
                Event::TextDelta(_)
                | Event::Text(_)
                | Event::Commentary(_)
                | Event::Reasoning(_)
                | Event::ReasoningDelta(_)
                | Event::ToolStart(_)
                    if tp =>
                {
                    done = Some(Ok(()))
                }
                Event::Text(t) if !t.trim().is_empty() => text = t,
                Event::TurnEnd(true) => done = Some(Ok(())),
                Event::TurnEnd(false) => done = Some(Err(said.join("\n"))),
                Event::Approval(_) | Event::Question(_) => {
                    done = Some(Err("it asked to use a tool".into()))
                }
                Event::ToolStart(_) if run.opts.contains_key("no_tools") => {
                    done = Some(Err("it used a tool".into()))
                }
                Event::SignIn(why) => {
                    sign_in = true;
                    record_err(&mut said, &mut done, why);
                }
                Event::Limited(why, _) | Event::Unresumable(why) | Event::Failed(_, why) => {
                    record_err(&mut said, &mut done, why);
                }
                Event::OutOfCredits => record_err(&mut said, &mut done, "no credits left".into()),
                Event::Reply {
                    error: Some(why), ..
                } => done = Some(Err(why)),
                _ => {}
            }
        }
        if let Some(done) = done {
            break done;
        }
    };
    drop((fed, child));
    // Test prompts clean up in `test_prompt.rs`; normal writers remove now.
    if let Some(id) = id.filter(|_| !run.opts.contains_key("test_prompt")) {
        let _ = remove(a, run, &id, &named);
    }
    outcome.map_err(|why| Failure {
        sign_in,
        ..fail(why)
    })?;
    let message = clean(&text);
    if message.is_empty() && !run.opts.contains_key("test_prompt") {
        return Err(fail(format!("{} replied nothing", a.label())));
    }
    Ok(message)
}

/// The writer conversations of the session at `dir` not yet removed: (backend, account, id, paths).
pub fn left(dir: &Path) -> Vec<(String, String, String, Vec<String>)> {
    let Ok(text) = fs::read_to_string(records(dir)) else {
        return vec![];
    };
    let lines: Vec<Value> = (text.lines())
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect();
    let s = |v: &Value, k: &str| v[k].as_str().unwrap_or("").to_string();
    (lines.iter())
        .filter(|v| v["backend"].is_string())
        .filter(|v| {
            !lines
                .iter()
                .any(|g| g["gone"] == true && g["id"] == v["id"])
        })
        .map(|v| {
            let paths = (lines.iter())
                .filter(|e| e["id"] == v["id"] && e["external"].is_string())
                .map(|e| s(e, "external"))
                .collect();
            (s(v, "backend"), s(v, "account"), s(v, "id"), paths)
        })
        .collect()
}

/// For delete: removes every writer conversation still recorded; what couldn't go, said, which
/// keeps the session to try again [D35].
pub fn forget(spec: &Spec, f: &Fold) -> Vec<String> {
    let mut stayed = vec![];
    // Runs under way finish first, so each is recorded and found here; none starts after.
    let _held = match writing(&spec.dir).and_then(|file| file.lock().map(|()| file)) {
        Ok(file) => file,
        Err(e) => return vec![format!("writer: {e}")],
    };
    for (backend, account, id, paths) in left(&home(&spec.dir)) {
        let Some(a) = crate::adapters::get(&backend) else {
            continue;
        };
        let mut run = crate::account::as_run(spec, f, &backend, Some(&account));
        run.dir = home(&spec.dir);
        if let Err(e) = remove(a, &run, &id, &paths) {
            stayed.push(format!("{backend} writer: {e}"));
        }
    }
    stayed
}
