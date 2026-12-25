//! A session's own processes, proven by pid and start time through its agent's, host's and daemon's
//! exit: those its host saw under its agent (`sightings`), else those started with its mark, and what
//! either proves by descent, group or session. Never by name, port or folder. Each has one owner.

#[cfg(target_os = "macos")]
pub mod apps;
/// Only macOS tells an app's own process with a window apart, by its bundle (proposed: none
/// elsewhere at first).
#[cfg(not(target_os = "macos"))]
pub mod apps {
    pub fn open(
        _: &[brigadier_frames::procs::Proc],
    ) -> Vec<(brigadier_frames::procs::Proc, String)> {
        vec![]
    }
}

use crate::fold::Fold;
use brigadier_frames::background::{Links, grow, shared};
use brigadier_frames::forks;
use brigadier_frames::procs::{self, Proc};
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

/// How long one read of every process's mark serves the index's pass over all sessions.
const MARKS_FOR: Duration = Duration::from_millis(900);
/// A process can still exec into one whose mark is readable this soon after its start.
const SETTLED_US: u64 = 10_000_000;
/// How long a stopped process has before the KILL.
const GRACE: Duration = Duration::from_secs(5);
/// How often what's started as the rest is killed is looked for and killed too.
const ROUNDS: usize = 3;

/// Beside the sessions folder: `pid start mark` per settled process, its mark empty for none
/// (proposed, D201). Only a read is skipped by it: an entry counts for that pid and start alone.
const SAVED: &str = "process-marks";

/// What's saved; anything unreadable is a miss.
fn load(path: &Path) -> HashMap<(i32, u64), Option<String>> {
    let text = fs::read_to_string(path).unwrap_or_default();
    (text.lines())
        .filter_map(|l| {
            let mut f = l.splitn(3, ' ');
            let key = (f.next()?.parse().ok()?, f.next()?.parse().ok()?);
            let mark = f.next()?;
            Some((key, (!mark.is_empty()).then(|| mark.to_string())))
        })
        .collect()
}

/// Through a temp file of this writer's own, as the daemon and a CLI can save at once.
fn save(path: &Path, of: &HashMap<(i32, u64), Option<String>>) {
    use std::fmt::Write;
    let mut text = String::new();
    for ((pid, start), mark) in of {
        let mark = mark.as_deref().unwrap_or("");
        if !mark.contains(['\n', '\r']) {
            let _ = writeln!(text, "{pid} {start} {mark}");
        }
    }
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.subsec_nanos());
    let tmp = path.with_extension(format!("{}-{nonce}.tmp", std::process::id()));
    if fs::write(&tmp, text)
        .and_then(|()| fs::rename(&tmp, path))
        .is_err()
    {
        let _ = fs::remove_file(&tmp);
    }
}

type CachedSightings = ((SystemTime, u64), Vec<(i32, u64)>);

/// The session folder each process was started for, where it shows its environment, and the
/// session of one data folder that owns it.
#[derive(Default)]
struct Marks {
    at: Option<(Instant, PathBuf)>,
    of: HashMap<(i32, u64), Option<String>>,
    owner: HashMap<(i32, u64), String>,
    sightings: HashMap<String, CachedSightings>,
}

static MARKS: Mutex<Option<Marks>> = Mutex::new(None);

impl Marks {
    fn read(&mut self, dir: &Path, all: &[Proc]) {
        let saved = sessions(dir).with_file_name(SAVED);
        let mut was = std::mem::take(&mut self.of);
        // A fresh process starts from what another saved, not by reading every process [D201].
        if was.is_empty() {
            was = load(&saved);
        }
        let mut read = false;
        for p in all {
            let key = (p.pid, p.start_us);
            let (mark, fresh) = match was.remove(&key) {
                Some(mark) => (mark, false),
                None => {
                    let env = procs::args(p.pid).map(|a| a.1).unwrap_or_default();
                    let name = format!("{}=", crate::agent::SESSION);
                    let mark = (env.iter())
                        .find_map(|v| v.strip_prefix(&name))
                        .map(brigadier_frames::plain);
                    (mark, true)
                }
            };
            if mark.is_some() || procs::age_us(p.start_us) > SETTLED_US {
                self.of.insert(key, mark);
                read |= fresh;
            }
        }
        if read {
            save(&saved, &self.of);
        }
        self.own(dir, all);
        self.at = Some((Instant::now(), sessions(dir)));
    }

    /// One owner each: the session whose host saw it under its agent, or an ancestor of it, else
    /// the one whose mark it carries.
    fn own(&mut self, dir: &Path, all: &[Proc]) {
        let at: HashMap<i32, &Proc> = all.iter().map(|p| (p.pid, p)).collect();
        let root = sessions(dir);
        let real = procs::canonical(&root);
        let of = &self.of;
        let marked = |key: &(i32, u64)| {
            let mark = Path::new(of.get(key)?.as_ref()?);
            let here = mark.parent().is_some_and(|d| d == root || d == real);
            let id = mark.file_name()?.to_str()?;
            (here && mark.join("session.json").exists()).then(|| id.to_string())
        };
        let mut seen = HashMap::new();
        let mut ids: Vec<_> = (fs::read_dir(&root).into_iter().flatten().flatten())
            .filter_map(|e| e.file_name().into_string().ok())
            .collect();
        ids.sort();
        self.sightings.retain(|id, _| ids.binary_search(id).is_ok());
        for id in &ids {
            let sdir = root.join(id);
            let Ok(meta) = fs::metadata(sdir.join("sightings")) else {
                self.sightings.remove(id);
                continue;
            };
            let fresh;
            let list: &[(i32, u64)] = match meta.modified().ok().map(|t| (t, meta.len())) {
                Some(stamp) => {
                    if self.sightings.get(id).is_none_or(|(s, _)| *s != stamp) {
                        self.sightings
                            .insert(id.clone(), (stamp, forks::read(&sdir)));
                    }
                    &self.sightings[id].1
                }
                None => {
                    fresh = forks::read(&sdir);
                    &fresh
                }
            };
            for &key in list {
                if at.get(&key.0).is_none_or(|p| p.start_us != key.1) {
                    continue;
                }
                // Two hosts saw it: its mark says, else the first.
                if !seen.contains_key(&key) || marked(&key).as_ref() == Some(id) {
                    seen.insert(key, id.clone());
                }
            }
        }
        self.owner = seen.clone();
        for key in of.keys().filter(|k| !seen.contains_key(k)) {
            if let Some(id) = marked(key) {
                let above = (at.get(&key.0)).and_then(|p| seen_above(dir, p, &at, &seen));
                self.owner.insert(*key, above.unwrap_or(id));
            }
        }
    }
}

/// The session whose host saw its nearest seen ancestor; a shared server's are nobody's.
fn seen_above(
    dir: &Path,
    p: &Proc,
    at: &HashMap<i32, &Proc>,
    seen: &HashMap<(i32, u64), String>,
) -> Option<String> {
    let mut p = *p;
    // The bound only guards against a cycle that can't be.
    for _ in 0..256 {
        let up = **at.get(&p.ppid).filter(|up| up.start_us <= p.start_us)?;
        if let Some(id) = seen.get(&(up.pid, up.start_us)) {
            return Some(id.clone());
        }
        if shared(dir, &up) {
            return None;
        }
        p = up;
    }
    None
}

/// The folder of this data folder's sessions.
fn sessions(dir: &Path) -> PathBuf {
    dir.parent().unwrap_or(dir).into()
}

/// Every process proven to be the session's, its agent too while it runs.
pub fn proven(dir: &Path, fold: &Fold, all: &[Proc]) -> Vec<Proc> {
    of(dir, fold, all, MARKS_FOR, &mut Links::default())
}

fn of(dir: &Path, fold: &Fold, all: &[Proc], fresh: Duration, links: &mut Links) -> Vec<Proc> {
    if fold.groups.is_empty() {
        return vec![];
    }
    // Only spawned for this folder: a copied log names another's [D220].
    let here = procs::canonical(dir);
    let own = |g: &&(i32, u64, String)| here.to_str() == Some(&brigadier_frames::plain(&g.2));
    let Some(first) = fold.groups.iter().filter(own).map(|g| g.1).min() else {
        return vec![];
    };
    let mut seeds = forks::read(dir);
    seeds.extend(
        (fold.child.iter())
            .filter(|c| !c.exited)
            .map(|c| (c.pid, c.start_us)),
    );
    let owned = by_owner(dir, all, Some(fresh), |id, me| id.is_some() && id == me);
    if seeds.is_empty() && owned.is_empty() && links.is_empty() {
        return vec![];
    }
    let at: HashMap<i32, &Proc> = all.iter().map(|p| (p.pid, p)).collect();
    // What launchd started only inherited its mark; under a shared server it's the server's.
    // Windows has no sessions: there a mark is what a tool started that left its jobs (proposed).
    let own = (owned.iter())
        .filter(|p| (cfg!(windows) || p.sid > 1) && p.start_us > first)
        .filter(|p| !under_shared(dir, p, &at))
        .map(|p| (p.pid, p.start_us));
    seeds.extend(own);
    seeds.retain(|(pid, start)| at.get(pid).is_some_and(|p| p.start_us == *start));
    if seeds.is_empty() && links.is_empty() {
        return vec![];
    }
    let all = not_others(dir, all, None);
    grow(dir, &all, &seeds, links)
}

/// The processes in `all` whose session `keep` takes, given it and this one's id; who owns each is
/// read again where it's older than `fresh`.
fn by_owner(
    dir: &Path,
    all: &[Proc],
    fresh: Option<Duration>,
    keep: impl Fn(Option<&str>, Option<&str>) -> bool,
) -> Vec<Proc> {
    let mut marks = MARKS.lock().unwrap_or_else(|e| e.into_inner());
    let marks = marks.get_or_insert_default();
    let stale =
        |(t, root): &(Instant, PathBuf), fresh| t.elapsed() >= fresh || *root != sessions(dir);
    if fresh.is_some_and(|f| marks.at.as_ref().is_none_or(|at| stale(at, f))) {
        marks.read(dir, all);
    }
    let me = dir.file_name().and_then(|n| n.to_str());
    let owner = |p: &Proc| marks.owner.get(&(p.pid, p.start_us)).map(String::as_str);
    (all.iter().filter(|p| keep(owner(p), me)))
        .copied()
        .collect()
}

/// Every process in `all` except those known to belong to another session.
fn not_others(dir: &Path, all: &[Proc], fresh: Option<Duration>) -> Vec<Proc> {
    by_owner(dir, all, fresh, |id, me| id.is_none() || id == me)
}

fn under_shared(dir: &Path, p: &Proc, at: &HashMap<i32, &Proc>) -> bool {
    let mut next = Some(*p);
    // The bound only guards against a cycle that can't be.
    for _ in 0..256 {
        match next {
            Some(p) if shared(dir, &p) => return true,
            Some(p) => next = at.get(&p.ppid).map(|p| **p),
            None => return false,
        }
    }
    true
}

/// Ends proven processes and what they started, or with no `roots` all of the session's: a TERM,
/// then a KILL for whatever outlives the grace, each still the one it was. `first` runs once it's
/// known what goes, so one that loses its parent to it goes too. None: a live root isn't proven.
/// Else those still alive.
pub fn end(
    dir: &Path,
    fold: &Fold,
    roots: Option<&[(i32, u64)]>,
    first: impl FnOnce(),
) -> Option<Vec<Proc>> {
    let all = procs::all();
    let mut links = Links::default();
    let mine = of(dir, fold, &all, Duration::ZERO, &mut links);
    let mut tree = vec![];
    for root in roots.unwrap_or_default() {
        match mine.iter().find(|p| (p.pid, p.start_us) == *root) {
            Some(p) => tree.push(*p),
            None if procs::same(root.0, root.1).is_some() => return None,
            None => continue,
        }
        tree.extend(procs::descendants(&mine, root.0));
    }
    if roots.is_none() {
        tree = mine;
    }
    first();
    // Nothing of the session's runs: nothing to wait for or look for again.
    if roots.is_none() && tree.is_empty() {
        return Some(vec![]);
    }
    signal(&tree, false);
    // Windows has no TERM: nothing to wait for.
    wait(&tree, if cfg!(windows) { Duration::ZERO } else { GRACE });
    // What they started meanwhile goes too. With the agent gone (no `roots`), also what one that
    // ended left in its place; else that can't be told from what the agent just started.
    for _ in 0..ROUNDS {
        let all = procs::all();
        let more: Vec<Proc> = if roots.is_none() {
            links.prune(&all);
            of(dir, fold, &all, Duration::ZERO, &mut links)
        } else {
            let all = not_others(dir, &all, Some(Duration::ZERO));
            (alive(&tree).iter())
                .flat_map(|p| procs::descendants(&all, p.pid))
                .filter(|p| !shared(dir, p))
                .collect()
        };
        for p in more {
            if !(tree.iter()).any(|t: &Proc| (t.pid, t.start_us) == (p.pid, p.start_us)) {
                tree.push(p);
            }
        }
        if alive(&tree).is_empty() {
            break;
        }
        signal(&tree, true);
        wait(&tree, Duration::from_secs(1));
        if roots.is_some() {
            break;
        }
    }
    Some(alive(&tree))
}

/// Ends all of the session's as it's archived, its agent gone.
pub fn end_left(dir: &Path) -> io::Result<()> {
    let fold = crate::fold(dir, true)?.fold;
    match end(dir, &fold, None, || ()).unwrap_or_default().first() {
        Some(p) => Err(io::Error::other(format!("process {} didn't stop", p.pid))),
        None => Ok(()),
    }
}

fn alive(tree: &[Proc]) -> Vec<Proc> {
    (tree.iter())
        .filter_map(|p| procs::same(p.pid, p.start_us))
        .collect()
}

/// TERM (a stopped one also goes on, to act on it), or KILL; each to a process still the one it was.
fn signal(tree: &[Proc], kill: bool) {
    for p in alive(tree) {
        match kill {
            true => procs::kill_checked(p.pid, p.start_us),
            false => procs::term_checked(p.pid, p.start_us),
        }
    }
}

fn wait(tree: &[Proc], grace: Duration) {
    let until = Instant::now() + grace;
    while Instant::now() < until && !alive(tree).is_empty() {
        std::thread::sleep(Duration::from_millis(25));
    }
}

/// A session's throwaway files and test instances, its own folder's `tmp`: gone with it.
pub fn tmp(dir: &Path) -> PathBuf {
    crate::os::unindexed(dir, "tmp")
}

/// The link to `tmp` its agent's TMPDIR names, for the folder's own path has a space, which builds
/// break on, and is too long for a socket in it: agents made folders in /tmp instead. Its name is
/// the session's and its folder's, so another data folder's copy of it has its own.
fn link(dir: &Path) -> PathBuf {
    let hash = (dir.as_os_str().as_encoded_bytes().iter())
        // FNV-1a, so that two folders' don't meet.
        .fold(0xcbf2_9ce4_8422_2325_u64, |h, b| {
            (h ^ *b as u64).wrapping_mul(0x100_0000_01b3)
        });
    let name = dir.file_name().unwrap_or_default().to_string_lossy();
    roof().join(format!("{name}.{hash:016x}"))
}

#[cfg(unix)]
fn roof() -> PathBuf {
    PathBuf::from(format!("/tmp/brigadier-{}", unsafe { libc::getuid() }))
}

/// Never made: see `short`.
#[cfg(windows)]
fn roof() -> PathBuf {
    std::env::temp_dir().join("brigadier")
}

/// Makes `tmp` and the link to it, for an agent's TMPDIR; `tmp` itself where the links' folder isn't
/// the user's alone.
pub fn temp(dir: &Path) -> PathBuf {
    let tmp = tmp(dir);
    let _ = fs::create_dir_all(&tmp);
    short(dir, tmp)
}

/// shortcut: Windows' agents get `tmp` itself, with no short link to it; upgrade with a junction
/// if a build there breaks on the folder's path.
#[cfg(windows)]
fn short(_dir: &Path, tmp: PathBuf) -> PathBuf {
    tmp
}

#[cfg(unix)]
fn short(dir: &Path, tmp: PathBuf) -> PathBuf {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
    let (roof, link) = (roof(), link(dir));
    let _ = fs::DirBuilder::new().mode(0o700).create(&roof);
    let own = || {
        fs::symlink_metadata(&roof)
            .ok()
            .filter(|m| m.is_dir() && m.uid() == unsafe { libc::getuid() })
    };
    // The user's own, left open to others by another tool or an older build: theirs alone again,
    // else every socket under it falls back to a path too long to bind. /tmp's sticky bit keeps it
    // ours between the look and the chmod.
    if own().is_some_and(|m| m.mode() & 0o077 != 0) {
        let _ = fs::set_permissions(&roof, fs::Permissions::from_mode(0o700));
    }
    let mine = own().is_some_and(|m| m.mode() & 0o077 == 0);
    if !mine {
        return tmp;
    }
    if fs::read_link(&link).ok().as_ref() != Some(&tmp) {
        // Made beside it, then put in its place: what runs by the link never finds it gone.
        let mut fresh = link.clone().into_os_string();
        fresh.push(".new");
        let _ = fs::remove_file(&fresh);
        let made = std::os::unix::fs::symlink(&tmp, &fresh);
        if made.and_then(|()| fs::rename(&fresh, &link)).is_err() {
            return tmp;
        }
    }
    link
}

/// Both names of it, for what its agent may write.
pub fn temps(dir: &Path) -> Vec<String> {
    let mut all = vec![tmp(dir), temp(dir)];
    all.dedup();
    all.iter().map(|p| p.display().to_string()).collect()
}

/// The folders a session may write in beyond its own: its throwaway ones, its drawings', and the
/// folder a no-project worker's edits go to, its family's first session's (`writes`, proposed, C70).
pub fn writable(spec: &crate::Spec) -> Vec<String> {
    let mut all = temps(&spec.dir);
    // Agents hear nothing of drawings while they're off, their folder included.
    if crate::answer::enabled(&crate::data_of(spec)) {
        let drawings = crate::draw::dir(&spec.dir);
        let _ = fs::create_dir_all(&drawings);
        all.push(drawings.display().to_string());
    }
    all.extend(spec.opts.get("writes").cloned());
    all
}

/// Its throwaway files and the link to them go.
pub fn drop_temp(dir: &Path) -> io::Result<()> {
    let (tmp, link) = (tmp(dir), link(dir));
    if fs::read_link(&link).ok().as_ref() == Some(&tmp) {
        fs::remove_file(&link)?;
        // The last one's folder too.
        let _ = fs::remove_dir(roof());
    }
    match crate::os::remove_tree(&tmp) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}
