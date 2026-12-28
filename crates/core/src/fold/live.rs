//! What the kernel says about a session's processes: its owner, its child and their groups.

use super::{Fold, Owner};
use brigadier_frames::{log, procs};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::time::{Duration, Instant};

mod copy;
mod history;
pub(super) mod own;
pub use copy::in_copy;
use copy::{copy_of, data_env};
use history::note_jobs;
pub use history::{HISTORY, evict as evict_history, history, note_stop, repeats};
use own::{call_label, console, mcp_lines, runs, server, stand_ins};

#[derive(Default, Serialize, Deserialize, Clone)]
pub struct Child {
    pub pid: i32,
    pub start_us: u64,
    pub backend: String,
    pub exited: bool,
}

pub struct Live {
    pub owner: Owner,
    pub child: Option<procs::Proc>,
    pub running_below: usize,
    pub jobs: usize,
    /// What its ended turns left running, its agent's end notwithstanding: a dev server, a watcher [D105].
    pub left: Vec<Job>,
    /// Every process proven the session's.
    pub mine: Vec<procs::Proc>,
    /// What the live CLI runs in the background with no process of its own (a timer, a watch), by
    /// id, with what the agent said it does and when it said so or called it (ms), where known.
    pub watches: Vec<(String, String, Option<u64>)>,
    pub orphans: usize,
    pub disk_full: bool,
    pub now: u64,
}

/// Every recorded group that still has a live member, checked by start time. Uses the pass-scoped
/// process-group index inside `procs::scope()` so each session does a lookup per group.
pub fn live_groups<'a>(fold: &'a Fold, all: &[procs::Proc]) -> Vec<&'a (i32, u64, String)> {
    if fold.groups.is_empty() {
        return vec![];
    }
    fold.groups
        .iter()
        .filter(|&&(g, s, _)| procs::has_pgid(all, g) && !procs::group(all, g, s).is_empty())
        .collect()
}

/// One process tree a turn left running, by its topmost process.
#[derive(Serialize, Clone, PartialEq, Debug)]
pub struct Job {
    pub pid: i32,
    pub start_us: u64,
    /// Its command, as the agent ran it.
    pub label: String,
    /// `label` is its CLI's own words for it, not whatever its tree runs now.
    #[serde(skip)]
    pub named: bool,
    /// Under the live agent, which its CLI tells of its end: what the agent itself keeps going, where
    /// the rest is what its commands left behind.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub under: bool,
    /// The id its CLI gave it, under the live agent: a command or watch it sent to the background,
    /// which the card lists whatever it listens on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
    /// A Brigadier test copy's data folder: its app, daemon and hosts are one job, whatever started
    /// each, its Stop's [D145].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub copy: Option<std::path::PathBuf>,
    /// A copy's topmost processes, this one first.
    #[serde(skip)]
    pub roots: Vec<(i32, u64)>,
}

/// How long an expected wake (`due`) stays live without a turn actually starting; if the
/// background task was killed or finished silently, `due` expires so idle-stop isn't blocked forever.
pub const DUE_MS: u64 = 30_000;

/// What the live child's CLI runs in the background, by id, as it last listed it: each one's end
/// wakes its agent, so a worker's turn that ended meanwhile hasn't reported yet.
#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Pending {
    pub ids: BTreeSet<String>,
    /// One of those, or a subagent, ended with no turn open: the wake it starts is on its way.
    pub due: bool,
    /// When `due` was set (ms); 0 on folds from older builds (treated as expired).
    #[serde(default)]
    pub due_at: u64,
    /// Each one, and each subagent, by the turn that started it, the one it reports in.
    #[serde(default)]
    pub by: BTreeMap<String, String>,
    /// The turn the wake on its way carries on: the one whose work ended, where it's known.
    #[serde(default)]
    pub woke: String,
    /// A subagent's end is what it wakes for: that wake deals with it, as a result's turn does [D48].
    #[serde(default)]
    pub agent: bool,
}

impl Pending {
    /// Its CLI's new list, with the turns open now: the first, if any, started what's new in it.
    pub(super) fn listed(&mut self, item: &serde_json::Value, turn: Option<&super::Turn>, ts: u64) {
        let open = turn.map(super::Turn::report);
        let ids = item["ids"].as_array().into_iter().flatten();
        let now: BTreeSet<String> = ids.filter_map(|i| i.as_str().map(String::from)).collect();
        if let Some(gone) = self.ids.iter().find(|i| !now.contains(*i)).cloned() {
            self.ended(&gone, open.is_none(), ts);
        }
        if let Some(t) = open {
            let new = now.iter().filter(|i| !self.ids.contains(*i));
            new.for_each(|i| drop(self.by.insert(i.clone(), t.into())));
        }
        self.ids = now;
    }

    /// One of them or a subagent ended; `idle`: no turn is open, so it wakes its agent.
    pub(super) fn ended(&mut self, id: &str, idle: bool, ts: u64) {
        if idle {
            self.due = true;
            self.due_at = ts;
            self.woke = self.by.get(id).cloned().unwrap_or_default();
        }
    }

    /// Whether its agent will be woken by it.
    pub fn wakes(&self) -> bool {
        !self.ids.is_empty() || self.due_now()
    }

    /// Whether the wake one of them, or a subagent, started is on its way now.
    pub fn due_now(&self) -> bool {
        self.due && log::now_ms().saturating_sub(self.due_at) < DUE_MS
    }
}

/// A tool's process can start just before its step reaches the log, or after its turn's end does.
const SLACK_MS: u64 = 1000;
/// The CLI's own hooks run as its children around a tool and at a turn's end, and end within this.
pub const SETTLE_MS: u64 = 2000;
const SHELLS: [&str; 5] = ["sh", "bash", "zsh", "dash", "fish"];

/// Each topmost process proven the session's and born in one of its ended turns' tool windows, still
/// alive, whatever became of its agent. Its CLI's server, the helpers it names and the MCP servers
/// its config gives it, whenever each started and whether or not their CLI still runs, are never a
/// job, nor what runs them on their own pipes; what runs under one can be.
fn left_running(
    fold: &Fold,
    all: &[procs::Proc],
    child: Option<i32>,
    mine: &[procs::Proc],
    dir: &Path,
) -> Vec<Job> {
    if mine.is_empty() {
        return vec![];
    }
    #[cfg(windows)]
    let all = &with_leaders(dir, all);
    // The same stand-in parents, so `kept`'s walk from one of `mine` takes them too.
    #[cfg(windows)]
    let mine = &(mine.iter())
        .map(|p| {
            *all.iter()
                .find(|q| (q.pid, q.start_us) == (p.pid, p.start_us))
                .unwrap_or(p)
        })
        .collect::<Vec<_>>();
    let by_pid: HashMap<i32, &procs::Proc> = all.iter().map(|p| (p.pid, p)).collect();
    let mine_pids: HashSet<i32> = mine.iter().map(|p| p.pid).collect();
    let below: BTreeSet<i32> = (child.map(|c| procs::descendants(all, c)))
        .into_iter()
        .flatten()
        .map(|p| p.pid)
        .collect();
    let adapter = (fold.child.as_ref()).and_then(|c| crate::adapters::get(&c.backend));
    let helpers = adapter.map_or(&[][..], |a| a.helpers());
    let own = |p: &procs::Proc| {
        let argv = procs::argv(p.pid).unwrap_or_default();
        let name = argv.first().map(|a| procs::program_name(a));
        name.is_some_and(|n| helpers.contains(&n)) || adapter.is_some_and(|a| a.owns(&argv))
    };
    let mut server = child.map(|c| server(all, c)).unwrap_or_default();
    server.extend(child.map_or(vec![], |c| stand_ins(all, c, &server)));
    // The CLI itself and its stand-ins, which start its MCP servers on their own pipes to them.
    let cli: BTreeSet<i32> = child.into_iter().chain(server.iter().copied()).collect();
    let backend = fold.child.as_ref().map_or("", |c| c.backend.as_str());
    let lines = std::cell::OnceCell::new();
    // An MCP server whose CLI is gone, launchd's or the system's since a rebirth, is still one.
    let orphan = |p: &procs::Proc| !mine_pids.contains(&p.ppid);
    let started = |p: &procs::Proc| {
        own(p)
            || ((cli.contains(&p.ppid) || orphan(p))
                && (procs::stdio(p.pid).is_some() || !procs::STDIO_KNOWN)
                && {
                    let argv = procs::argv(p.pid).unwrap_or_default();
                    let lines = lines.get_or_init(|| mcp_lines(dir, fold, backend));
                    lines.iter().any(|l: &Vec<String>| runs(&argv, l))
                })
    };
    // One of those, or what it handed its own pipes to, as a launcher does to the program it runs.
    // shortcut: a job an MCP server starts on its very stdin and stdout passes too, as nothing seen
    // from outside tells it from a launcher's server (npx, uvx); its stdout is the protocol, so a
    // server can't let one write there. Upgrade if a CLI names its servers' pids.
    let kept = |p: &procs::Proc| {
        let pipes = procs::stdio(p.pid);
        let mut at = *p;
        loop {
            if started(&at) {
                // Where pipes can't be told apart, what an MCP server started stays [D114].
                return at.pid == p.pid
                    || !procs::STDIO_KNOWN
                    || (pipes.is_some() && procs::stdio(at.pid) == pipes);
            }
            // Windows reuses a dead parent's pid: one born later never started it, nor did itself.
            let up = by_pid.get(&at.ppid);
            match up.filter(|q| q.pid != at.pid && q.start_us <= at.start_us) {
                Some(&q) if !cli.contains(&q.pid) => at = *q,
                _ => return false,
            }
        }
    };
    // In the running turn, one its CLI said it sent to the background counts at once, not at its end;
    // a turn whose agent is gone is over.
    let since = (child.and(fold.child.as_ref())).map_or(0, |c| procs::wall_us(c.start_us) / 1000);
    // Set beside the log's times: when each began by the wall clock [D193].
    let wall = |p: &procs::Proc| procs::wall_us(p.start_us);
    let running = (fold.turn.as_ref()).map_or(0, |t| t.first_tool);
    // Out of the agent's tree, one is left whenever it was born: an orphan's own child, long after.
    let opened = (fold.windows.first().map(|w| w.0)).or((running > 0).then_some(running));
    let out = |p: &procs::Proc| {
        !below.contains(&p.pid)
            && opened.is_some_and(|o| wall(p) >= o.saturating_sub(SLACK_MS) * 1000)
    };
    let after = |p: &procs::Proc| running > 0 && wall(p) >= running.saturating_sub(SLACK_MS) * 1000;
    let born = |p: &procs::Proc| {
        !p.zombie
            && Some(p.pid) != child
            && !server.contains(&p.pid)
            && procs::age_us(p.start_us) / 1000 >= SETTLE_MS
            && (out(p)
                || (below.contains(&p.pid)
                    && ((fold.windows.iter()).any(|&(a, b)| {
                        // Only the live agent's own turns': its helpers start just after the last one's end.
                        a >= since
                            && (a.saturating_sub(SLACK_MS) * 1000..=(b + SLACK_MS) * 1000)
                                .contains(&wall(p))
                    }) || (after(p) && said_by(fold, wall(p)).next().is_some()))))
            && !kept(p)
            && !console(p)
    };
    let found: Vec<&procs::Proc> = mine.iter().filter(|p| born(p)).collect();
    let pids: BTreeSet<i32> = found.iter().map(|p| p.pid).collect();
    let mut tops: Vec<&procs::Proc> = (found.iter().copied())
        .filter(|p| !pids.contains(&p.ppid))
        .collect();
    // One row a task, two started at once each their own: its own process, born before a hook that
    // ran beside it.
    tops.sort_by_key(|p| p.start_us);
    let mut taken = BTreeSet::new();
    let mut left: Vec<Job> = vec![];
    for p in tops {
        let under = below.contains(&p.pid);
        let near: Vec<_> = said_by(fold, wall(p)).filter(|_| under).collect();
        let free = near.iter().filter(|(_, t)| !taken.contains(t));
        let task = free.min_by_key(|(ts, _)| ts.abs_diff(wall(p) / 1000));
        if task.is_none() && !near.is_empty() {
            continue;
        }
        let task = task.map(|(_, t)| t.clone());
        taken.extend(task.clone());
        // Its tree's Brigadier daemon or host of a data folder not this one's makes it a test copy's.
        let tree = std::iter::once(*p).chain(procs::descendants(mine, p.pid));
        let keys: BTreeSet<_> = tree.filter_map(|q| copy_of(&q)).collect();
        // Two copies' under one launcher are neither's: one's Stop would end the other.
        let copy = (keys.len() == 1).then(|| keys.into_iter().next()).flatten();
        let typed = (task.as_ref())
            .and_then(|t| fold.typed.get(t))
            .filter(|s| !s.trim().is_empty());
        left.push(Job {
            pid: p.pid,
            start_us: p.start_us,
            named: typed.is_some(),
            label: typed.cloned().unwrap_or_else(|| label(all, p.pid)),
            under,
            task,
            copy,
            roots: vec![],
        });
    }
    // One job a copy, named by its earliest; its app joins by its data folder, its daemon gone too.
    let keys: BTreeSet<_> = left.iter().filter_map(|j| j.copy.clone()).collect();
    let mut folded: Vec<Job> = vec![];
    for mut j in left {
        if j.copy.is_none() && !keys.is_empty() {
            j.copy = data_env(j.pid).filter(|d| keys.contains(d));
        }
        let Some(d) = j.copy.clone() else {
            folded.push(j);
            continue;
        };
        match folded.iter_mut().find(|o| o.copy.as_ref() == Some(&d)) {
            Some(o) => o.roots.push((j.pid, j.start_us)),
            None => {
                j.roots = vec![(j.pid, j.start_us)];
                folded.push(j);
            }
        }
    }
    folded
}

/// A Brigadier daemon or host, by its program's name; by the one it was started as once its file is
/// gone, as a test copy's is with the build it ran from.
pub fn brigadier(pid: i32) -> Option<&'static str> {
    let exe = (procs::exe(pid).filter(|e| e.exists()))
        .or_else(|| procs::argv(pid)?.first().map(Into::into))?;
    let name = exe.file_stem().and_then(|n| n.to_str());
    ["brigadierd", "brigadier-host"]
        .into_iter()
        .find(|n| name == Some(n))
}

/// Windows: one whose parent Cygwin's exec left gone walks up through the group leader it was put
/// back by, as its shell is its parent on macOS, so what an MCP server started stays [D114].
#[cfg(windows)]
fn with_leaders(dir: &Path, all: &[procs::Proc]) -> Vec<procs::Proc> {
    let leaders = brigadier_frames::place::leaders(dir);
    let started = |pid: i32| all.iter().find(|q| q.pid == pid).map(|q| q.start_us);
    let gone = |p: &procs::Proc| started(p.ppid).is_none_or(|s| s > p.start_us);
    let lead = |p: &procs::Proc| leaders.get(&(p.pid, p.start_us)).copied();
    (all.iter())
        .map(|p| match lead(p).filter(|_| gone(p)) {
            Some(leader) => procs::Proc { ppid: leader, ..*p },
            None => *p,
        })
        .collect()
}

/// A job's command: a shell's own child when it has one, else the shell's script.
fn label(all: &[procs::Proc], mut pid: i32) -> String {
    loop {
        let argv = procs::argv(pid).unwrap_or_default();
        let name = |a: &String| procs::program_name(a).trim_start_matches('-').to_string();
        let shell = argv
            .first()
            .is_some_and(|a| SHELLS.contains(&name(a).as_str()));
        match all.iter().find(|p| p.ppid == pid && !p.zombie) {
            Some(next) if shell || argv.is_empty() => pid = next.pid,
            _ => {
                let flag =
                    |a: &&String| a.starts_with('-') && !a.starts_with("--") && a.contains('c');
                let mut after = argv.iter().skip(1).skip_while(|a| !flag(a));
                let script = shell.then(|| after.find(|a| !a.starts_with('-'))).flatten();
                let words = match script {
                    Some(s) => s.lines().next().unwrap_or("").trim().to_string(),
                    None => argv
                        .first()
                        .map(name)
                        .into_iter()
                        .chain(argv.iter().skip(1).cloned())
                        .collect::<Vec<_>>()
                        .join(" "),
                };
                return words.chars().take(200).collect();
            }
        }
    }
}

/// The ids the agent's CLI gave background commands that may have started a process born at
/// `wall_us` by the wall clock, each by when that was said: from just before it began to a few
/// seconds after.
fn said_by(fold: &Fold, wall_us: u64) -> impl Iterator<Item = &(u64, String)> {
    let at = wall_us / 1000;
    (fold.tasks.iter()).filter(move |(ts, _)| ts + SLACK_MS >= at && *ts <= at + 5000)
}

/// Ends these processes, each only while it's still that one: a TERM, then a KILL for whatever
/// outlives the grace.
pub fn end(tree: &[(i32, u64)], grace: Duration) {
    let left = || {
        (tree.iter())
            .filter(|&&(p, s)| procs::same(p, s).is_some())
            .collect::<Vec<_>>()
    };
    left().iter().for_each(|&&(p, s)| procs::term_checked(p, s));
    // Windows has no TERM: nothing to wait for.
    let until = Instant::now() + if cfg!(windows) { Duration::ZERO } else { grace };
    while Instant::now() < until && !left().is_empty() {
        std::thread::sleep(Duration::from_millis(25));
    }
    left().iter().for_each(|&&(p, s)| procs::kill_checked(p, s));
}

impl Fold {
    /// A pending id's label and when it was said, where it's a background task's or a non-agent
    /// call's: None for the rest, such as subagents by their CLI's own ids.
    pub(crate) fn job(&self, id: &str) -> Option<(String, Option<u64>)> {
        let call = (self.calls.iter()).find(|c| c["id"] == id && c["step"] != "agent");
        let task = self.tasks.iter().find(|(_, t)| t == id).map(|t| t.0);
        let typed = (self.typed.get(id).map(|s| s.trim())).filter(|s| !s.is_empty());
        if typed.is_none() && task.is_none() && call.is_none() {
            return None;
        }
        let label = (typed.map(String::from)).or_else(|| call.and_then(call_label));
        let said = task.or_else(|| call.and_then(|c| c["at"].as_u64()));
        Some((label.unwrap_or_else(|| "Background task".into()), said))
    }
}

/// `dir`: the session's own folder.
pub fn live(fold: &Fold, owner: Owner, dir: &Path, all: &[procs::Proc]) -> Live {
    let _scope = procs::scope();
    let child = fold
        .child
        .as_ref()
        .filter(|c| !c.exited)
        .and_then(|c| procs::same_in(all, c.pid, c.start_us));
    let running_below = child.map_or(0, |c| {
        procs::descendants(all, c.pid)
            .iter()
            .filter(|p| !p.stopped && !console(p))
            .count()
    });
    let members: usize = (fold.groups.iter())
        .filter(|&&(g, _, _)| procs::has_pgid(all, g))
        .map(|&(g, s, _)| {
            procs::group(all, g, s)
                .iter()
                .filter(|p| !console(p))
                .count()
        })
        .sum();
    let mine = crate::background::proven(dir, fold, all);
    let left = left_running(fold, all, child.map(|c| c.pid), &mine, dir);
    let jobs = members.saturating_sub(child.is_some() as usize + running_below)
        + left.iter().filter(|j| j.under).count();
    let orphans = if owner == Owner::Dead { members } else { 0 };
    let has = |id: &String| left.iter().any(|j| j.task.as_ref() == Some(id));
    let watches = (fold.pending.ids.iter())
        .filter(|id| child.is_some() && !has(id))
        .filter_map(|id| fold.job(id).map(|(label, said)| (id.clone(), label, said)))
        .collect();
    Live {
        owner,
        child,
        running_below,
        jobs,
        left,
        mine,
        watches,
        orphans,
        disk_full: crate::os::free_bytes(dir).unwrap_or(u64::MAX) < (2 << 20),
        now: log::now_ms(),
    }
}

/// A session row's Background [D105, D200]: what's left running, each with the TCP ports its tree
/// listens on and the open apps in it, by which the card lists it [D145], and whether anything has
/// run (its card keeps the history's button), noting the jobs that started or ended since the last look.
pub fn background_row(row: &mut serde_json::Value, dir: &Path, live: &Live) {
    row["background_ran"] = note_jobs(dir, &live.left).into();
    let job = |j: &Job| {
        let tree = |pid: i32| {
            let mut tree = procs::descendants(&live.mine, pid);
            tree.extend(live.mine.iter().filter(|p| p.pid == pid));
            tree
        };
        let ports = |tree: &[procs::Proc]| -> BTreeSet<u16> {
            (tree.iter())
                .flat_map(|p| procs::listening(p.pid))
                .collect()
        };
        let all = tree(j.pid);
        let apps: Vec<_> = (crate::background::apps::open(&all).iter())
            .map(|(p, name)| {
                serde_json::json!({"pid": p.pid, "start_us": p.start_us, "label": name,
                    "started": procs::wall_us(p.start_us) / 1000, "ports": ports(&tree(p.pid))})
            })
            .collect();
        let mut job = serde_json::json!(j);
        // A test copy's ports are its own sessions' proxies, and its app has its own row.
        let copy = j.copy.is_some();
        job["ports"] = serde_json::json!(if copy { BTreeSet::new() } else { ports(&all) });
        job["started"] = (procs::wall_us(j.start_us) / 1000).into();
        job["apps"] = if copy { vec![] } else { apps }.into();
        job
    };
    row["background"] = live.left.iter().map(job).collect();
    row["watches"] = (live.watches.iter())
        .map(|(task, label, started)| serde_json::json!({"task": task, "label": label, "started": started}))
        .collect();
}
