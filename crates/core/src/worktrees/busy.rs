//! Who else works in a worktree an automatic free would remove: the user's own shell or
//! dev server, which the folder going breaks [D180].

use std::io;
use std::path::{Path, PathBuf};

/// Refuses, naming them, while a process `dir`'s session didn't start works in a worktree of `recs`'
/// records, the caller and its own ancestors aside: removing the folder under the user's shell or
/// dev server breaks it, and it isn't ours to end [D180]. One pass over every process; the
/// session's own, still ending, don't count.
pub fn in_use(dir: &Path, recs: &[&Path]) -> io::Result<()> {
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
    let own =
        crate::fold(dir, true).map_or(vec![], |f| crate::background::proven(dir, &f.fold, &all));
    let found: Vec<String> = (all.iter())
        .filter(|p| !mine.contains(&p.pid) && !own.iter().any(|o| o.pid == p.pid))
        .filter(|p| {
            procs::cwd(p.pid)
                .is_some_and(|c| tops.iter().any(|t| crate::os::path_starts_with(&c, t)))
        })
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
        "{} {is} still running in this worktree. Quit {it}, then try again.",
        found.join(", ")
    )))
}
