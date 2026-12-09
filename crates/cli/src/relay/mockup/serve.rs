//! A mockup's dev server, which Brigadier runs itself through the preview hold, as its worker's
//! [mockup-rebuild D8, D16 flow 7, 18, 39]: started, its install first, while the worker reads;
//! its address told to the worker and kept in the record's `server`; one that stops is started
//! again while the mockup still draws or builds, and once built while its tab is open. It ends as
//! its worker's previews do (`left.rs`).

use super::*;
use crate::sessions::servers;
use brigadier_core::mockup::Server;
use std::collections::HashSet;

/// Its name among the worker's previews.
const NAME: &str = "mockup";
/// How long an install and a first start may take.
const FIRST: Duration = Duration::from_secs(600);
/// Workers whose server is being started now.
static STARTING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

/// How lead `lead`'s project serves itself: the package manager its lockfile names, its
/// package.json's dev script, and whether it has a setup script. None in a project Brigadier
/// doesn't trust, as its setup script isn't run there, or with no dev script: the worker serves it
/// as before. Never `start`, which is often a production server or the whole app.
// shortcut: only package.json projects, and a script pinned to one port serves one mockup at a
// time; read other kinds of project, or pass a port flag, when one needs it.
pub(super) fn how(data: &Path, lead: &str) -> Option<How> {
    let spec = core::load(data, lead).ok()?;
    let project = (core::projects::list(data).ok()?.into_iter())
        .find(|p| Some(&p.id) == spec.project.as_ref() && p.trusted == Some(true))?;
    let cwd = Path::new(&spec.cwd);
    let package: Value = serde_json::from_slice(&fs::read(cwd.join("package.json")).ok()?).ok()?;
    let script = package["scripts"]["dev"].is_string().then_some("dev")?;
    let locks = [
        ("pnpm-lock.yaml", "pnpm"),
        ("yarn.lock", "yarn"),
        ("bun.lock", "bun"),
        ("bun.lockb", "bun"),
    ];
    let pm = (locks.into_iter().find(|(f, _)| cwd.join(f).exists())).map_or("npm", |(_, pm)| pm);
    Some((pm, script, !project.setup.trim().is_empty()))
}

/// The package manager, the script, and whether the project's setup script runs first.
pub(super) type How = (&'static str, &'static str, bool);

/// Whether a mockup in this status still draws or builds, so its server is wanted.
fn draws(status: &Status) -> bool {
    matches!(
        status,
        Status::Starting
            | Status::Drawing { .. }
            | Status::Ready { .. }
            | Status::WaitingNotes { .. }
            | Status::Building { .. }
    )
}

/// Starts worker `wid`'s server in the background, once at a time.
/// Whether its server is wanted: while it draws or builds, and once built while its tab is open, so
/// B and the real screen are live again in a tab reopened later [mockup-rebuild D64].
fn wanted(data: &Path, wid: &str, m: &Mockup) -> bool {
    draws(&m.status)
        || (matches!(m.status, Status::Built { .. }) && crate::tabs::mockup_open(data, wid))
}

/// Pages on server `from` moved to `to`, a restart's new port: the record follows, no worker asked.
fn moved(m: &mut Mockup, from: &str, to: &str) {
    let (from, to) = (
        servers::origin(from).to_string(),
        servers::origin(to).to_string(),
    );
    let follow = |u: &mut String| {
        if let Some(rest) = (u.strip_prefix(&from)).filter(|r| r.is_empty() || r.starts_with('/')) {
            *u = format!("{to}{rest}");
        }
    };
    let pages = m.rounds.iter_mut().flat_map(|r| r.variants.iter_mut());
    pages.filter_map(|v| v.url.as_mut()).for_each(follow);
    m.real.iter_mut().for_each(follow);
    if let Status::Built { real: Some(u) } = &mut m.status {
        follow(u);
    }
}

pub(super) fn start(data: &Path, wid: &str, how: How) {
    if !STARTING.lock().unwrap().insert(wid.into()) {
        return;
    }
    let (data, wid) = (data.to_path_buf(), wid.to_string());
    std::thread::spawn(move || {
        let up = up(&data, &wid, how);
        STARTING.lock().unwrap().remove(&wid);
        settle(&data, &wid, up);
    });
}

/// The daemon's pass: a server that stopped reads not alive, and is started again while its
/// mockup still draws or builds, as is one whose start a daemon restart cut short; past that,
/// it's left to end with its worker's previews.
pub(super) fn watch(data: &Path, wid: &str, m: &mut Mockup) {
    if STARTING.lock().unwrap().contains(wid) {
        return;
    }
    let Some(s) = m.server.as_mut() else {
        return real(data, wid, m);
    };
    // With no address yet it never answered, however its preview runs: settle says when it does.
    if s.url.is_some() {
        s.alive = crate::preview::running(&core::session_dir(data, wid), NAME);
    }
    let dead = !s.alive;
    if dead
        && wanted(data, wid, m)
        && let Some(how) = how(data, &m.lead)
    {
        start(data, wid, how);
    }
}

/// Its address once it answers: the worktree made, the project's own setup done, its install,
/// then its script. Interrupted once its mockup no longer draws or builds: stopped or ended.
fn up(data: &Path, wid: &str, (pm, script, setup): How) -> io::Result<(String, String)> {
    let dir = core::session_dir(data, wid);
    let until = Instant::now() + FIRST;
    let wanted = || match state(data, wid).is_some_and(|m| wanted(data, wid, &m)) {
        true => Ok(()),
        false => Err(io::Error::from(io::ErrorKind::Interrupted)),
    };
    let wait = || {
        std::thread::sleep(Duration::from_secs(1));
        wanted()
    };
    // The project's setup script may install too: never two in one folder at once. Its end, not
    // its start, as it starts only once the worker's agent launches.
    let setting_up = || setup && !dir.join("setup.exit").exists();
    let cwd = loop {
        let cwd = core::load(data, wid).ok().map(|s| PathBuf::from(s.cwd));
        match cwd.filter(|c| c.join("package.json").exists() && !setting_up()) {
            Some(cwd) => break cwd,
            None if Instant::now() < until => wait()?,
            None => return Err(io::Error::other("its worktree wasn't ready")),
        }
    };
    let package: Value = serde_json::from_slice(&fs::read(cwd.join("package.json"))?)?;
    let needs = ["dependencies", "devDependencies"]
        .iter()
        .any(|k| package[k].as_object().is_some_and(|d| !d.is_empty()));
    let install = match needs && !cwd.join("node_modules").exists() {
        true => format!("{pm} install && "),
        false => String::new(),
    };
    let at = cwd.to_string_lossy().replace('\'', r"'\''");
    let command = format!("cd '{at}' && {install}{pm} run {script}");
    let mut args = vec![NAME, "--json", "--", &command];
    // The login shell's PATH, not the daemon's: its package manager may be only there.
    let login = core::adapters::setup::login().path;
    // Its install and build read the worktree's copied build output; still wanted after [D56].
    core::worktree_setup::copied(&cwd, Duration::from_secs(1800));
    wanted()?;
    loop {
        let reply = crate::preview::hold_on(
            &dir,
            &args.iter().map(|a| a.to_string()).collect::<Vec<_>>(),
            Some(&login),
        )?;
        if let Some(url) = reply["url"].as_str() {
            return Ok((url.into(), command));
        }
        if reply["state"] == "not running" {
            let log = reply["log"].as_str().unwrap_or("its log");
            return Err(io::Error::other(format!(
                "`{command}` stopped before it answered; see {log}"
            )));
        }
        if Instant::now() >= until {
            // Ended, so the worker's own `brigadier preview mockup` starts afresh, not this one.
            let stop = [NAME, "--stop", "--json"].map(String::from);
            let _ = crate::preview::hold(&dir, &stop);
            return Err(io::Error::other(format!(
                "`{command}` didn't answer in 10 minutes"
            )));
        }
        // Started: from now on only asked how it is, never started again here.
        args.truncate(2);
        wait()?;
    }
}

/// The record says how it went, and the worker hears its address, again only if it moved.
fn settle(data: &Path, wid: &str, up: io::Result<(String, String)>) {
    // Stopped or ended while it started: nothing to say, and its previews end with it (`left.rs`).
    if up
        .as_ref()
        .is_err_and(|e| e.kind() == io::ErrorKind::Interrupted)
    {
        return;
    }
    let was = {
        let _one = WRITING.lock().unwrap();
        let Some(mut m) = state(data, wid) else {
            return;
        };
        let was = m.server.as_ref().and_then(|s| s.url.clone());
        if let (Some(from), Ok((to, _))) = (&was, &up) {
            moved(&mut m, from, to);
        }
        m.server = up.as_ref().ok().map(|(url, _)| Server {
            url: Some(url.clone()),
            alive: true,
        });
        // A failed restart keeps the address it had, not alive.
        if up.is_err() && was.is_some() {
            m.server = Some(Server {
                url: was.clone(),
                alive: false,
            });
        }
        let _ = save(data, &mut m);
        // A built one's worker has nothing more to report on it.
        (was, !draws(&m.status), m.kind)
    };
    let (was, built, kind) = was;
    // A new direction's pages are its own files: the server is for the pick once wired in.
    let pages = match kind {
        record::Kind::App => "Report each variant's page on it with --url.",
        record::Kind::Direction => {
            "Draw the variants as --file pages, as your brief says: it serves the real screens once the pick is wired in."
        }
    };
    let at = brigadier_frames::log::now_ms();
    let text = match &up {
        Ok((url, _)) if was.as_ref() == Some(url) || built => return,
        Ok((url, command)) => format!(
            "Brigadier's dev server for this mockup answers at {url} (`{command}`). {pages} Never start, stop or restart a server yourself: Brigadier starts this one again if it stops."
        ),
        Err(e) if was.is_some() => {
            format!("Brigadier couldn't start this mockup's dev server again: {e}.")
        }
        Err(e) if kind == record::Kind::App => format!(
            "Brigadier's own start of the dev server failed: {e}. As your brief says, now serve the variants yourself with exactly `brigadier preview {NAME} -- '<the dev command>'` and report each page on it."
        ),
        // A new direction's pages need no server: it waits for the real screens.
        Err(e) => format!(
            "Brigadier's own start of the dev server failed: {e}. Your variants are --file pages and don't need it: go on drawing them as your brief says. Only once you wire the pick into the app, serve it yourself with exactly `brigadier preview {NAME} -- '<the dev command>'`."
        ),
    };
    check::tell(data, wid, &format!("mockup-server-{at}"), &text);
}

/// A one-file project's real screen, which its worker served itself: built, and its tab open again
/// once its previews ended, Brigadier serves the worktree as the worker's brief does [mockup-rebuild D64].
// shortcut: a static server of the worktree's root, as `subtab::built_lines` asks; keep the
// worker's own command if one is ever served from elsewhere.
fn real(data: &Path, wid: &str, m: &Mockup) {
    let (Some(url), Some(pick)) = (m.real.clone(), &m.pick) else {
        return;
    };
    if !matches!(m.status, Status::Built { .. })
        || !super::subtab::one_file(m, pick.round, &pick.letter)
        || !crate::tabs::mockup_open(data, wid)
        || crate::preview::serves(data, wid, &url)
        || !STARTING.lock().unwrap().insert(wid.into())
    {
        return;
    }
    let (data, wid) = (data.to_path_buf(), wid.to_string());
    std::thread::spawn(move || {
        let up = serve_real(&data, &wid);
        STARTING.lock().unwrap().remove(&wid);
        let to = match up {
            Ok(to) => to,
            Err(e) => return eprintln!("brigadierd: mockup {wid}'s real screen: {e}"),
        };
        let _one = WRITING.lock().unwrap();
        if let Some(mut m) = state(&data, &wid)
            && let Some(from) = m.real.clone()
        {
            moved(&mut m, &from, &to);
            let _ = save(&data, &mut m);
        }
    });
}

/// The address of preview `real` on worker `wid`'s worktree, once it answers.
fn serve_real(data: &Path, wid: &str) -> io::Result<String> {
    let dir = core::session_dir(data, wid);
    let at = core::load(data, wid)?.cwd.replace('\'', r"'\''");
    let command = format!("cd '{at}' && python3 -m http.server \"$PORT\" --bind 127.0.0.1");
    let mut args = vec!["real", "--json", "--", &command];
    let login = core::adapters::setup::login().path;
    let until = Instant::now() + Duration::from_secs(30);
    loop {
        let reply = crate::preview::hold_on(
            &dir,
            &args.iter().map(|a| a.to_string()).collect::<Vec<_>>(),
            Some(&login),
        )?;
        if let Some(url) = reply["url"].as_str() {
            return Ok(url.into());
        }
        if reply["state"] == "not running" || Instant::now() >= until {
            return Err(io::Error::other(format!("`{command}` didn't answer")));
        }
        args.truncate(2);
        std::thread::sleep(Duration::from_secs(1));
    }
}
