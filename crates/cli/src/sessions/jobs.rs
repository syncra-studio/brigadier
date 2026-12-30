//! What a session's turns left running, stopped alone or with its worker's end [D105].

use crate::{control, owner, workers};
use brigadier_core::{self as core, fold, fold::Fold};
use brigadier_frames::{lock_held, procs, take_lock, wire};
use serde_json::{Value, json};
use std::fs::File;
use std::io;
use std::path::Path;
use std::time::{Duration, Instant};

/// Stops one process tree proven the session's; its agent hears first, through its CLI's own channel
/// or its adapter's note: else it reads an unexplained kill and may wake to start it again [D117].
/// One out of its agent's tree it doesn't follow. `copy`: a test copy's data folder, all of it.
pub(super) fn stop(
    data: &Path,
    spec: &core::Spec,
    f: &Fold,
    pid: i32,
    start: u64,
    copy: Option<&Path>,
) -> io::Result<Value> {
    if let Some(copy) = copy {
        return stop_copy(data, spec, f, copy);
    }
    // One already gone is stopped.
    if procs::same(pid, start).is_none() {
        return Ok(json!({"ok": true}));
    }
    let left = fold::live(f, fold::Owner::Alive, &spec.dir, &procs::all()).left;
    let job = (left.iter()).find(|j| (j.pid, j.start_us) == (pid, start));
    let tell = || tell(data, &spec.id, job, None);
    let why = match core::background::end(&spec.dir, f, Some(&[(pid, start)]), tell) {
        Some(alive) if alive.is_empty() => {
            fold::note_stop(&spec.dir, pid, start);
            return Ok(json!({"ok": true}));
        }
        Some(alive) => format!("process {} is still running.", alive[0].pid),
        None => "it's running, but isn't known to be this chat's.".into(),
    };
    Err(io::Error::other(why))
}

/// A test copy's every process the session's, by its data folder whatever its age, its row's jobs
/// and what runs under them, its app before its daemon and hosts so nothing is left to respawn one; again till
/// none is left, then once more after a just-started one would show.
fn stop_copy(data: &Path, spec: &core::Spec, f: &Fold, copy: &Path) -> io::Result<Value> {
    let left = fold::live(f, fold::Owner::Alive, &spec.dir, &procs::all()).left;
    let job = left.iter().find(|j| j.copy.as_deref() == Some(copy));
    tell(data, &spec.id, job, None);
    // A preview's copy: its launcher's group goes first, else what it starts later comes back.
    let previews = core::background::tmp(&spec.dir).join("previews");
    let of_preview =
        copy.parent().and_then(|p| p.canonicalize().ok()) == previews.canonicalize().ok();
    if let Some(name) = (copy.extension().is_some_and(|x| x == "data") && of_preview)
        .then(|| copy.file_stem())
        .flatten()
    {
        crate::preview::hold(&spec.dir, &[name.to_string_lossy().into(), "--stop".into()])?;
    }
    let settle = Duration::from_millis(fold::SETTLE_MS + 250);
    let mut swept = Instant::now();
    for _ in 0..6 {
        let all = procs::all();
        // Its row's jobs too: a launcher whose environment can't be read, as a system program's.
        let left = fold::live(f, fold::Owner::Alive, &spec.dir, &all).left;
        let row = left.iter().find(|j| j.copy.as_deref() == Some(copy));
        let roots = row.map_or(&[][..], |j| &j.roots[..]);
        // A preview's data folder is the session's own: what runs on it is the copy's, whoever
        // started it. Elsewhere only what is proven the session's goes.
        let mine = match of_preview {
            true => all.clone(),
            false => core::background::proven(&spec.dir, f, &all),
        };
        let ours = |p: &procs::Proc| roots.contains(&(p.pid, p.start_us)) || fold::in_copy(p, copy);
        let found = (mine.iter()).filter(|p| !p.zombie && ours(p));
        let mut tree: Vec<(i32, u64)> = vec![];
        for p in found.flat_map(|p| [*p].into_iter().chain(procs::descendants(&all, p.pid))) {
            if !tree.contains(&(p.pid, p.start_us)) {
                tree.push((p.pid, p.start_us));
            }
        }
        if tree.is_empty() && swept.elapsed() >= settle {
            job.inspect(|j| fold::note_stop(&spec.dir, j.pid, j.start_us));
            return Ok(json!({"ok": true}));
        }
        if tree.is_empty() {
            std::thread::sleep(settle - swept.elapsed());
            continue;
        }
        let (own, app): (Vec<_>, Vec<_>) =
            tree.iter().partition(|r| fold::brigadier(r.0).is_some());
        fold::end(&app, Duration::from_secs(3));
        fold::end(&own, Duration::from_secs(3));
        swept = Instant::now();
    }
    Err(io::Error::other("its processes kept starting again."))
}

/// Tells the live agent of those under it, through its CLI's own channel, and waits till it ends them;
/// `origin` the stop's own, else the user's.
fn tell<'a>(
    data: &Path,
    id: &str,
    jobs: impl IntoIterator<Item = &'a fold::Job>,
    origin: Option<&str>,
) {
    for job in jobs.into_iter().filter(|j| j.under) {
        let msg = json!({"kind": "stop_task", "task": job.task, "command": job.label});
        let req = json!({"cid": control::new_cid(), "control": msg, "origin": origin});
        let sent = control::deliver(data, id, req, false, |_| Ok(msg.clone()));
        let until = Instant::now() + Duration::from_secs(2);
        while job.task.is_some()
            && sent.as_ref().is_ok_and(|s| s["ok"] == true)
            && procs::same(job.pid, job.start_us).is_some()
            && Instant::now() < until
        {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

/// Ends what a worker whose turns are over, their results not held for it, left running, a mockup's
/// server too, but what it `leaves`. Those that couldn't be ended.
pub(crate) fn end(
    data: &Path,
    id: &str,
    leaves: impl Fn((i32, u64)) -> bool,
) -> io::Result<Vec<(i32, u64)>> {
    let dir = core::session_dir(data, id);
    if !dir.join("session.json").exists() {
        return Ok(vec![]);
    }
    // Read first: what a turn starts after it's judged over isn't in it.
    let all = procs::all();
    let f = core::fold(&dir, true)?.fold;
    let paused = workers::link(data, id).is_some_and(|l| l.paused);
    let cut = !f.turn.is_none();
    let works = match cut {
        true => owner::state(data, id) != fold::Owner::Dead,
        false => workers::busy(data, id),
    };
    if paused || works {
        return Ok(vec![]);
    }
    let mut left = fold::live(&f, owner::state(data, id), &dir, &all).left;
    left.retain(|j| !leaves((j.pid, j.start_us)));
    let roots: Vec<_> = left.iter().map(|j| (j.pid, j.start_us)).collect();
    // Only through a CLI's own channel, Brigadier's: its turns are over, and a note would start one.
    let own = left.iter().filter(|j| j.task.is_some());
    core::background::end(&dir, &f, Some(&roots), || {
        tell(data, id, own, Some("system"))
    });
    Ok((roots.into_iter())
        .filter(|r| procs::same(r.0, r.1).is_some())
        .collect())
}

/// The app's real Quit stops everything Brigadier started, as the user's Stop does: every turn and
/// worker, what turns left running, terminals and `!` commands, hosts and booted devices (D90, D91),
/// and last the daemon. Closing to the menu bar and an update's restart don't run it [D60].
/// From its start no turn begins and no daemon starts (`owner::quitting`): an app opened again
/// meanwhile gets its own once it's over.
/// Twice: a job too young to count yet (`fold::SETTLE_MS`) is looked for again once it counts.
pub(crate) fn quit(data: &Path) -> Value {
    let (_quitting, daemon, devices) = begin_quit(data);
    let live = |id: &str| {
        core::session::lifecycle(&core::session_dir(data, id))
            .0
            .is_none()
    };
    let ids: Vec<String> = core::ids(data).into_iter().filter(|id| live(id)).collect();
    let all = procs::all();
    // What their `!` commands report waits, as after a Stop, so none starts a turn [D58].
    let shells: Vec<(&String, Vec<String>)> = (ids.iter())
        .map(|id| (id, crate::tabs::terminal::shell::running(data, id)))
        .filter(|(id, c)| {
            !c.is_empty() && crate::queue::stopping(&core::session_dir(data, id), true).is_ok()
        })
        .collect();
    // Leads first: each one's workers end with it, as the user's Stop of them [D58].
    for id in ids.iter().filter(|id| workers::link(data, id).is_none()) {
        if let Err(e) = workers::end_all(data, id, "quit") {
            eprintln!("brigadier quit: session {id}'s workers: {e}");
        }
        if super::working(data, id, &all) {
            // Only a turn still open is the quit's to mark; background work alone leaves the last Stop as it was.
            let open =
                core::fold(&core::session_dir(data, id), true).is_ok_and(|f| f.fold.turn.is_some());
            match crate::queue::stop(data, id, "user", None) {
                // Stopped as by the user's Stop; this says it was the quit, so the app offers Resume when it opens again.
                Ok(_) if open => {
                    _ = owner::call(data, id, json!({"op": "note", "data": {"event": "quit"}}))
                }
                Ok(_) => {}
                Err(e) => eprintln!("brigadier quit: session {id}'s turn: {e}"),
            }
        }
    }
    for pass in 0..2 {
        if pass == 1 && !ids.is_empty() {
            std::thread::sleep(Duration::from_millis(fold::SETTLE_MS + 250));
        }
        for id in &ids {
            if pass == 0 {
                workers::skill::close_helpers(data, id);
            }
            if let Err(e) = end(data, id, |_| false) {
                eprintln!("brigadier quit: what session {id} left running: {e}");
            }
        }
    }
    // Then each host with its agent, what's left of its jobs and its terminals, as an archive's
    // stop; `quit`, so an idle one's thread and limit stay as they were.
    for id in &ids {
        if let Err(e) = super::stop(data, id, "quit") {
            eprintln!("brigadier quit: session {id}: {e}");
        }
    }
    for (id, cmds) in &shells {
        crate::tabs::terminal::shell::end_now(data, id, cmds);
        let _ = crate::queue::stopping(&core::session_dir(data, id), false);
        let _ = owner::release(data, id);
    }
    crate::tabs::terminal::stop_every(data);
    crate::setup::release_ended(data);
    devices_quit(data, devices);
    stop_daemon(data, daemon);
    crate::sim::end_clipboard_syncs(data);
    json!({"ok": true})
}

/// What `quit` would stop, for the app's Quit to ask first: chats and workers at work, and what
/// their turns and `!` commands left running.
pub(crate) fn quit_check(data: &Path) -> Value {
    let all = procs::all();
    let (mut chats, mut workers, mut background) = (0, 0, 0);
    for id in core::ids(data) {
        let dir = core::session_dir(data, &id);
        if core::session::lifecycle(&dir).0.is_some() {
            continue;
        }
        let Ok(f) = core::fold(&dir, true) else {
            continue;
        };
        let live = fold::live(&f.fold, owner::state(data, &id), &dir, &all);
        if core::session::busy(&f.fold, &live) {
            *if workers::link(data, &id).is_some() {
                &mut workers
            } else {
                &mut chats
            } += 1;
        }
        background += live.left.len() + crate::tabs::terminal::shell::running(data, &id).len();
    }
    json!({"chats": chats, "workers": workers, "background": background})
}

/// The quit's mark, once any earlier quit is over, and the running daemon it is to stop, with a
/// connection for its devices: taken first, as the daemon takes none while the mark is held.
fn begin_quit(data: &Path) -> (Option<File>, Option<(i32, u64)>, io::Result<wire::Conn>) {
    loop {
        if !owner::quitting(data) {
            let daemon = daemon(data);
            let devices = wire::connect_daemon(&data.join("daemon.sock"), Duration::from_secs(5));
            match take_lock(&data.join(owner::QUIT_LOCK)) {
                Ok(None) => {}
                // One that can't be marked still quits.
                mark => return (mark.ok().flatten(), daemon, devices),
            }
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// The pid and start of the daemon listening on the data folder's socket.
fn daemon(data: &Path) -> Option<(i32, u64)> {
    let stream = wire::connect_socket(&data.join("daemon.sock")).ok()?;
    if !wire::same_user(&stream).unwrap_or(false) {
        return None;
    }
    let pid = wire::peer_pid(&stream).ok().filter(|&pid| pid > 0)?;
    Some((pid, procs::info(pid).map_or(0, |p| p.start_us)))
}

/// The daemon ends its device work, recordings saved whole and the devices it booted shut down,
/// as only it knows what runs on them; with no daemon to ask, it's done here.
fn devices_quit(data: &Path, daemon: io::Result<wire::Conn>) {
    // Recordings pulled off emulators and devices shut down one by one: minutes at most.
    let asked = daemon.and_then(|mut c| {
        c.set_timeout(Some(Duration::from_secs(300)))?;
        c.call(&json!({"id": 1, "op": "sim_quit"}))
    });
    if !asked.is_ok_and(|r| r["ok"] == true) {
        crate::sim::quit(data);
    }
}

/// The data folder's daemon, as a newer build replaces it: TERM, then KILL once 2s pass with its
/// lock held. A packaged app's launchd job goes first: it starts a killed daemon again. `found` as
/// the quit began, else the one that was still starting then: none starts during a quit.
fn stop_daemon(data: &Path, found: Option<(i32, u64)>) {
    let found = found.or_else(|| daemon(data));
    // Answering or not: one that crashed may be waiting to start again.
    #[cfg(target_os = "macos")]
    {
        // The daemon's `install::label`, never read from the plist: a copied data folder holds another's.
        let job = owner::unit(data).replacen("brigadier-", "ai.brigadier.daemon.", 1);
        let job = format!("gui/{}/{job}", unsafe { libc::geteuid() });
        let _ = std::process::Command::new("/bin/launchctl")
            .args(["bootout", &job])
            .output();
    }
    let Some((pid, start)) = found else {
        return;
    };
    let lock = data.join("daemon.lock");
    let steps: &[bool] = if cfg!(windows) {
        &[true]
    } else {
        &[false, true]
    };
    for &kill in steps {
        match kill {
            true => procs::kill_checked(pid, start),
            false => procs::term_checked(pid, start),
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        while lock_held(&lock) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        if !lock_held(&lock) {
            return;
        }
    }
}
