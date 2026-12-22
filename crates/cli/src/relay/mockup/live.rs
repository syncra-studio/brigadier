//! The board's live pages, Brigadier's to make at start: a starter page per direction with an
//! address at once, and one dev server on the lead's own tree serving every direction from its own
//! folder of the fixtures folder, so no designer waits on a worktree or a cold server of its own.

use super::faults::{broken, flag, page_fault, watch};
use super::{cmd, files, gate, setup};
use crate::sessions::servers;
use brigadier_core::board::{self, Board, Frame};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

/// The shared server's preview name, on the lead's session.
pub(super) const SERVER: &str = "mockups";
/// The server itself, the project's own Vite and config. It polls the folder it watches: the
/// Mac's file events can come 15 s late, and a page must change as its designer draws it.
/// A frame's edit reloads only its own page, never the other designers'. A build error is logged
/// on one line after `faults::FAULT`, with its file: Vite's own log spreads it over several.
const VITE: &str = r#"import { relative } from "node:path"; import { createServer } from "vite"; const at = process.env.WATCHED; const s = await createServer({ server: { port: Number(process.env.PORT), strictPort: true, watch: { usePolling: true, interval: 300, ignored: (p) => !p.startsWith(at) && !at.startsWith(p) } } }); const mg = s.environments?.client?.moduleGraph ?? s.moduleGraph; s.middlewares.use((req, _res, next) => { const m = /^\/.*\/(f\d+)\/(?:index\.html)?(?:\?|$)/.exec(req.url ?? ""); if (m && mg) for (const mod of mg.idToModuleMap?.values() ?? []) if (mod.file?.startsWith(`${at}/${m[1]}/`)) mg.invalidateModule(mod); next(); }); const hot = s.environments?.client.hot ?? s.ws; const send = hot.send.bind(hot); hot.send = (m, ...more) => { if (m?.type === "error") console.log(`[mockup error] ${relative(at, m.err.id ?? m.err.loc?.file ?? at)} ${m.err.message.replace(/\s+/g, " ")}`); const page = m?.type === "full-reload" && /^f\d+$/.exec(relative(at, m.triggeredBy ?? at).split("/")[0]); send(page ? { ...m, path: `/${relative(s.config.root, at)}/${page[0]}/index.html` } : m, ...more); }; s.watcher.on("add", (file) => { const rel = relative(at, file); if (/^f\d+\/[^/]+\.(tsx?|jsx?|mjs|css)$/.test(rel) && !mg?.getModulesByFile(file)?.size) hot.send({ type: "full-reload", triggeredBy: file }); }); await s.listen(); s.printUrls();"#;
/// Each frame's folder as its last announced step found it: when its newest file was written.
static STAMPS: Mutex<BTreeMap<PathBuf, SystemTime>> = Mutex::new(BTreeMap::new());

/// When Play last had a session's page server up (`wake`).
static WOKEN: Mutex<BTreeMap<String, Instant>> = Mutex::new(BTreeMap::new());
/// How long a server stays up after that, and the shared one once every feature is built.
pub(crate) const AWAKE: Duration = Duration::from_secs(60 * 60);

/// A Vite app in the lead's tree: its root and its fixtures folder, which one server serves.
pub(super) struct Shared {
    root: PathBuf,
    fixtures: PathBuf,
    cwd: PathBuf,
    css: Option<String>,
    /// What its index.html sets on `<html>` and `<body>`.
    ground: [String; 2],
}

/// The lead's Vite app with its fixtures folder made, else None: its designers draw as before.
pub(super) fn shared(data: &Path, owner: &str) -> Option<Shared> {
    let spec = core::load(data, owner).ok()?;
    let cwd = PathBuf::from(&spec.cwd);
    let app = setup::app(&spec.dir, &cwd).filter(|a| a.kit.split(", ").any(|k| k == "vite"))?;
    let made = setup::make(&cwd, &app.root, Some(&app)).ok()?;
    let fixtures = PathBuf::from(made["fixtures"].as_str()?);
    // The theme each page links: the fixtures' own for Tailwind 4, else the app's CSS.
    let css = match made["css"].as_str() {
        Some(_) => Some("../mockup.css".into()),
        None => (app.css.as_ref())
            .and_then(|c| c.strip_prefix(&app.root).ok())
            .map(|c| format!("../../{}", c.to_string_lossy().replace('\\', "/"))),
    };
    let ground = setup::ground(&app.root);
    Some(Shared {
        root: app.root,
        fixtures,
        cwd,
        css,
        ground,
    })
}

/// The folder direction `frame` draws in.
pub(super) fn folder(s: &Shared, frame: &str) -> PathBuf {
    s.fixtures.join(frame)
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// A starter page: the direction's name and its planned sections as placeholders, on the app's own
/// ground where its server serves it.
fn starter(name: &str, sections: &[String], s: Option<&Shared>) -> String {
    let [html, ground] = s.map_or(Default::default(), |s| s.ground.clone());
    let link = s.and_then(|s| s.css.as_ref()).map_or(String::new(), |c| {
        format!("<link rel=\"stylesheet\" href=\"{c}\">")
    });
    let body = match sections.is_empty() {
        true => "<p>Planning its sections…</p>".to_string(),
        false => (sections.iter())
            .map(|s| format!("<section><h2>{}</h2><p>Drawn next</p></section>", escape(s)))
            .collect(),
    };
    format!(
        "<!doctype html>\n<html lang=\"en\"{html}><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{0}</title>{link}</head>\n<body{ground}><main><h1>{0}</h1>{body}</main></body></html>\n",
        escape(name)
    )
}

/// Each new direction's page and address now; the shared server comes up while its designer starts.
pub(super) fn open(data: &Path, owner: &str, frames: &[String]) {
    let shared = shared(data, owner);
    starters(&core::session_dir(data, owner), owner, shared.as_ref(), frames);
    if let Some(s) = shared {
        let (data, owner) = (data.to_path_buf(), owner.to_string());
        std::thread::spawn(move || serve(&data, &owner, s));
    }
}

/// Writes each started direction's starter: in the board's own folder, its address at once, and in
/// the fixtures where one server serves it. Unclaimed pending `ideas` slots stay empty till claimed.
fn starters(dir: &Path, owner: &str, s: Option<&Shared>, wanted: &[String]) {
    let Some(b) = board::read(dir) else {
        return;
    };
    let at = now_ms();
    let mut made = Vec::new();
    let frames = b.all().flat_map(|b| &b.frames);
    for f in frames.filter(|f| wanted.contains(&f.id) && f.kind == "direction" && f.url.is_empty()) {
        let to = board::dir(dir).join(&f.id);
        let page = starter(&f.name, &[], None);
        if fs::create_dir_all(&to)
            .and_then(|_| fs::write(to.join("page.html"), &page))
            .is_err()
        {
            continue;
        }
        if let Some(s) = s {
            let own = folder(s, &f.id);
            let page = starter(&f.name, &[], Some(s));
            let _ = fs::create_dir_all(&own).and_then(|_| fs::write(own.join("index.html"), page));
        }
        made.push(f.id.clone());
    }
    let _ = board::update(dir, |b| {
        b.each(|b| {
            for f in b.frames.iter_mut().filter(|f| made.contains(&f.id)) {
                (f.url, f.at) = (format!("mockup://{owner}/{}/page", f.id), at);
                let own = s.map(|s| folder(s, &f.id).join("index.html"));
                f.path = own.map(|p| p.to_string_lossy().into_owned());
            }
        });
        Ok(())
    });
}

/// The sections a designer planned, as placeholders on its pages still Brigadier's starters.
pub(super) fn planned(data: &Path, dir: &Path, b: &Board, frame: &str, sections: &[String]) {
    let Some(f) = b.frame(frame) else {
        return;
    };
    let base = board::dir(dir).join(frame).join("page.html");
    let fixtures = shared(data, &b.session);
    let own = (fixtures.as_ref()).map(|s| (folder(s, frame).join("index.html"), Some(s)));
    for (path, s) in [(base, None)].into_iter().chain(own) {
        let blank = starter(&f.name, &[], s);
        let ours = fs::read_to_string(&path).is_ok_and(|t| t == blank);
        if ours {
            let _ = fs::write(&path, starter(&f.name, sections, s));
        }
    }
    changed(f);
}

/// Whether frame `f`'s page changed since its last announced step, and stamps it as it is now.
/// Always, where its files aren't known here.
fn changed(f: &Frame) -> bool {
    let folder = f.path.as_deref().and_then(|p| Path::new(p).parent());
    let Some((folder, newest)) = folder.and_then(|d| Some((d, newest(d)?))) else {
        return true;
    };
    let mut stamps = STAMPS.lock().unwrap_or_else(|e| e.into_inner());
    stamps.insert(folder.into(), newest) != Some(newest)
}

/// The newest change in `folder`, its subfolders' too.
fn newest(folder: &Path) -> Option<SystemTime> {
    (fs::read_dir(folder).into_iter().flatten().flatten())
        .filter_map(|e| match e.file_type().ok()?.is_dir() {
            true => newest(&e.path()),
            false => e.metadata().ok()?.modified().ok(),
        })
        .max()
}

/// Syncs a drawing standalone `.html` frame from its remembered source file when edited on disk.
pub(super) fn sync(dir: &Path, owner: &str, frame: &str) {
    let drawing = board::read_on(dir, |b| b.has(frame))
        .and_then(|b| b.frame(frame).map(|f| f.state == "drawing"))
        .unwrap_or(false);
    if !drawing || !files::sync_source(&board::dir(dir).join(frame)) {
        return;
    }
    let at = now_ms();
    let _ = board::update_on(
        dir,
        |b| b.has(frame),
        |b| {
            let f = b
                .frame_mut(frame)
                .filter(|f| f.url.starts_with("mockup://"))
                .ok_or("")?;
            (f.url, f.at) = (format!("mockup://{owner}/{frame}/page"), at);
            Ok(())
        },
    );
}

/// Vite up as session `dir`'s preview `name`, polling `watched`: its address once it answers, and
/// its log.
fn up(
    dir: &Path,
    name: &str,
    (cwd, root, watched): (&Path, &Path, &Path),
) -> Result<(String, Option<PathBuf>), String> {
    // A new tree's packages are still being copied in.
    core::worktree_setup::copied(cwd, Duration::from_secs(120));
    // As Vite names its files: past any link in the way.
    let at = fs::canonicalize(watched).unwrap_or(watched.into());
    let line = format!(
        "cd {} && WATCHED={} exec node --input-type=module -e {}",
        sh(&root.to_string_lossy()),
        sh(&at.to_string_lossy()),
        sh(VITE)
    );
    let login = core::adapters::setup::login().path;
    let args = [name, "--", &line].map(String::from);
    let reply = crate::preview::hold_on(dir, &args, Some(&login))
        .inspect_err(|e| eprintln!("brigadierd: the board's server: {e}"))
        .map_err(|e| e.to_string())?;
    let until = Instant::now() + Duration::from_secs(60);
    let mut url = reply["url"].as_str().map(String::from);
    while url.is_none() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(300));
        let Ok(v) = crate::preview::hold_on(dir, &[name.into()], None) else {
            break;
        };
        if v["state"] == "not running" {
            return Err("its server exited before answering".into());
        }
        url = v["url"].as_str().map(String::from);
    }
    let url = url.ok_or("it didn't answer within a minute")?;
    let log = reply["log"].as_str().map(PathBuf::from);
    Ok((url.trim_end_matches('/').to_string(), log))
}

/// The builder's dev server, where Vite serves its app, started as its preview `web`: its fixtures
/// folder, out of git, else None. The Built frame shows only what the builder gives it, never the
/// server's root (an app that needs its shell draws a splash there); until then its line says
/// how far the build is. `feature`: the one it builds.
pub(super) fn build(data: &Path, owner: &str, me: &str, feature: u32) -> Option<PathBuf> {
    let spec = core::load(data, me).ok()?;
    let cwd = PathBuf::from(&spec.cwd);
    let app = setup::app(&spec.dir, &cwd).filter(|a| a.kit.split(", ").any(|k| k == "vite"))?;
    let made = setup::make(&cwd, &app.root, Some(&app)).ok()?;
    let fixtures = PathBuf::from(made["fixtures"].as_str()?);
    let (dir, mine, me) = (
        core::session_dir(data, owner),
        core::session_dir(data, me),
        me.to_string(),
    );
    let step = move |line: &str| {
        let _ = board::update_on(
            &dir,
            |b| b.id == feature,
            |b| {
                let f = (b.frames.iter_mut().rev())
                    // None once its feature was replaced while the server started.
                    .find(|f| b.id == feature && f.kind == "built" && f.url.is_empty())
                    .ok_or("")?;
                f.step = Some(line.into());
                if let Some(a) = b.agent_mut(&me) {
                    a.line = line.into();
                }
                Ok(())
            },
        );
    };
    step("Starting the app's dev server");
    std::thread::spawn(
        move || match up(&mine, "web", (&cwd, &app.root, &app.root)) {
            Ok(_) => step("Waiting for the screen it builds"),
            Err(_) => step("The app's dev server didn't start"),
        },
    );
    Some(fixtures)
}

/// Starts the shared server and, once it answers, points each frame still on its starter at its
/// own folder there. Runs on its own thread; the board goes on without it.
fn serve(data: &Path, owner: &str, s: Shared) {
    let dir = core::session_dir(data, owner);
    let (base, log) = match up(&dir, SERVER, (&s.cwd, &s.root, &s.fixtures)) {
        Ok(up) => up,
        Err(e) => return super::designers::unserved(data, owner, &e),
    };
    let at = now_ms();
    let served = board::update(&dir, |b| {
        b.each(|b| {
            for f in (b.frames.iter_mut())
                .filter(|f| f.kind == "direction" && f.url.starts_with("mockup://"))
            {
                let page = folder(&s, &f.id).join("index.html");
                if page.is_file() {
                    f.url = format!("{base}/{}/{}/", setup::FOLDER, f.id);
                    f.at = at;
                }
            }
        });
        Ok(())
    });
    if let (Some(log), Ok(_)) = (log, served) {
        watch(data, &dir, owner, &log);
    }
}

/// A designer's look at its own `frame`: its line says so from the start, a broken page is flagged.
pub(super) fn capture(
    dir: &Path,
    me: &str,
    frame: Option<&str>,
    url: &str,
    mobile: bool,
) -> Result<(Vec<u8>, Vec<String>), String> {
    if frame.is_some() {
        let _ = board::update_on(
            dir,
            |b| b.agent(me).is_some(),
            |b| {
                b.agent_mut(me).ok_or("")?.line = "Checking its page".into();
                Ok(())
            },
        );
    }
    let got = gate::capture(url, mobile);
    if let (Some(f), Err(e)) = (frame, &got)
        && page_fault(e)
    {
        flag(dir, f, e);
    }
    got
}

/// After each section, the page as its last edit left it: its picture kept as the frame's last good
/// one, or its error told at once. On its own thread.
pub(super) fn check(data: &Path, owner: &str, frame: &str) {
    let (data, owner, frame) = (data.to_path_buf(), owner.to_string(), frame.to_string());
    std::thread::spawn(move || {
        let dir = core::session_dir(&data, &owner);
        sync(&dir, &owner, &frame);
        let on = |b: &Board| b.has(&frame);
        let Some(f) = board::read_on(&dir, on).and_then(|b| b.frame(&frame).cloned()) else {
            return;
        };
        if f.url.is_empty() {
            return;
        }
        match gate::capture(&f.url, f.w < 600.0) {
            Ok((png, _)) => {
                let Ok((shot, _)) = cmd::keep(&dir, &owner, &frame, &png) else {
                    return;
                };
                let at = now_ms();
                let _ = board::update_on(&dir, on, |b| {
                    let f = b.frame_mut(&frame).ok_or("")?;
                    (f.shot, f.error, f.at) = (Some(shot), None, at);
                    Ok(())
                });
            }
            Err(e) if page_fault(&e) => broken(&data, &dir, &frame, &e),
            Err(_) => {}
        }
    });
}

/// Whether every feature is built and nothing on the board is at work: its live pages can go.
pub(super) fn done(b: &Board) -> bool {
    b.all().all(|b| {
        b.phase == "built"
            && !(b.agents.iter()).any(|a| matches!(a.state.as_str(), "working" | "waiting"))
            && !b.frames.iter().any(|f| f.state == "drawing")
    })
}

/// Whether Play had session `id`'s page server up lately: its board done, it still isn't ended.
pub(crate) fn woken(id: &str) -> bool {
    let woken = WOKEN.lock().unwrap_or_else(|e| e.into_inner());
    woken.get(id).is_some_and(|at| at.elapsed() < AWAKE)
}

fn mark_woken(id: &str) {
    WOKEN
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id.into(), Instant::now());
}

/// Moves every frame on `was` to `base` (when the port changed) and advances `at` so live views
/// reload; optionally backfills `server` for older boards woken from a preview record.
fn moved(dir: &Path, was: &str, base: &str, save: Option<&board::Server>) -> Result<(), String> {
    let at = now_ms();
    board::update(dir, |b| {
        b.each(|b| {
            for f in (b.frames.iter_mut()).filter(|f| servers::origin(&f.url) == was) {
                if base != was {
                    f.url = format!("{base}{}", &f.url[was.len()..]);
                }
                if f.server.is_none()
                    && let Some(s) = save
                {
                    f.server = Some(s.clone());
                }
                f.at = at.max(f.at + 1);
            }
        });
        Ok(())
    })?;
    Ok(())
}

/// Play's frame live again: its page's server started where it no longer answers — a remembered
/// plain preview, a Vite direction's shared server, or a Vite Built frame's `web` — and every
/// frame on the old address moved to the new. One start of a server at a time (`preview::hold_in`):
/// a second call finds the first's. Err: why its page can't be had.
pub(super) fn wake(data: &Path, owner: &str, frame: &str) -> Result<(), String> {
    let dir = core::session_dir(data, owner);
    let b = board::read_on(&dir, |b| b.has(frame)).ok_or(cmd::NONE)?;
    let f = b.frame(frame).ok_or("That frame is gone.")?;
    if f.url.is_empty() {
        return Err("This frame has no live page yet.".into());
    }
    // The board's own copy: no server to start.
    if f.url.starts_with("mockup://") {
        return Ok(());
    }
    let built = f.kind == "built";
    let who: &str = if let Some(s) = f.server.as_ref().filter(|s| super::plain::valid(data, owner, s)) {
        &s.session
    } else if built {
        &b.on(frame, "builder").ok_or("Its builder is gone.")?.id
    } else if f.path.is_none() {
        b.on(frame, "designer").map_or(owner, |a| a.id.as_str())
    } else {
        owner
    };
    // First, so what ends a finished worker's servers and frees its folder leaves them.
    mark_woken(who);
    if let Some(a) = b.on(frame, if built { "builder" } else { "designer" })
        && a.id != who
    {
        mark_woken(&a.id);
    }
    let was = servers::origin(&f.url);
    if servers::answers(was) {
        return Ok(());
    }
    if let Some(srv) = &f.server {
        let base = super::plain::start(data, owner, frame, srv)?;
        return moved(&dir, was, &base, None);
    }
    if let Some(s) = shared(data, who) {
        let path = gate::parts(&f.url).map_or("", |(.., path)| path);
        let file = path.split('?').next().unwrap_or("").trim_matches('/');
        if !built && !s.root.join(file).exists() {
            return Err("This page's files are gone.".into());
        }
        let (name, watched) = match built {
            true => ("web", &s.root),
            false => (SERVER, &s.fixtures),
        };
        let home = core::session_dir(data, who);
        let (base, log) = up(&home, name, (&s.cwd, &s.root, watched))
            .map_err(|_| "This page's dev server didn't answer.")?;
        moved(&dir, was, servers::origin(&base), None)?;
        // A finished builder's servers are ended by its daemon's pass; the lead's by its watch.
        if let Some(log) = log.filter(|_| !built) {
            let (data, owner) = (data.to_path_buf(), owner.to_string());
            std::thread::spawn(move || watch(&data, &dir, &owner, &log));
        }
        return Ok(());
    }
    // Older boards without `server`: fall back to a preview record still on disk for that port.
    if let Some(rec) = super::plain::from_record(data, owner, who, &f.url) {
        mark_woken(&rec.session);
        let base = super::plain::start(data, owner, frame, &rec)?;
        return moved(&dir, was, &base, Some(&rec));
    }
    if !core::load(data, who).is_ok_and(|s| Path::new(&s.cwd).is_dir()) {
        return Err("The folder this page ran from is gone.".into());
    }
    Err("Brigadier didn't start this page's server, so it can't start it again.".into())
}

/// Ends the shared server and any woken plain servers on the lead, the board done with them.
pub(super) fn end(dir: &Path) {
    let _ = crate::preview::hold_on(dir, &[SERVER.into(), "--stop".into()], None);
    super::plain::end_owned(dir);
}

fn sh(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}
