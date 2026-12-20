//! The board's live pages, Brigadier's to make at start: a starter page per direction with an
//! address at once, and one dev server on the lead's own tree serving every direction from its own
//! folder of the fixtures folder, so no designer waits on a worktree or a cold server of its own.

use super::{cmd, gate, setup, talk};
use brigadier_core::board::{self, Board};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// The shared server's preview name, on the lead's session.
const SERVER: &str = "mockups";
/// The first line of a page still Brigadier's starter.
const MARK: &str = "<!-- brigadier starter -->";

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
        "{MARK}\n<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{0}</title>{link}</head>\n<body><main><h1>{0}</h1>{body}</main></body></html>\n",
        escape(name)
    )
}

/// Writes each direction's starter: in the board's own folder, its address at once, and in the
/// fixtures where one server serves it. Each frame gets the board's copy as its address.
pub(super) fn starters(dir: &Path, owner: &str, s: Option<&Shared>) {
    let Some(b) = board::read(dir) else {
        return;
    };
    let at = now_ms();
    let mut made = Vec::new();
    for f in b.frames.iter().filter(|f| f.kind == "direction") {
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
        for f in b
            .frames
            .iter_mut()
            .filter(|f| made.contains(&f.id) && f.url.is_empty())
        {
            (f.url, f.at) = (format!("mockup://{owner}/{}/page?{at}", f.id), at);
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
        let ours = fs::read_to_string(&path).is_ok_and(|t| t.starts_with(MARK));
        if ours {
            let _ = fs::write(&path, starter(&f.name, sections, css.as_deref()));
        }
    }
}

/// Starts the shared server and, once it answers, points each frame still on its starter at its
/// own folder there. Runs on its own thread; the board goes on without it.
pub(super) fn serve(data: &Path, owner: &str, s: Shared) {
    let dir = core::session_dir(data, owner);
    // A new tree's packages are still being copied in.
    core::worktree_setup::copied(&s.cwd, Duration::from_secs(120));
    let bin = (s.root.ancestors())
        .take_while(|d| d.starts_with(&s.cwd))
        .map(|d| d.join("node_modules/.bin/vite"))
        .find(|b| b.is_file());
    let vite = bin.map_or("npx --no-install vite".into(), |b| sh(&b.to_string_lossy()));
    let line = format!(
        "cd {} && {vite} --port $PORT --strictPort",
        sh(&s.root.to_string_lossy())
    );
    let login = core::adapters::setup::login().path;
    let args = [SERVER, "--", &line].map(String::from);
    let reply = match crate::preview::hold_on(&dir, &args, Some(&login)) {
        Ok(v) => v,
        Err(e) => return eprintln!("brigadierd: the board's server: {e}"),
    };
    let until = Instant::now() + Duration::from_secs(60);
    let mut url = reply["url"].as_str().map(String::from);
    while url.is_none() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(300));
        url = (crate::preview::hold_on(&dir, &[SERVER.into()], None).ok())
            .and_then(|v| v["url"].as_str().map(String::from));
    }
    let Some(base) = url else {
        return eprintln!("brigadierd: the board's server didn't answer in time");
    };
    let base = base.trim_end_matches('/').to_string();
    let log = reply["log"].as_str().map(PathBuf::from);
    let at = now_ms();
    let _ = board::update(&dir, |b| {
        for f in (b.frames.iter_mut())
            .filter(|f| f.kind == "direction" && f.url.starts_with("mockup://"))
        {
            let page = folder(&s, &f.id).join("index.html");
            if page.is_file() {
                f.url = format!("{base}/{}/{}/", setup::FOLDER, f.id);
                (f.path, f.at) = (Some(page.to_string_lossy().into_owned()), at);
            }
        }
        Ok(())
    });
    if let Some(log) = log {
        watch(data, &dir, &log);
    }
}

/// While the board designs, a build error the server logs for a direction's page goes to its
/// frame and its designer at once.
fn watch(data: &Path, dir: &Path, log: &Path) {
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
        for line in new.lines().filter(|l| l.to_lowercase().contains("error")) {
            let frame = line.split(&marker).nth(1).and_then(|r| r.split('/').next());
            if let Some(frame) = frame {
                broken(data, dir, frame, line.trim());
            }
        }
    }
}

/// Frame `frame`'s page has an error: its frame keeps its last good picture, and its designer hears
/// of it once.
fn broken(data: &Path, dir: &Path, frame: &str, why: &str) {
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
    if let Ok((_, who)) = told {
        let words = format!(
            "Your page in frame {frame} has an error now: {why}\nFix it first, before the next section."
        );
        talk::steer(data, &[who], &words);
    }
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
            Err(e) if e.starts_with("the page is broken") => broken(&data, &dir, &frame, &e),
            Err(_) => {}
        }
    });
}

/// Ends the shared server, the board done with it.
pub(super) fn end(dir: &Path) {
    let _ = crate::preview::hold_on(dir, &[SERVER.into(), "--stop".into()], None);
}

fn sh(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}
