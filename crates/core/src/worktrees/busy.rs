//! Who else works in a worktree a session's archive or delete would remove: the user's own shell or
//! dev server, which the folder going breaks [D180].

use std::io;
use std::path::{Path, PathBuf};

/// Refuses, naming them, while a process `dir`'s session didn't start works in a worktree of `recs`'
/// records, the caller and its own ancestors aside: removing the folder under the user's shell or
/// dev server breaks it, and it isn't ours to end [D180]. One pass over every process; the
/// session's own, still ending, don't count, nor those of `hosts`, the folders of what its stop
/// ends too (its terminals and `!` commands), for a check before that stop. `verb`: what the user
/// tries again.
pub fn in_use(dir: &Path, recs: &[&Path], hosts: &[PathBuf], verb: &str) -> io::Result<()> {
    // shortcut: Windows tells no process's folder cheaply (`procs::cwd`): nothing is checked there.
    if cfg!(windows) {
        return Ok(());
    }
    // Its folder, and where a free cut short set it aside, which the next free removes.
    let tops: Vec<PathBuf> = (recs.iter())
        .filter_map(|rec| super::folder(rec))
        .flat_map(|f| [PathBuf::from(format!("{}~freeing", f.display())), f])
        .filter_map(|f| brigadier_frames::canonical(&f).ok())
        .collect();
    if tops.is_empty() {
        return Ok(());
    }
    use brigadier_frames::procs;
    let all = procs::all();
    let mut mine = vec![std::process::id() as i32];
    while let Some(up) =
        (all.iter()).find(|p| Some(&p.pid) == mine.last() && p.ppid > 1 && !mine.contains(&p.ppid))
    {
        mine.push(up.ppid);
    }
    let own: Vec<procs::Proc> = (std::iter::once(dir).chain(hosts.iter().map(PathBuf::as_path)))
        .flat_map(|d| {
            crate::fold(d, true).map_or(vec![], |f| crate::background::proven(d, &f.fold, &all))
        })
        .collect();
    let found: Vec<String> = (all.iter())
        .filter(|p| !mine.contains(&p.pid) && !own.iter().any(|o| o.pid == p.pid))
        .filter(|p| procs::cwd(p.pid).is_some_and(|c| tops.iter().any(|t| c.starts_with(t))))
        .map(|p| {
            let exe = procs::exe(p.pid).map(|e| e.display().to_string());
            let name = exe.as_deref().map_or("A process", procs::program_name);
            format!("{name} (pid {})", p.pid)
        })
        .collect();
    let (is, it) = match found.len() {
        0 => return Ok(()),
        1 => ("is", "it"),
        _ => ("are", "them"),
    };
    Err(io::Error::other(format!(
        "{} {is} still running in this worktree. Quit {it}, then {verb} again.",
        found.join(", ")
    )))
}
