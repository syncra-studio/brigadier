//! Windows: Git's shell (Cygwin) leaves its job for each program it runs, so a tool's `sleep 300 &`
//! leaves its group's job, and neither Stop nor its host's end would reach it. Cygwin's own process
//! group says what macOS's would: led by a member of a group job this host holds, it goes back into
//! that job; led by one gone or by itself with its parent gone (setsid, a double fork), it's detached
//! work, found by its mark as on macOS. An exec'd root, which keeps its own Cygwin pid, and a native
//! program follow the live parent that started it (proposed).

use crate::procs::{self, Proc};
use crate::win;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::mem::ManuallyDrop;
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};

/// The session's file of what's been put back: `reads N`, how many times Cygwin's processes were
/// read, then `pid start_us leader` a line, each one's Cygwin group leader standing in for the
/// parent Cygwin's exec left gone, so D114's walk up to an MCP server still reaches it.
pub const PLACED: &str = "placed";

#[derive(Default)]
struct State {
    /// Each one looked at once, by pid and start: put back, left detached, or not this session's.
    done: HashSet<(i32, u64)>,
    placed: Vec<(i32, u64, u32)>,
    reads: u64,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);

/// One Cygwin process as its install's `/proc` shows it.
#[derive(Default)]
struct Ids {
    winpid: u32,
    pgid: u32,
    mark: Option<String>,
}

/// Puts back what this session's tools started outside every job of ours, at least `min_us` old,
/// and gives the session's detached ones, for its sightings: Cygwin keeps a program's environment,
/// its mark too, to itself. Cygwin's processes are read only when one in no job, or a native one
/// outside every job of ours with this session's mark, is that old and not yet looked at, once per
/// install.
/// False beside them when it may have left one of ours out: a read failed or ran past `by`, or a
/// job refused one [D184]. `by` bounds the whole of it, the wait for another's look included.
pub fn place(dir: &Path, min_us: u64, by: Option<Instant>) -> (Vec<(i32, u64)>, bool) {
    let held: HashSet<u32> = win::held_members().into_iter().collect();
    if held.is_empty() {
        return (vec![], true);
    }
    let mut state = loop {
        match STATE.try_lock() {
            Ok(s) => break s,
            Err(std::sync::TryLockError::Poisoned(e)) => break e.into_inner(),
            Err(_) if by.is_some_and(|b| Instant::now() >= b) => return (vec![], false),
            Err(_) => thread::sleep(Duration::from_millis(10)),
        }
    };
    let state = state.get_or_insert_default();
    let all = procs::all();
    let live: HashSet<(i32, u64)> = all.iter().map(|p| (p.pid, p.start_us)).collect();
    state.done.retain(|k| live.contains(k));
    let was = state.placed.len();
    state.placed.retain(|p| live.contains(&(p.0, p.1)));
    let mut installs: Vec<PathBuf> = vec![];
    let mut waiting: Vec<(Proc, bool)> = vec![];
    // What goes back is led by a live Cygwin process in a job of ours. With none, an unmarked
    // Cygwin one out is at most detached work: the look each second leaves it until the hosts that
    // have one have put theirs back, or every host would read at each Git's shell's program.
    let leaderless = min_us > 0 && !held.iter().any(|m| cygwin(*m as i32).is_some());
    let mut hosted = None;
    for p in &all {
        let age = procs::age_us(p.start_us);
        if p.pgid != 0 || age < min_us || state.done.contains(&(p.pid, p.start_us)) {
            continue;
        }
        // What a tool's Cygwin starts leaves every host's job (an outer job that forbids leaving
        // keeps it), and another host's read runs in that host's job: one in a host's job is no
        // reason to read, or each host's read would set off the others'.
        let me = p.pid as u32;
        let bin = cygwin(p.pid).filter(|_| !hosted.get_or_insert_with(in_hosts).contains(&me));
        let marked = marked(p.pid, dir);
        if leaderless && bin.is_some() && !marked && age < LEADERLESS_US {
            continue;
        }
        // Where it runs from and its mark are there from the start: one look decides it for good.
        state.done.insert((p.pid, p.start_us));
        if bin.is_some() || marked {
            waiting.push((*p, marked));
        }
        if let Some(bin) = bin.filter(|b| !installs.contains(b)) {
            installs.push(bin);
        }
    }
    if waiting.is_empty() {
        if state.placed.len() != was {
            write(dir, state);
        }
        return (vec![], true);
    }
    for pid in &held {
        if let Some(bin) = cygwin(*pid as i32).filter(|b| !installs.contains(b)) {
            installs.push(bin);
        }
    }
    // Each Cygwin process's group leader when that one runs, and whether it carries the mark.
    let (mut leader, mut cygwin_marked, mut failed) = (HashMap::new(), HashSet::new(), false);
    let seam = Seam::get(dir);
    for bin in installs
        .iter()
        .flat_map(|b| std::iter::repeat_n(b, seam.copies))
    {
        state.reads += 1;
        let left = by.map_or(READ_WAIT, |b| b.saturating_duration_since(Instant::now()));
        let Some(ids) = read(bin, left.min(READ_WAIT), &seam) else {
            failed = true;
            continue;
        };
        for id in ids.values() {
            if let Some(lead) = ids.get(&id.pgid) {
                leader.insert(id.winpid, lead.winpid);
            }
            if id.mark.as_deref().is_some_and(|m| same(m, dir)) {
                cygwin_marked.insert(id.winpid);
            }
        }
    }
    let start = |pid: u32| all.iter().find(|p| p.pid == pid as i32).map(|p| p.start_us);
    let mut placed = held;
    let mut refused = HashSet::new();
    loop {
        let mut more = false;
        for (p, _) in &waiting {
            let me = p.pid as u32;
            if placed.contains(&me) {
                continue;
            }
            // Led by a live other: that one decides. Else (an exec'd root keeps its own Cygwin pid,
            // a native program has none) the live parent that started it does; a setsid'd one's
            // is gone.
            let by = match leader.get(&me) {
                Some(l) if *l != me => *l,
                _ => p.ppid as u32,
            };
            let by = Some(by)
                .filter(|b| placed.contains(b) && start(*b).is_some_and(|s| s <= p.start_us));
            match by {
                Some(b) if win::rejoin(b, me, p.start_us) => {
                    placed.insert(me);
                    state.placed.push((p.pid, p.start_us, b));
                    more = true;
                }
                Some(_) if procs::same(p.pid, p.start_us).is_some() => _ = refused.insert(me),
                _ => {}
            }
        }
        if !more {
            break;
        }
    }
    // A read that failed decided nothing, nor did a job's refusal: what's still out of those is
    // looked at again next time.
    refused.retain(|m| !placed.contains(m));
    (waiting.iter())
        .filter(|(p, _)| {
            failed && !placed.contains(&(p.pid as u32)) || refused.contains(&(p.pid as u32))
        })
        .for_each(|(p, _)| _ = state.done.remove(&(p.pid, p.start_us)));
    write(dir, state);
    let ours = |p: &Proc, marked: bool| marked || cygwin_marked.contains(&(p.pid as u32));
    let detached = (waiting.iter())
        .filter(|(p, m)| !placed.contains(&(p.pid as u32)) && ours(p, *m))
        .map(|(p, _)| (p.pid, p.start_us))
        .collect();
    (detached, !failed && refused.is_empty())
}

/// How old an unmarked Cygwin process out must be for a host with no Cygwin process of its own to
/// look at it each second (proposed).
const LEADERLESS_US: u64 = 5_000_000;

/// How long one read of an install's processes may take.
const READ_WAIT: Duration = Duration::from_secs(2);

/// Drill hook, the session's `place-read` file: `fail`, or `<ms>x<n>`, each read that much slower
/// and each install read n times, as n installs would be.
struct Seam {
    fail: bool,
    delay: Duration,
    copies: usize,
}

impl Seam {
    fn get(dir: &Path) -> Seam {
        let v = std::fs::read_to_string(dir.join("place-read")).unwrap_or_default();
        let v = v.trim();
        let (ms, n) = v.split_once('x').unwrap_or((v, "1"));
        Seam {
            fail: v == "fail",
            delay: Duration::from_millis(ms.parse().unwrap_or(0)),
            copies: n.parse().unwrap_or(1).max(1),
        }
    }
}

/// The folder of the Cygwin install the process runs from, if it's one's program.
fn cygwin(pid: i32) -> Option<PathBuf> {
    let bin = procs::exe(pid)?.parent()?.to_path_buf();
    ["msys-2.0.dll", "cygwin1.dll"]
        .iter()
        .any(|d| bin.join(d).exists())
        .then_some(bin)
}

/// Every process in any session host's job.
fn in_hosts() -> HashSet<u32> {
    (win::jobs(win::HOST).into_iter())
        .filter_map(|(h, s)| win::open_job(win::HOST, h, s))
        .flat_map(|j| win::members(&j))
        .collect()
}

fn same(mark: &str, dir: &Path) -> bool {
    let norm = |s: &str| s.replace('/', "\\");
    norm(mark).eq_ignore_ascii_case(&norm(&dir.to_string_lossy()))
}

/// Whether its Windows environment carries this session's mark (a native program's does).
fn marked(pid: i32, dir: &Path) -> bool {
    let env = win::environ(pid as u32).unwrap_or_default();
    env.iter()
        .any(|v| v.strip_prefix(MARK).is_some_and(|m| same(m, dir)))
}

const MARK: &str = "BRIGADIER_SESSION=";

fn write(dir: &Path, state: &State) {
    let mut text = format!("reads {}\n", state.reads);
    for (pid, start, leader) in &state.placed {
        text += &format!("{pid} {start} {leader}\n");
    }
    // In place: a rename would read as the session having changed.
    if let Err(e) = std::fs::write(dir.join(PLACED), text) {
        eprintln!("brigadier-host: keeping what was put back: {e}");
    }
}

/// What's been put back, by pid and start, with the leader that stands in for its parent.
pub fn leaders(dir: &Path) -> HashMap<(i32, u64), i32> {
    let text = std::fs::read_to_string(dir.join(PLACED)).unwrap_or_default();
    let line = |l: &str| {
        let mut w = l.split(' ').map(str::parse::<u64>);
        let (Some(Ok(pid)), Some(Ok(start)), Some(Ok(leader))) = (w.next(), w.next(), w.next())
        else {
            return None;
        };
        Some(((pid as i32, start), leader as i32))
    };
    text.lines().skip(1).filter_map(line).collect()
}

/// One install's processes from its own `/proc`, by Cygwin pid: their Windows pid, process group
/// and mark. None when it can't be read within `wait`. By its full path: Git's installer leaves its
/// own `grep` off the PATH.
fn read(bin: &Path, wait: Duration, seam: &Seam) -> Option<HashMap<u32, Ids>> {
    if seam.fail || wait.is_zero() {
        return None;
    }
    let mut sh = Command::new(bin.join("sh.exe"));
    let marks = format!("/usr/bin/grep -a -o -H '{MARK}[^[:cntrl:]]*' /proc/[0-9]*/environ");
    sh.args([
        "-c",
        &format!("/usr/bin/grep -H . /proc/[0-9]*/winpid /proc/[0-9]*/pgid; {marks}"),
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    // CREATE_NO_WINDOW | CREATE_SUSPENDED
    std::os::windows::process::CommandExt::creation_flags(&mut sh, 0x0800_0004);
    let mut child = sh.spawn().ok()?;
    // In a job none may leave before it runs, so ending it at a timeout ends the greps it ran too.
    let process = ManuallyDrop::new(win::Handle(child.as_raw_handle()));
    let job = win::sealed_job()
        .and_then(|j| win::assign(&j, &process).and_then(|()| win::resume(child.id()).map(|()| j)));
    let Ok(_job) = job else {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    };
    let (tx, rx) = mpsc::channel();
    let mut out = child.stdout.take();
    let delay = seam.delay;
    thread::spawn(move || {
        thread::sleep(delay);
        let mut text = String::new();
        let _ = out.as_mut().map(|o| o.read_to_string(&mut text));
        let _ = tx.send(text);
    });
    let text = rx.recv_timeout(wait);
    // Our own child, by its handle.
    let _ = child.kill();
    let _ = child.wait();
    let text = text.ok()?;
    let mut ids: HashMap<u32, Ids> = HashMap::new();
    for line in text.lines() {
        let Some((path, value)) = line.split_once(':') else {
            continue;
        };
        let mut parts = path.trim_start_matches("/proc/").split('/');
        let (Some(Ok(cyg)), Some(field)) = (parts.next().map(str::parse::<u32>), parts.next())
        else {
            continue;
        };
        let e = ids.entry(cyg).or_default();
        let n = value.trim().parse().unwrap_or(0);
        match field {
            "winpid" => e.winpid = n,
            "pgid" => e.pgid = n,
            _ => e.mark = value.strip_prefix(MARK).map(String::from),
        }
    }
    ids.retain(|_, e| e.winpid != 0);
    Some(ids)
}
