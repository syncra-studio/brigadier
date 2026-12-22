use super::{Preview, copy};
use brigadier_frames::procs;
use std::io;
use std::time::{Duration, Instant};

/// TERM, then this long before the KILL.
pub(super) const GRACE: Duration = Duration::from_secs(5);

/// Its group's members still alive, the leader the one it was if it's there, and what they started
/// in groups of their own: pnpm runs a script in one.
pub(super) fn group(p: &Preview) -> Vec<procs::Proc> {
    let all = procs::all();
    let mut members = procs::group(&all, p.pid, p.start_us);
    for m in members.clone() {
        for d in procs::descendants(&all, m.pid) {
            if !members.iter().any(|x| x.pid == d.pid) {
                members.push(d);
            }
        }
    }
    members
}

/// TERM to its group and those its members lead, the KILL after the grace, and back once all are
/// gone. The groups are taken first: a member whose parent ends is no longer its descendant.
pub(super) fn stop(p: &Preview) -> io::Result<()> {
    let mut groups = vec![(p.pid, p.start_us)];
    groups.extend(
        (group(p).into_iter()).filter_map(|m| (m.pgid == m.pid).then_some((m.pid, m.start_us))),
    );
    groups.sort();
    groups.dedup();
    let alive = || {
        let all = procs::all();
        (groups.iter()).any(|&(g, at)| !procs::group(&all, g, at).is_empty())
    };
    groups
        .iter()
        .for_each(|&(g, at)| _ = procs::term_group(g, at));
    let until = Instant::now() + GRACE;
    while alive() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(50));
    }
    groups
        .iter()
        .for_each(|&(g, at)| _ = procs::kill_group(g, at));
    let until = Instant::now() + Duration::from_secs(2);
    while alive() {
        if Instant::now() >= until {
            return Err(io::Error::other(format!("process {} didn't stop", p.pid)));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    copy::end_daemon(&p.log.with_extension("data"));
    Ok(())
}
