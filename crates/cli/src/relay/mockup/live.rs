//! The board's live pages, Brigadier's to make at start: a starter page per direction with an
//! address at once, and one dev server on the lead's own tree serving every direction from its own
//! folder of the fixtures folder, so no designer waits on a worktree or a cold server of its own.

use super::{cmd, gate, setup, talk};
use crate::sessions::servers;
use brigadier_core::board::{self, Board, Frame};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

/// The shared server's preview name, on the lead's session.
pub(super) const SERVER: &str = "mockups";
/// The server itself, the project's own Vite and config. It polls the folder it watches: the
/// Mac's file events can come 15 s late, and a page must change as its designer draws it.
/// A frame's edit reloads only its own page, never the other designers'. A build error is logged
/// on one line after `FAULT`, with its file: Vite's own log spreads it over several.
const VITE: &str = r#"import { relative } from "node:path"; import { createServer } from "vite"; const at = process.env.WATCHED; const s = await createServer({ server: { port: Number(process.env.PORT), strictPort: true, watch: { usePolling: true, interval: 300, ignored: (p) => !p.startsWith(at) && !at.startsWith(p) } } }); const hot = s.environments?.client.hot ?? s.ws; const send = hot.send.bind(hot); hot.send = (m, ...more) => { if (m?.type === "error") console.log(`[mockup error] ${relative(at, m.err.id ?? m.err.loc?.file ?? at)} ${m.err.message.replace(/\s+/g, " ")}`); const page = m?.type === "full-reload" && /^f\d+$/.exec(relative(at, m.triggeredBy ?? at).split("/")[0]); send(page ? { ...m, path: `/${relative(s.config.root, at)}/${page[0]}/index.html` } : m, ...more); }; await s.listen(); s.printUrls();"#;
/// Before a build error in the server's log.
const FAULT: &str = "[mockup error] ";
/// Each frame's folder as its last announced step found it: when its newest file was written.
static STAMPS: Mutex<BTreeMap<PathBuf, SystemTime>> = Mutex::new(BTreeMap::new());

/// When Play last had a session's page server up (`wake`).
static WOKEN: Mutex<BTreeMap<String, Instant>> = Mutex::new(BTreeMap::new());
/// How long a finished board's server stays up after that.
const AWAKE: Duration = Duration::from_secs(60 * 60);

/// A Vite app in the lead's tree: its root and its fixtures folder, which one server serves.
pub(super) struct Shared {
    root: PathBuf,
    fixtures: PathBuf,
    cwd: PathBuf,
    css: Option<String>,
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
    Some(Shared {
        root: app.root,
        fixtures,
        cwd,
        css,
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

/// A starter page: the direction's name and its planned sections as placeholders.
fn starter(name: &str, sections: &[String], css: Option<&str>) -> String {
    let link = css.map_or(String::new(), |c| {
        format!("<link rel=\"stylesheet\" href=\"{c}\">")
    });
    let body = match sections.is_empty() {
        true => "<p>Planning its sections…</p>".to_string(),
        false => (sections.iter())
            .map(|s| format!("<section><h2>{}</h2><p>Drawn next</p></section>", escape(s)))
            .collect(),
    };
    format!(
        "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{0}</title>{link}</head>\n<body><main><h1>{0}</h1>{body}</main></body></html>\n",
        escape(name)
    )
}

/// Each new direction's page and address now; the shared server comes up while its designer starts.
pub(super) fn open(data: &Path, owner: &str) {
    let shared = shared(data, owner);
    starters(&core::session_dir(data, owner), owner, shared.as_ref());
    if let Some(s) = shared {
        let (data, owner) = (data.to_path_buf(), owner.to_string());
        std::thread::spawn(move || serve(&data, &owner, s));
    }
}

/// Writes each new direction's starter: in the board's own folder, its address at once, and in the
/// fixtures where one server serves it. Each frame gets the board's copy as its address.
fn starters(dir: &Path, owner: &str, s: Option<&Shared>) {
    let Some(b) = board::read(dir) else {
        return;
    };
    let at = now_ms();
    let mut made = Vec::new();
    for f in (b.frames.iter()).filter(|f| f.kind == "direction" && f.url.is_empty()) {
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
            let page = starter(&f.name, &[], s.css.as_deref());
            let _ = fs::create_dir_all(&own).and_then(|_| fs::write(own.join("index.html"), page));
        }
        made.push(f.id.clone());
    }
    let _ = board::update(dir, |b| {
        for f in b.frames.iter_mut().filter(|f| made.contains(&f.id)) {
            (f.url, f.at) = (format!("mockup://{owner}/{}/page?{at}", f.id), at);
            let own = s.map(|s| folder(s, &f.id).join("index.html"));
            f.path = own.map(|p| p.to_string_lossy().into_owned());
        }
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
    let own = fixtures
        .as_ref()
        .map(|s| (folder(s, frame).join("index.html"), s.css.clone()));
    for (path, css) in [(base, None)].into_iter().chain(own) {
        let blank = starter(&f.name, &[], css.as_deref());
        let ours = fs::read_to_string(&path).is_ok_and(|t| t == blank);
        if ours {
            let _ = fs::write(&path, starter(&f.name, sections, css.as_deref()));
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

/// Err: the last step announced, or the sketch after the plan, left the page as it was.
pub(super) fn undrawn(dir: &Path, me: &str) -> Result<(), String> {
    let b = board::read(dir).ok_or(cmd::NONE)?;
    let (_, frame) = cmd::mine(&b, me)?;
    let f = b.frame(&frame).ok_or("Your frame is gone.")?;
    if changed(f) || f.of.is_none() || (f.step.is_none() && f.drawn > 0) {
        return Ok(());
    }
    Err(match &f.step {
        Some(step) => format!("Nothing on your page changed since you announced {step}. Draw it in its own edit first, then go on."),
        None => "Your page is still the placeholders. Sketch the whole screen on it first, in one quick edit: plain boxes and the real words, before you read any code.".into(),
    })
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
        url = (crate::preview::hold_on(dir, &[name.into()], None).ok())
            .and_then(|v| v["url"].as_str().map(String::from));
    }
    let url = url.ok_or("it didn't answer within a minute")?;
    let log = reply["log"].as_str().map(PathBuf::from);
    Ok((url.trim_end_matches('/').to_string(), log))
}

/// The builder's dev server, where Vite serves its app, started as its preview `web`: its fixtures
/// folder, out of git, else None. The Built frame shows only what the builder gives it, never the
/// server's root (an app that needs its shell draws a splash there); until then its line says
/// how far the build is.
pub(super) fn build(data: &Path, owner: &str, me: &str) -> Option<PathBuf> {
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
        let _ = board::update(&dir, |b| {
            let f = (b.frames.iter_mut().rev())
                .find(|f| f.kind == "built" && f.url.is_empty())
                .ok_or("")?;
            f.step = Some(line.into());
            if let Some(a) = b.agent_mut(&me) {
                a.line = line.into();
            }
            Ok(())
        });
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
    let watched = board::update(&dir, |b| {
        // A direction added later: the server, and its watch, were up already.
        let was = b.frames.iter().any(|f| f.url.starts_with(&base));
        for f in (b.frames.iter_mut())
            .filter(|f| f.kind == "direction" && f.url.starts_with("mockup://"))
        {
            let page = folder(&s, &f.id).join("index.html");
            if page.is_file() {
                f.url = format!("{base}/{}/{}/", setup::FOLDER, f.id);
                f.at = at;
            }
        }
        Ok(was)
    });
    if let (Some(log), Ok((_, false))) = (log, watched) {
        watch(data, &dir, owner, &log);
    }
}

/// While the board designs, a build error the server logs for a direction's page goes to its
/// frame and its designer at once.
pub(super) fn watch(data: &Path, dir: &Path, owner: &str, log: &Path) {
    let mut from = fs::metadata(log).map_or(0, |m| m.len());
    let marker = format!("{}/", setup::FOLDER);
    let started = board::read(dir).map(|b| b.started_at);
    // This board's, while it designs: a new board's start watches on its own.
    let on = |b: Board| {
        b.started_at == started.unwrap_or(0) && matches!(b.phase.as_str(), "designing" | "designed")
    };
    while board::read(dir).is_some_and(on) {
        std::thread::sleep(Duration::from_secs(1));
        let Ok(text) = fs::read(log) else {
            return;
        };
        let new =
            String::from_utf8_lossy(text.get(from as usize..).unwrap_or_default()).into_owned();
        from = text.len() as u64;
        let frame = |l: &str| Some(l.split(&marker).nth(1)?.split('/').next()?.to_string());
        let bad: BTreeMap<&str, &str> = (new.lines())
            .filter_map(|l| l.split_once(FAULT))
            .filter_map(|(_, why)| Some((why.split_once('/')?.0, why.trim())))
            .collect();
        for (frame, line) in &bad {
            broken(data, dir, frame, line);
        }
        // A broken page edited again: looked at, so its frame is live as soon as it's whole.
        let edited: BTreeSet<String> = (new.lines())
            .filter(|l| l.contains("page reload ") || l.contains("hmr update "))
            .filter_map(frame)
            .collect();
        for f in board::read(dir).into_iter().flat_map(|b| b.frames) {
            if f.error.is_some() && edited.contains(&f.id) && !bad.contains_key(f.id.as_str()) {
                check(data, owner, &f.id);
            }
        }
    }
}

/// Frame `frame`'s page has an error: its frame keeps its last good picture, and its designer hears
/// of it once.
pub(super) fn broken(data: &Path, dir: &Path, frame: &str, why: &str) {
    if let Some(who) = flag(dir, frame, why) {
        let words = format!(
            "Your page in frame {frame} has an error now: {why}\nFix it first, before the next section."
        );
        talk::steer(data, &[who], &words);
    }
}

/// Marks `frame`'s page broken, so the canvas keeps its last good picture: its designer, if newly.
pub(super) fn flag(dir: &Path, frame: &str, why: &str) -> Option<String> {
    let mut why = why.to_string();
    if why.len() > 400 {
        why.truncate(why.floor_char_boundary(400));
    }
    let told = board::update(dir, |b| {
        let f = b
            .frame_mut(frame)
            .filter(|f| f.error.as_deref() != Some(&why))
            .ok_or("")?;
        f.error = Some(why.clone());
        let who = talk::live_on(b, frame).ok_or("")?;
        if let Some(a) = b.agent_mut(&who) {
            a.line = "Fixing a page error".into();
        }
        Ok(who)
    });
    told.ok().map(|(_, who)| who)
}

/// Whether a capture's failure is the page's own, not the browser's.
fn page_fault(e: &str) -> bool {
    !e.starts_with("it could not be rendered") && !e.starts_with("no picture")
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
        let _ = board::update(dir, |b| {
            b.agent_mut(me).ok_or("")?.line = "Checking its page".into();
            Ok(())
        });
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
        let Some(f) = board::read(&dir).and_then(|b| b.frame(&frame).cloned()) else {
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
                let _ = board::update(&dir, |b| {
                    let f = b.frame_mut(&frame).ok_or("")?;
                    (f.shot, f.error) = (Some(shot), None);
                    Ok(())
                });
            }
            Err(e) if page_fault(&e) => broken(&data, &dir, &frame, &e),
            Err(_) => {}
        }
    });
}

/// Where frame `frame`'s page is kept as it was when last whole.
fn kept(dir: &Path, frame: &str) -> PathBuf {
    board::dir(dir).join("good").join(frame)
}

/// Frame `f`'s page whole (`done`): kept as it is, for a stop mid-change to put back.
pub(super) fn keep_page(dir: &Path, f: &Frame) {
    let Some(page) = f.path.as_deref().and_then(|p| Path::new(p).parent()) else {
        return;
    };
    let to = kept(dir, &f.id);
    let _ = fs::remove_dir_all(&to);
    if let Err(e) = copy(page, &to) {
        eprintln!("brigadierd: board page {}: {e}", f.id);
    }
}

/// The kept pages of frames gone from the board, or of every frame when it starts again.
pub(super) fn forget(dir: &Path, frame: Option<&str>) {
    let _ = fs::remove_dir_all(match frame {
        Some(f) => kept(dir, f),
        None => board::dir(dir).join("good"),
    });
}

/// Frames stopped mid-change: each page as it was when last whole, its picture taken again.
pub(super) fn put_back(data: &Path, owner: &str, frames: &[String]) {
    let dir = core::session_dir(data, owner);
    let Some(b) = board::read(&dir) else {
        return;
    };
    for f in frames.iter().filter_map(|id| b.frame(id)) {
        let (from, page) = (kept(&dir, &f.id), f.path.as_deref().map(Path::new));
        let Some(page) = page.and_then(Path::parent).filter(|_| from.is_dir()) else {
            continue;
        };
        // What the change added goes; the rest is written over.
        for e in fs::read_dir(page).into_iter().flatten().flatten() {
            if !from.join(e.file_name()).exists() {
                let p = e.path();
                let _ = fs::remove_dir_all(&p).or_else(|_| fs::remove_file(&p));
            }
        }
        if let Err(e) = copy(&from, page) {
            eprintln!("brigadierd: board page {}: {e}", f.id);
            continue;
        }
        check(data, owner, &f.id);
    }
}

fn copy(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for e in fs::read_dir(from)?.flatten() {
        let (src, dst) = (e.path(), to.join(e.file_name()));
        if e.file_type()?.is_dir() {
            copy(&src, &dst)?;
        } else {
            fs::copy(&src, &dst)?;
        }
    }
    Ok(())
}

/// Whether Play had session `id`'s page server up lately: its board done, it still isn't ended.
pub(crate) fn woken(id: &str) -> bool {
    let woken = WOKEN.lock().unwrap_or_else(|e| e.into_inner());
    woken.get(id).is_some_and(|at| at.elapsed() < AWAKE)
}

/// Play's frame live again: its page's server started where it no longer answers, a direction's as
/// the shared one, a Built frame's as its builder's own `web`, and every frame that was on the old
/// address moved to the new. One start of a server at a time (`preview::hold_on`): a second call
/// finds the first's. Err: why its page can't be had.
pub(super) fn wake(data: &Path, owner: &str, frame: &str) -> Result<(), String> {
    let dir = core::session_dir(data, owner);
    let b = board::read(&dir).ok_or(cmd::NONE)?;
    let f = b.frame(frame).ok_or("That frame is gone.")?;
    if f.url.is_empty() {
        return Err("This frame has no live page yet.".into());
    }
    // The board's own copy: no server to start.
    if f.url.starts_with("mockup://") {
        return Ok(());
    }
    let built = f.kind == "built";
    let who: &str = match built {
        true => &b.on(frame, "builder").ok_or("Its builder is gone.")?.id,
        false => owner,
    };
    // First, so what ends a finished worker's servers and frees its folder leaves them.
    (WOKEN.lock().unwrap_or_else(|e| e.into_inner())).insert(who.into(), Instant::now());
    let was = servers::origin(&f.url);
    if servers::answers(was) {
        return Ok(());
    }
    if !core::load(data, who).is_ok_and(|s| Path::new(&s.cwd).is_dir()) {
        return Err("The folder this page ran from is gone.".into());
    }
    let s = shared(data, who)
        .ok_or("This page isn't from a Vite app, so Brigadier can't start it again.")?;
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
    let (base, _) = up(&home, name, (&s.cwd, &s.root, watched))
        .map_err(|_| "This page's dev server didn't answer.")?;
    if base != was {
        let at = now_ms();
        board::update(&dir, |b| {
            for f in (b.frames.iter_mut()).filter(|f| servers::origin(&f.url) == was) {
                (f.url, f.at) = (format!("{base}{}", &f.url[was.len()..]), at);
            }
            Ok(())
        })?;
    }
    // A finished builder's servers are ended by its daemon's pass; the lead has none.
    if !built && b.phase == "shipped" {
        let owner = owner.to_string();
        std::thread::spawn(move || {
            while woken(&owner) {
                std::thread::sleep(Duration::from_secs(60));
            }
            if board::read(&dir).is_some_and(|b| b.phase == "shipped") {
                end(&dir);
            }
        });
    }
    Ok(())
}

/// Ends the shared server, the board done with it.
pub(super) fn end(dir: &Path) {
    let _ = crate::preview::hold_on(dir, &[SERVER.into(), "--stop".into()], None);
}

fn sh(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}
