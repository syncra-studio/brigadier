//! The running apps by name, one line each, and an app's menus by path: what an agent names an app
//! or a menu item with [D922 D928].

#[cfg(not(windows))]
use super::Sess;
#[cfg(not(windows))]
use super::call;
#[cfg(not(windows))]
use super::diff::Control;
#[cfg(not(windows))]
use super::open::own;
#[cfg(not(windows))]
use super::open::{front, windows};
use super::{Words, refuse};
use brigadier_frames::procs;
use serde_json::Value;
#[cfg(not(windows))]
use serde_json::json;
use std::path::PathBuf;
#[cfg(not(windows))]
use std::path::{Component, Path};

#[cfg(windows)]
#[path = "apps_windows.rs"]
pub(super) mod windows_policy;
#[cfg(windows)]
pub(super) use windows_policy::{apps, find};

/// An app with no window: its menus, which work by pid.
#[cfg(not(windows))]
pub(super) fn menu_bar(data: &Path, s: &Sess, here: &dyn Fn() -> bool) -> Result<String, Value> {
    Ok(format!(
        "{} has no window open. Its menus work without one: brigadier computer menu \"File > New\".\n{}",
        s.app,
        menus(data, s, None, here)?.join("\n")
    ))
}

/// The app's menus, a line each; with `query`'s `a|b` words, only the items holding one, each as
/// the path `menu` takes.
#[cfg(not(windows))]
pub(super) fn menus(
    data: &Path,
    s: &Sess,
    query: Option<&str>,
    here: &dyn Fn() -> bool,
) -> Result<Vec<String>, Value> {
    let found = own(data, "menus", json!({"pid": s.pid}), here)?;
    let all = found["menus"].as_array().into_iter().flatten();
    if let Some(q) = query {
        let words: Vec<String> = (q.to_lowercase().split('|'))
            .map(|w| w.trim().to_string())
            .filter(|w| !w.is_empty())
            .collect();
        let words = &words;
        return Ok(all
            .flat_map(|m| {
                let menu = m["title"].as_str().unwrap_or("?").to_string();
                (m["items"].as_array().into_iter().flatten()).filter_map(move |i| {
                    let title = i["title"].as_str().unwrap_or("");
                    let low = title.to_lowercase();
                    (words.iter().any(|w| low.contains(w.as_str()))).then(|| {
                        format!(
                            "menu \"{menu} > {title}\" {}",
                            i["key"].as_str().unwrap_or("")
                        )
                    })
                })
            })
            .map(|l| l.trim_end().to_string())
            .collect());
    }
    Ok(all
        .map(|m| {
            let items: Vec<String> = (m["items"].as_array().into_iter().flatten())
                .take(30)
                .map(|i| {
                    let key = i["key"].as_str().unwrap_or("");
                    let title = i["title"].as_str().unwrap_or("");
                    if key.is_empty() {
                        title.to_string()
                    } else {
                        format!("{title} {key}")
                    }
                })
                .collect();
            format!(
                "{}: {}",
                m["title"].as_str().unwrap_or("?"),
                items.join(" · ")
            )
        })
        .collect())
}

#[cfg(not(windows))]
fn running(data: &Path, here: &dyn Fn() -> bool) -> Result<Vec<Value>, Value> {
    let found = call(data, "list_apps", json!({}), here)?;
    let mut all: Vec<Value> = (found["apps"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter())
    .filter(|a| a["running"] != false)
    .collect();
    // Cua lists no app without a bundle id (its read_app_plist needs one): such an app is listed by
    // its name while it has a window, as Cua lists a bundle outside the app folders [C113].
    let windows = call(data, "list_windows", json!({"on_screen_only": false}), here);
    let mut pids: Vec<i64> = (windows.ok().iter())
        .flat_map(|w| w["windows"].as_array().cloned().unwrap_or_default())
        .filter(|w| w["layer"].as_i64() == Some(0))
        .filter_map(|w| w["pid"].as_i64())
        .collect();
    pids.sort_unstable();
    pids.dedup();
    for pid in pids {
        if !all.iter().any(|a| a["pid"] == pid)
            && let Some(name) = unbundled(pid)
        {
            all.push(json!({"name": name, "pid": pid, "running": true}));
        }
    }
    Ok(all)
}

/// The name of the app `pid` runs from when its bundle has no id and isn't a background agent,
/// as Cua names apps: its display name, else its name, else its file's.
#[cfg(not(windows))]
fn unbundled(pid: i64) -> Option<String> {
    let app = app_of(pid).ok().filter(|a| is_app(a))?;
    let out = std::process::Command::new("/usr/bin/plutil")
        .args(["-convert", "json", "-o", "-"])
        .arg(app.join("Contents/Info.plist"))
        .output()
        .ok()
        .filter(|o| o.status.success())?;
    let info: Value = serde_json::from_slice(&out.stdout).ok()?;
    let on = |k: &str| info[k] == true || info[k] == "1" || info[k] == "YES";
    if !info["CFBundleIdentifier"].is_null() || on("LSUIElement") || on("LSBackgroundOnly") {
        return None;
    }
    let name = ["CFBundleDisplayName", "CFBundleName"]
        .iter()
        .find_map(|k| info[k].as_str().filter(|n| !n.trim().is_empty()))
        .map(str::to_string)
        .or_else(|| Some(app.file_stem()?.to_string_lossy().into_owned()))?;
    (!name.is_empty()).then_some(name)
}

/// What tells apart apps of one name: when each started ("Thu Dec  3 03:31:18 2026": its clock), and its path.
#[cfg(not(windows))]
fn twin(pid: i64) -> String {
    let ps = std::process::Command::new("/bin/ps")
        .args(["-o", "lstart=", "-p", &pid.to_string()])
        .output();
    let lstart = ps.map_or(String::new(), |o| String::from_utf8_lossy(&o.stdout).into());
    let started =
        (lstart.split_whitespace().nth(3)).map_or(String::new(), |t| format!(", started {t}"));
    let place = app_of(pid).map_or(String::new(), |a| format!(", {}", a.display()));
    started + &place
}

#[cfg(not(windows))]
pub(super) fn apps(data: &Path, here: &dyn Fn() -> bool) -> Result<String, Value> {
    let front = front(data, here);
    let all = running(data, here)?;
    let lines: Vec<&Value> = (all.iter())
        .filter(|a| {
            blocked(
                data,
                a["name"].as_str().unwrap_or(""),
                a["bundle_id"].as_str().unwrap_or(""),
                a["pid"].as_i64(),
            )
            .is_ok()
        })
        .collect();
    // Apps twice under one name carry their pid, which names one exactly.
    let name = |a: &Value| a["name"].as_str().unwrap_or("?").to_string();
    let once: Vec<String> = (lines.iter())
        .map(|a| {
            let twins = lines.iter().filter(|b| name(b) == name(a)).count() > 1;
            let pid = a["pid"].as_i64().unwrap_or(0);
            let twin = twins.then(|| format!(" (pid {pid}{})", twin(pid)));
            let front = if Some(pid) == front { " (front)" } else { "" };
            format!("{}{}{front}", name(a), twin.unwrap_or_default())
        })
        .collect();
    Ok(format!("Running apps:\n{}", once.join("\n")))
}

/// A running app by its name: exact first, else the one it starts.
#[cfg(not(windows))]
pub(super) fn find(
    data: &Path,
    name: &str,
    here: &dyn Fn() -> bool,
) -> Result<(i64, String), Value> {
    let all = running(data, here)?;
    // Two apps can share a name, as a headless Chrome for Testing beside a real one, or several
    // test copies of Brigadier.
    let of = |a: &&Value| a["name"].as_str().unwrap_or("").to_lowercase() == name.to_lowercase();
    // Of those it may use: a test copy beside the user's Brigadier is the test copy.
    let ok = |a: &&Value| {
        let (n, b) = (a["name"].as_str(), a["bundle_id"].as_str());
        blocked(data, n.unwrap_or(""), b.unwrap_or(""), a["pid"].as_i64()).is_ok()
    };
    // A pid names one app exactly.
    let pid = name.trim().parse::<i64>().ok();
    let mut twins: Vec<&Value> = match pid {
        Some(p) => all
            .iter()
            .filter(|a| a["pid"].as_i64() == Some(p))
            .collect(),
        None => all.iter().filter(of).filter(ok).collect(),
    };
    // The one on screen, as a headless one has windows too, off every screen.
    let shown: Vec<&Value> = (twins.iter().copied())
        .filter(|a| {
            twins.len() > 1
                && windows(data, a["pid"].as_i64().unwrap_or(0), here)
                    .is_ok_and(|w| w.iter().any(|w| w["is_on_screen"] == true))
        })
        .collect();
    if twins.len() > 1 && shown.len() == 1 {
        twins = shown;
    }
    // Twins on screen under one name, as several test copies of Brigadier: none is picked for the agent.
    if twins.len() > 1 {
        let list: Vec<String> = (twins.iter())
            .map(|a| {
                let p = a["pid"].as_i64().unwrap_or(0);
                let exe = std::process::Command::new("ps")
                    .args(["-ww", "-o", "comm=", "-p", &p.to_string()])
                    .output()
                    .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                    .unwrap_or_default();
                let titles: Vec<String> = (windows(data, p, here).unwrap_or_default().iter())
                    .filter_map(|w| w["title"].as_str().filter(|t| !t.is_empty()))
                    .map(|t| format!("\"{t}\""))
                    .collect();
                format!("pid {p}: {exe}; windows {}", titles.join(", "))
            })
            .collect();
        return Err(refuse(&format!(
            "{} running apps are named {name}: name one by its pid, as `brigadier computer read <pid>`.\n{}",
            twins.len(),
            list.join("\n")
        )));
    }
    let app = (twins.first().copied())
        .or_else(|| pid.is_none().then(|| named(&all, name)).flatten())
        .ok_or_else(|| match pid {
            Some(p) => refuse(&format!("No running app has pid {p}. `brigadier computer apps` lists them.")),
            None => refuse(&format!("No running app is named {name}. `brigadier computer apps` lists them; `open` starts one.")),
        })?;
    let found = app["name"].as_str().unwrap_or(name).to_string();
    let bundle = app["bundle_id"].as_str().unwrap_or("");
    blocked(data, &found, bundle, app["pid"].as_i64())?;
    Ok((app["pid"].as_i64().unwrap_or(0), found))
}

/// An app by its name in `list_apps`: exact first, else the one it starts.
#[cfg(not(windows))]
pub(super) fn named<'a>(all: &'a [Value], name: &str) -> Option<&'a Value> {
    let lower = name.to_lowercase();
    let of = |a: &&Value| a["name"].as_str().unwrap_or("").to_lowercase();
    (all.iter().find(|a| of(a) == lower)).or_else(|| all.iter().find(|a| of(a).starts_with(&lower)))
}

/// A menu's path from `menu "File > Save As…"`.
pub(super) fn menu_path(w: &Words) -> Result<Vec<String>, Value> {
    let path: Vec<String> = (w.rest.join(" ").split('>'))
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect();
    match path.len() {
        0 => Err(refuse(
            "Give the menu's path: brigadier computer menu \"File > Save As…\"",
        )),
        _ => Ok(path),
    }
}

/// Whether a menu or a click goes to the Apple menu or Services, past its app to others and the
/// Mac itself.
// shortcut: by their English names, as macOS gives accessibility; add others as they're met.
#[cfg(not(windows))]
pub(super) fn past_app(w: &Words, s: &Sess) -> bool {
    let past = |name: &str| name.trim().eq_ignore_ascii_case("services");
    let apple = |name: &str| name.trim().eq_ignore_ascii_case("apple");
    // A control or any it is in, up to the window: an open menu's items are rows of their own.
    let mut depth = usize::MAX;
    let mut up = |c: &&Control| {
        let parent = !c.reads.is_empty() && c.reads.len() < depth;
        depth = if parent { c.reads.len() } else { depth };
        parent
    };
    match w.verb {
        "menu" => menu_path(w)
            .is_ok_and(|p| (p.len() > 1 && apple(&p[0])) || p.iter().any(|name| past(name))),
        "click" => {
            let n = w.rest.first().map(|n| n.trim_matches(['[', ']']).parse());
            let at = s.controls.iter().position(|c| n == Some(Ok(c.n)));
            let at = s.controls.get(..at.map_or(0, |at| at + 1));
            (at.unwrap_or_default().iter().rev())
                .filter(|c| up(c))
                .any(|c| {
                    (c.role == "AXMenuBarItem" && apple(&c.name))
                        || (c.role.starts_with("AXMenu") && past(&c.name))
                })
        }
        // The Apple menu's own keys: Force Quit, Lock Screen, Log Out.
        "key" => {
            let mut keys: Vec<&str> = (w.rest.join("").split('+'))
                .map(|k| match k.trim().to_lowercase().as_str() {
                    "command" | "cmd" => "cmd",
                    "control" | "ctrl" => "ctrl",
                    "alt" | "option" => "option",
                    "shift" => "shift",
                    "q" => "q",
                    "escape" | "esc" => "escape",
                    _ => "",
                })
                .collect();
            keys.sort_unstable();
            [
                &["cmd", "escape", "option"][..],
                &["cmd", "ctrl", "q"],
                &["cmd", "q", "shift"],
                &["cmd", "option", "q", "shift"],
            ]
            .contains(&keys.as_slice())
        }
        _ => false,
    }
}

/// An app given by its path, as the path leads: a link or a renamed copy of a blocked app is
/// still that app [D903]. Without `pid`, the process it runs as, no Brigadier is a test copy.
#[cfg(not(windows))]
pub(super) fn blocked_path(data: &Path, path: &Path, pid: Option<i64>) -> Result<(), Value> {
    let real = brigadier_frames::canonical(path).unwrap_or(path.into());
    if !real
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("app"))
    {
        return Ok(());
    }
    let id = bundle_id(&real);
    blocked(
        data,
        &real.to_string_lossy(),
        id.as_deref().unwrap_or(""),
        pid,
    )
}

/// Brigadier itself, its Computer Use helper and the system's security prompts are closed at every
/// level [D903]. A Brigadier running as `pid` on a data folder of its own, a test copy, is an app
/// like any other: an agent can't approve its own asks there or read the user's sessions.
#[cfg(not(windows))]
pub(super) fn blocked(
    data: &Path,
    name: &str,
    bundle: &str,
    pid: Option<i64>,
) -> Result<(), Value> {
    // `open` takes an app's path too: …/Brigadier.app is Brigadier.
    let name = Path::new(name)
        .file_stem()
        .and_then(|n| n.to_str())
        .unwrap_or(name);
    if bundle == "sh.brigadier.computer-use" || name.eq_ignore_ascii_case("Brigadier Computer Use")
    {
        return Err(refuse("Brigadier Computer Use can't be used this way."));
    }
    let env = pid
        .and_then(|p| procs::args(i32::try_from(p).ok()?))
        .map(|a| a.1);
    if (bundle.starts_with("sh.brigadier.") || name.eq_ignore_ascii_case("Brigadier"))
        && !env.is_some_and(|env| test_copy(data, &env))
    {
        return Err(refuse(TEST_COPY));
    }
    if [
        "com.apple.SecurityAgent",
        "com.apple.LocalAuthentication.UIAgent",
        "com.apple.CoreAuthUI",
    ]
    .contains(&bundle)
    {
        return Err(refuse("That's a security prompt: ask the user."));
    }
    Ok(())
}

/// The bundle id an app's Info.plist gives.
#[cfg(not(windows))]
pub(super) fn bundle_id(app: &Path) -> Option<String> {
    let plist = app.join("Contents/Info.plist");
    let out = std::process::Command::new("/usr/bin/plutil")
        .args(["-extract", "CFBundleIdentifier", "raw", "-o", "-"])
        .arg(plist)
        .output();
    let out = out.ok().filter(|o| o.status.success())?;
    Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[cfg(not(windows))]
const TEST_COPY: &str = "The user's Brigadier can't be used this way: use `brigadier` commands for it. A test copy on a data folder of its own can be: start it with `BRIGADIER_DATA=<new folder> scripts/electron <Brigadier's repo>`, then `brigadier computer read Brigadier` (not `open`, which would start the user's own).";

/// Whether a process started with `env` runs on a data folder of its own: one BRIGADIER_DATA, a
/// whole path with no `.` or `..` (Electron drops `..` before a link is followed, the kernel
/// after), that is neither the daemon's folder nor the default one, by their real paths. Any doubt
/// is the user's own.
#[cfg(not(windows))]
fn test_copy(data: &Path, env: &[String]) -> bool {
    let set: Vec<&str> = (env.iter())
        .filter_map(|v| v.strip_prefix("BRIGADIER_DATA="))
        .collect();
    let [dir] = set[..] else { return false };
    let real = |p: &Path| brigadier_frames::canonical(p).ok();
    let Some(dir) = Some(Path::new(dir))
        .filter(|d| {
            (d.components()).all(|c| matches!(c, Component::RootDir | Component::Normal(_)))
        })
        .and_then(real)
    else {
        return false;
    };
    [data.to_path_buf(), brigadier_core::default_data_dir()]
        .iter()
        .all(|d| real(d).as_ref().unwrap_or(d) != &dir)
}

/// The app a process runs as: the innermost bundle its file is in, else the file.
pub(super) fn app_of(pid: i64) -> Result<PathBuf, Value> {
    let exe = i32::try_from(pid)
        .ok()
        .filter(|p| *p > 0)
        .and_then(procs::exe);
    let exe = exe.ok_or_else(|| refuse("That app isn't running any more: read it again."))?;
    let exe = brigadier_frames::canonical(&exe).unwrap_or(exe);
    #[cfg(windows)]
    {
        Ok(exe)
    }
    #[cfg(not(windows))]
    {
        let app = exe.ancestors().find(|p| is_app(p)).map(Path::to_path_buf);
        Ok(app.unwrap_or(exe))
    }
}

#[cfg(not(windows))]
pub(super) fn is_app(p: &Path) -> bool {
    p.extension().is_some_and(|e| e.eq_ignore_ascii_case("app"))
}

/// Before `open` starts an app or hands it something: the app's path to start, at Ask.
#[cfg(not(windows))]
pub(super) fn opening(
    data: &Path,
    me: &str,
    listed: Option<&Value>,
    target: Option<&str>,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Result<Option<PathBuf>, Value> {
    if !super::asks::level(data, me).0 {
        return Ok(None);
    }
    let pid = listed.and_then(|a| a["pid"].as_i64()).filter(|p| *p > 0);
    let path = listed.and_then(|a| a["launch_path"].as_str());
    let app = match (pid, path) {
        (Some(pid), _) => app_of(pid)?,
        (None, Some(p)) => brigadier_frames::canonical(p).unwrap_or(p.into()),
        _ => {
            return Err(refuse(
                "That app isn't in macOS's list of apps, so the user can't be asked about it: ask them to open it.",
            ));
        }
    };
    if let Some(t) = target {
        let file = Path::new(t);
        if t.to_lowercase().starts_with("file:") {
            return Err(refuse("Give a file by its path."));
        }
        if is_app(file) || brigadier_frames::canonical(file).is_ok_and(|f| is_app(&f)) {
            return Err(refuse(
                "An app is opened by its own name: brigadier computer open <app>.",
            ));
        }
    }
    super::asks::asked(data, me, &app, rows, here)?;
    Ok(Some(app))
}
