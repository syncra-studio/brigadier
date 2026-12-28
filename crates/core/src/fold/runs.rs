//! The session's last test or build run, for Review's brief [D1188, D1192]: each finished `run`
//! step whose command line reads as a test or build, with the exit code its CLI reported (none is
//! kept as none, never 0) and its end time; and the files edit steps changed that began after it.

use super::Fold;
use super::turns::paths_of;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::hash::{DefaultHasher, Hash, Hasher};

#[derive(Default, Serialize, Deserialize, Clone)]
pub struct Run {
    pub command: String,
    pub exit: Option<i64>,
    /// When it began (ms): 0 in a fold kept before this was.
    #[serde(default)]
    pub began: u64,
    /// When it ended (ms).
    pub at: u64,
    /// Paths edit steps changed that began after it ended, as the steps named them.
    pub after: BTreeSet<String>,
}

impl Run {
    /// What it ran, how it exited, how long before `end` (ms) and what was edited after it.
    pub fn said(&self, end: u64) -> String {
        self.said_with(end, None, None)
    }

    /// Whether every test or build it runs is a `brigadier check`, whose own exit Brigadier keeps
    /// whatever pipe or step follows it: `brigadier check t 2>&1 | tail -4`.
    pub fn only_checks(&self) -> bool {
        let check = |p: &str| brigadier_frames::commands::runs_check(p);
        check(&self.command)
            && (split(&self.command).iter())
                .filter(|p| tests_or_builds(p))
                .all(|p| check(p))
    }

    /// Same as `said`, plus an optional count of files modified on disk in the git worktree after
    /// the check ended (catching shell/formatter edits not emitted as structured edit steps), and
    /// `kept`: the exit its `brigadier check` runs kept for HEAD, where the line's own isn't theirs.
    pub fn said_with(&self, end: u64, disk_after: Option<usize>, kept: Option<i64>) -> String {
        // The part it was taken for (a script's body may hold it); the exit is the whole command's.
        let whole = self.command.trim();
        let parts = brigadier_frames::commands::programs(whole);
        // A check's own command may read as none (`brigadier check scripts/limits`): its part then,
        // never a log's `tail` before it.
        let checked = split(whole)
            .into_iter()
            .find(|p| brigadier_frames::commands::runs_check(p));
        let part = (parts.iter().map(String::as_str))
            .find(|p| tests_or_builds(p))
            .or(checked.as_deref())
            .unwrap_or(whole);
        let cut = |c: &str| c.chars().take(200).collect::<String>();
        // Its exit is the whole command's: `cargo test || true` exits 0 on a failing test. A
        // `brigadier check` alone, past a leading `cd … &&`, exits as its test did.
        let alone = brigadier_frames::commands::unwrap_shell(whole);
        // The programs it ran, scripts of `sh -c` and `brigadier check` opened, so
        // `brigadier check "cargo test || true"` counts as longer.
        let ran = parts.iter().skip_while(|p| p.starts_with("cd ")).count();
        // Brigadier's own record of its checks: their exit, whatever else the line ran.
        let kept = kept.filter(|_| self.exit.is_none());
        // A pure `&&` chain of tests and builds that exited 0 passed every one of them.
        let chained = self.exit == Some(0) && only_tests(whole);
        let longer = kept.is_none() && !chained && (commands(whole) > 1 || ran > 1);
        // A longer command is shown whole, so whose exit it is shows: `brigadier check t; git status`
        // exits as git status did (O11); one too long to show whole keeps its test in view.
        let what = if longer && whole.chars().count() > 200 {
            format!("`{}`, in a longer command that", cut(part))
        } else if longer {
            format!("in the longer command `{whole}`, which as a whole")
        } else if brigadier_frames::commands::runs_check(&alone)
            && !brigadier_frames::commands::runs_check(part)
        {
            format!("`{}` through `brigadier check`, which", cut(part))
        } else {
            format!("`{}`", cut(part))
        };
        let exit = match (self.exit, kept) {
            (Some(n), _) => format!(" exited {n}"),
            (None, Some(n)) => format!(" exited {n}, as `brigadier check` kept it for this HEAD"),
            // The fold keeps no exit when a step comes after the test: that exit may not be the test's.
            (None, None)
                if !brigadier_frames::commands::last_part(whole)
                    .is_some_and(|p| tests_or_builds(&p)) =>
            {
                " has a step after its test, so its exit isn't counted as the test's".into()
            }
            (None, None) => " reported no exit code".into(),
        };
        let ago = match end.saturating_sub(self.at) / 60_000 {
            0 => "under a minute".into(),
            m => format!("{m} min"),
        };
        let disk = disk_after.unwrap_or(0);
        let clean = self.after.is_empty() && disk == 0;
        let after = match (self.after.len(), disk_after) {
            (0, Some(0)) => "no file edits recorded or detected on disk after it".into(),
            (0, Some(1)) => "1 file modified on disk after it".into(),
            (0, Some(n)) => format!("{n} files modified on disk after it"),
            (0, None) => "no edit recorded after it".into(),
            (1, _) => "1 file edited after it".into(),
            (n, _) => format!("{n} files edited after it"),
        };
        let status = match (self.exit.or(kept), clean, longer) {
            (Some(0), true, false) => "PASSED",
            (Some(0), true, true) => "NOT VERIFIED SEPARATELY",
            (Some(0), false, _) => "STALE (invalidated by later edits)",
            (Some(_), _, _) => "FAILED",
            (None, _, _) => "UNVERIFIED",
        };
        let suffix = match (self.exit.or(kept), clean, longer) {
            (Some(0), false, _) => "; no check covers the final code",
            (Some(0), true, true) => " (exit is the whole command's)",
            _ => "",
        };
        format!("Checks: {status} — {what}{exit}, {ago} before its end; {after}{suffix}")
    }
}

/// How many commands `line` joins, a leading `cd …` left out.
fn commands(line: &str) -> usize {
    split(line)
        .iter()
        .skip_while(|p| p.starts_with("cd "))
        .count()
}

/// Whether `line`, a shell's `-c` script and a leading `cd …` opened, joins its commands with `&&`
/// alone, none of them a script of its own: exit 0 then means every one of them passed.
fn and_chain(line: &str) -> bool {
    let inner = brigadier_frames::commands::unwrap_shell(line);
    if inner != line.trim() {
        return and_chain(&inner);
    }
    let (mut quote, mut chars) = (None, line.chars().peekable());
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some('\''), '\'') => quote = None,
            (Some('"'), '"') => quote = None,
            (q, '\\') if q != Some('\'') => drop(chars.next()),
            (Some(_), _) => {}
            (None, '\'' | '"') => quote = Some(c),
            (None, '&') if chars.next_if_eq(&'&').is_some() => {}
            (None, '&') if chars.peek() == Some(&'>') => {}
            (None, '>') => drop(chars.next_if_eq(&'&')),
            (None, ';' | '|' | '&' | '\n') => return false,
            _ => {}
        }
    }
    split(line)
        .iter()
        .all(|p| brigadier_frames::commands::programs(p).len() == 1)
}

/// Whether `line` is a pure `&&` chain of tests and builds, a leading `cd …` left out.
fn only_tests(line: &str) -> bool {
    let inner = brigadier_frames::commands::unwrap_shell(line);
    and_chain(line) && split(&inner).iter().all(|p| tests_or_builds(p))
}

/// The commands `line` joins with `;`, `&&`, `||`, pipes, `&` or new lines outside quotes; `2>&1`
/// joins none, nor an escaped one (`\;`, a line continued).
fn split(line: &str) -> Vec<String> {
    let (mut parts, mut part, mut quote, mut prev) = (vec![], String::new(), None, ' ');
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (q, '\\') if q != Some('\'') => {
                part.push(c);
                part.extend(chars.next().filter(|&n| n != '\n'));
                continue;
            }
            (Some(_), _) => {}
            (None, '\'' | '"') => quote = Some(c),
            (None, '&') if matches!(prev, '>' | '<') || chars.peek() == Some(&'>') => {}
            (None, ';' | '|' | '&' | '\n') => parts.push(std::mem::take(&mut part)),
            _ => {}
        }
        part.push(c);
        prev = c;
    }
    parts.push(part);
    (parts.iter())
        .map(|p| p.trim_matches(|c: char| c.is_whitespace() || "&|;".contains(c)))
        .filter(|p| !p.is_empty())
        .map(String::from)
        .collect()
}

/// Commands that test or build, matched at the start of a command in the line [D1188] (proposed).
const COMMANDS: &[&str] = &[
    "cargo test",
    "cargo build",
    "cargo check",
    "cargo clippy",
    "cargo nextest",
    "npm test",
    "npm run test",
    "npm run build",
    "npm run check",
    "npm run typecheck",
    "pnpm test",
    "pnpm run test",
    "pnpm build",
    "pnpm run build",
    "pnpm typecheck",
    "pnpm run typecheck",
    "yarn test",
    "yarn build",
    "bun test",
    "bun run test",
    "bun run build",
    "go test",
    "go build",
    "go vet",
    "pytest",
    "python -m pytest",
    "python3 -m pytest",
    "tox",
    "make",
    "tsc",
    "npx tsc",
    "vitest",
    "npx vitest",
    "jest",
    "npx jest",
    "mvn",
    "gradle",
    "./gradlew",
    "swift test",
    "swift build",
    "xcodebuild",
    "dotnet test",
    "dotnet build",
    "mix test",
    "rspec",
    "rake test",
    "bundle exec rspec",
    "phpunit",
    "deno test",
    "ctest",
    "cmake --build",
    "just test",
    "just build",
];

/// Whether a command line runs a test or build: any of its programs, joined by `&&`, `;` or pipes
/// outside quotes, or in a shell's `-c` script; not a search for one (`rg 'a|cargo build'`).
pub fn tests_or_builds(line: &str) -> bool {
    // `brigadier check` runs a test, build or lint by its own help, whatever its command.
    brigadier_frames::commands::runs_check(line)
        || brigadier_frames::commands::programs(line)
            .iter()
            .any(|part| {
                COMMANDS.iter().any(|c| {
                    part.strip_prefix(c)
                        .is_some_and(|rest| rest.is_empty() || rest.starts_with([' ', ':']))
                })
            })
}

#[derive(Default, Serialize, Deserialize, Clone)]
pub struct Runs {
    /// Test and build steps still running, by id: their command.
    open: BTreeMap<String, String>,
    /// Their start times, by id.
    #[serde(default)]
    started: BTreeMap<String, u64>,
    /// Edit steps that began after the last run ended, by id: their paths so far.
    late: BTreeMap<String, Vec<String>>,
    pub last: Option<Run>,
    /// Every path the session's ended turns' edit steps confirm they changed, as the steps named
    /// them: your own folder's "From the agent" [D1192, D1213].
    #[serde(default)]
    pub agent: BTreeSet<String>,
    /// The tool calls and to-do lists since the last message: one made again is nothing new to the
    /// guard [D144].
    #[serde(default)]
    pub ran: BTreeSet<String>,
}

impl Fold {
    /// Whether a tool call wasn't made since the last message, the same tool on the same input: one
    /// made again is no new work to the guard [D144].
    // shortcut: a search's input is its pattern alone, so one pattern over other paths reads as made
    // before; key on the CLI's whole input if a long search job stalls.
    pub(super) fn new_call(&mut self, item: &Value) -> bool {
        self.new_work(json!([
            item["name"],
            item["step"],
            item["input"],
            item["command"]
        ]))
    }

    /// The agent wrote its to-do list: one that moved is new work to the guard [D144].
    pub(super) fn planned(&mut self, steps: &Value) {
        self.plan.wrote(steps);
        let new = self.new_work(json!(["plan", steps]));
        if let Some(t) = self.turn.as_mut() {
            t.moved |= new;
        }
    }

    /// Kept as a hash, so a big input doesn't grow the checkpoint.
    fn new_work(&mut self, work: Value) -> bool {
        let mut hash = DefaultHasher::new();
        work.to_string().hash(&mut hash);
        self.runs.ran.insert(format!("{:016x}", hash.finish()))
    }

    /// A step began: a test or build run waits for its end; an edit after the last run is watched.
    pub(super) fn run_started(&mut self, item: &Value, ts: u64) {
        let id = item["id"].as_str().unwrap_or_default().to_string();
        let input = item["input"].as_str().unwrap_or_default();
        let at = item["at"].as_u64().unwrap_or(ts);
        match item["step"].as_str() {
            Some("run") if tests_or_builds(input) => {
                self.runs.started.insert(id.clone(), at);
                self.runs.open.insert(id, input.into());
            }
            Some("edit") if self.runs.last.as_ref().is_some_and(|r| at > r.at) => {
                let mut paths = paths_of(&item["changes"]);
                if paths.is_empty() && !input.is_empty() {
                    paths.push(input.into());
                }
                self.runs.late.insert(id, paths);
            }
            _ => {}
        }
    }

    /// A step ended: a run whose end its CLI reported becomes the last run; one cut off (sent to
    /// the background, interrupted) stays open, as the agent's end of it may come later [D74].
    pub(super) fn run_done(&mut self, item: &Value, ts: u64) {
        let id = item["id"].as_str().unwrap_or_default();
        if let Some(paths) = self.runs.late.remove(id)
            && let Some(run) = self.runs.last.as_mut().filter(|_| item["ok"] == true)
        {
            run.after
                .extend(paths.into_iter().chain(paths_of(&item["changes"])));
        }
        if item["cut"] == true {
            return;
        }
        let began = self.runs.started.remove(id).unwrap_or(0);
        if let Some(command) = self.runs.open.remove(id) {
            // Its exit is the test's or build's only when that runs last: a `; echo $?` or a pipe
            // after it gives 0 for a failure. A 0 through a pure `&&` chain, or a pipe under
            // `pipefail`, is every part's.
            let last = brigadier_frames::commands::last_part(&command);
            let tail = command.rsplit([';', '\n']).next().unwrap_or("");
            let piped =
                command.contains("pipefail") && !tail.contains("||") && tests_or_builds(tail);
            let ok = item["exit"] == 0 && (and_chain(&command) || piped);
            self.runs.last = Some(Run {
                exit: (item["exit"].as_i64())
                    .filter(|_| ok || last.is_some_and(|p| tests_or_builds(&p))),
                command,
                began,
                at: item["at"].as_u64().unwrap_or(ts),
                after: BTreeSet::new(),
            });
            self.runs.late.clear();
        }
    }

    /// A `tool_done` event: finish background-task labeling, subagent tracking, run and edit state.
    pub(super) fn tool_done(&mut self, item: &Value, ts: u64) {
        let id = item["id"].as_str().unwrap_or_default().to_string();
        let typed = self
            .typed
            .remove(&id)
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                self.calls
                    .iter()
                    .find(|c| c["id"] == item["id"])
                    .and_then(super::live::own::call_label)
            });
        self.calls.retain(|c| c["id"] != item["id"]);
        if let (true, Some(task)) = (item["cut"] == true, item["child"].as_str()) {
            self.tasks.push((ts, task.into()));
            // What the agent said it does, when its CLI said so first, before the command.
            if let Some(typed) = typed
                && self.typed.get(task).is_none_or(|s| s.trim().is_empty())
            {
                self.typed.insert(task.into(), typed);
            }
        }
        if item["parent"].is_null() && self.agents.remove(&id) {
            self.pending.ended(&id, self.turn.is_none(), ts);
            // The turn open now deals with its end, unless it started it; with none, or a
            // held one, its wake does [D48]. An ask's or a summary's turn takes it in but tells
            // nothing, and leaves no flag a later wake for other work could take: a held
            // follow-up waits longer, by design [D108].
            match self.turn.as_mut() {
                Some(t) if t.tools.contains(&id) || t.quiet => {}
                Some(t) if !t.held => t.took = true,
                _ => self.pending.agent = true,
            }
        }
        self.run_done(item, ts);
        if let Some(t) = self.turn.as_mut() {
            if t.tools.remove(&id) && t.tools.is_empty() {
                t.tools_since = ts;
            }
            t.edit_done(item);
        }
    }

    /// Only an agent whose process lives on keeps its subagents past a finished turn: a stop, crash
    /// or per-turn exit clears them all, and a failed or limited turn drops the ones it started.
    pub(super) fn close_agents(&mut self, turn: &super::Turn, outcome: &str, reason: &Value) {
        let stop = outcome == "stopped" && *reason != "rebirth";
        if outcome == "interrupted"
            || stop
            || crate::adapters::get(&turn.backend).is_none_or(|a| a.per_turn())
        {
            self.agents.clear();
            (self.pending.due, self.pending.due_at) = (false, 0);
        } else if outcome != "done" {
            let rep = turn.report();
            self.agents.retain(|id| {
                !turn.tools.contains(id) && self.pending.by.get(id).map(String::as_str) != Some(rep)
            });
        }
    }
}
