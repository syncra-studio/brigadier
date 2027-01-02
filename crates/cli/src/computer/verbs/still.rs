//! The level and the yes once more, as a call leaves for an app [D31]: it may have waited since they
//! were checked, for the user to leave its app [D910], the helper or its cursor.

#[cfg(windows)]
use super::apps::windows_policy::{exe_name, identity, path_key, version_name};
#[cfg(not(windows))]
use super::asks::shut;
use super::asks::{allowed, level};
use super::refuse;
#[cfg(windows)]
use super::{Sess, Words};
#[cfg(windows)]
use brigadier_frames::{canonical, procs};
use serde_json::Value;
use std::cell::RefCell;
#[cfg(windows)]
use std::path::Component;
use std::path::{Path, PathBuf};

const CHANGED: &str = "What you may use changed meanwhile, so this wasn't sent: make the same call again, and the user is asked where they must be.";

/// The agent's call this thread serves, and whether it was past Ask when last checked.
struct Caller {
    data: PathBuf,
    me: String,
    past: bool,
    #[cfg(windows)]
    selected: Option<(i64, PathBuf)>,
}

thread_local! {
    static CALLER: RefCell<Option<Caller>> = const { RefCell::new(None) };
}

pub(super) fn begin(data: &Path, me: &str) {
    let (data, me) = (data.into(), me.into());
    let past = false;
    CALLER.set(Some(Caller {
        data,
        me,
        past,
        #[cfg(windows)]
        selected: None,
    }));
}

#[cfg(windows)]
pub(super) fn select(pid: i64, path: PathBuf) {
    CALLER.with_borrow_mut(|c| {
        if let Some(c) = c {
            c.selected = Some((pid, path));
        }
    });
}

#[cfg(windows)]
pub(super) fn selected(pid: i64) -> Option<PathBuf> {
    CALLER.with_borrow(|c| {
        c.as_ref()?
            .selected
            .as_ref()
            .filter(|(p, _)| *p == pid)
            .map(|(_, app)| app.clone())
    })
}

pub(super) fn checked(past: bool) {
    CALLER.with_borrow_mut(|c| {
        if let Some(c) = c {
            c.past = past;
        }
    });
}

/// Why a call with `args` doesn't go to its app now. One begun past Ask was never held to Ask's own
/// refusals, so a yes it finds isn't enough. A list of windows goes: it finds the app to ask about.
#[cfg(not(windows))]
pub(in crate::computer) fn closed(name: &str, args: &Value) -> Option<String> {
    let pid = args["pid"].as_i64().filter(|_| name != "list_windows")?;
    let no = CALLER.with_borrow(|c| {
        c.as_ref()
            .is_some_and(|c| shut(&c.data, &c.me, pid) || (c.past && level(&c.data, &c.me).0))
    });
    no.then(|| CHANGED.into())
}

#[cfg(windows)]
pub(super) const SYSTEM_KEYS: &str = "Windows reserves those keys for the system: ask the user.";

#[cfg(windows)]
pub(in crate::computer) fn closed(name: &str, args: &Value) -> Option<String> {
    if name == "hotkey"
        && blocked_keys(
            args["keys"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str),
        )
    {
        return Some(SYSTEM_KEYS.into());
    }
    CALLER.with_borrow(|c| {
        let c = c.as_ref()?;
        if name == "launch_app" {
            let Some((0, path)) = c.selected.as_ref() else {
                return Some(CHANGED.into());
            };
            let real = canonical(path).unwrap_or_else(|_| path.clone());
            if path != &real {
                return Some(CHANGED.into());
            }
            if let Err(why) = check_path(&c.data, &real, None) {
                return Some(why.into());
            }
            return start(&c.data, &c.me, (!c.past).then_some(path))
                .err()
                .and_then(|e| e["error"].as_str().map(String::from));
        }
        let pid = args["pid"]
            .as_i64()
            .filter(|_| !["list_windows", "restore"].contains(&name))?;
        let window = args["window_id"]
            .as_u64()
            .or_else(|| args["window"].as_u64())
            .unwrap_or(0);
        let app = match checked_app(&c.data, pid, window) {
            Ok(app) => app,
            Err(why) => return Some(why.into()),
        };
        if c.selected
            .as_ref()
            .is_some_and(|(p, chosen)| *p == pid && chosen != &app)
        {
            return Some(
                "That window belongs to a different Windows app: read it by name first.".into(),
            );
        }
        let asks = level(&c.data, &c.me).0;
        let chat = crate::workers::place(&c.data, &c.me).0;
        (asks && (c.past || !allowed(&c.data, &chat, &app))).then(|| CHANGED.into())
    })
}

/// Puts back what this call itself cleared, whatever changed since: the user's own text is at stake.
pub(super) fn undo<T>(f: impl FnOnce() -> T) -> T {
    let caller = CALLER.take();
    crate::computer::UNDOING.set(true);
    let done = f();
    crate::computer::UNDOING.set(false);
    CALLER.set(caller);
    done
}

/// Whether `open` may still start what it checked: the app asked about, or `None` past Ask.
pub(super) fn start(data: &Path, me: &str, asked: Option<&Path>) -> Result<(), Value> {
    let chat = crate::workers::place(data, me).0;
    match level(data, me).0 && !asked.is_some_and(|app| allowed(data, &chat, app)) {
        true => Err(refuse(CHANGED)),
        false => Ok(()),
    }
}

#[cfg(windows)]
fn in_dir(path: &Path, root: &Path) -> bool {
    let root = canonical(root).unwrap_or_else(|_| root.into());
    path_key(path).starts_with(path_key(&root))
}

#[cfg(windows)]
const BRIGADIER: &str = "The user's Brigadier can't be used this way: use `brigadier` commands for it. A running test copy can be used when BRIGADIER_DATA points to a separate data folder.";
#[cfg(windows)]
const HELPER: &str = "Brigadier Computer Use can't be used this way.";
#[cfg(windows)]
const SECURITY: &str = "That's a security prompt: ask the user.";
#[cfg(windows)]
const BRIGADIER_EXES: &[&str] = &[
    "brigadier.exe",
    "brigadier app.exe",
    "brigadierd.exe",
    "brigadier-host.exe",
];
#[cfg(windows)]
const HELPER_EXES: &[&str] = &[
    "brigadier-computer.exe",
    "cua-driver.exe",
    "cua-driver-uia.exe",
];
#[cfg(windows)]
const SECURITY_EXES: &[&str] = &[
    "consent.exe",
    "credentialuibroker.exe",
    "logonui.exe",
    "lockapp.exe",
];
#[cfg(windows)]
fn test_copy(data: &Path, pid: i32) -> bool {
    let Some((_, env)) = procs::args(pid) else {
        return false;
    };
    let dirs: Vec<_> = env
        .iter()
        .filter_map(|v| v.split_once('='))
        .filter(|(name, _)| name.eq_ignore_ascii_case("BRIGADIER_DATA"))
        .map(|(_, dir)| Path::new(dir))
        .collect();
    let [dir] = dirs[..] else { return false };
    if !dir.is_absolute() || dir.components().any(|c| matches!(c, Component::ParentDir)) {
        return false;
    }
    let Ok(dir) = canonical(dir) else {
        return false;
    };
    dir.is_dir()
        && [data, &brigadier_core::default_data_dir()]
            .iter()
            .all(|root| {
                path_key(&dir) != path_key(&canonical(root).unwrap_or_else(|_| (*root).into()))
            })
}

// Rust release binaries can lack a version resource. Compare renamed copies against our own
// installed files, only reading bytes when the file size matches a protected binary.
#[cfg(windows)]
fn copied_binary(data: &Path, path: &Path, names: &[&str]) -> bool {
    let Some(size) = path.metadata().ok().map(|m| m.len()) else {
        return false;
    };
    let mut original = None;
    names.iter().any(|name| {
        let other = data.join(name);
        other.metadata().is_ok_and(|m| m.len() == size)
            && original
                .get_or_insert_with(|| std::fs::read(path).ok())
                .as_ref()
                .is_some_and(|bytes| std::fs::read(other).is_ok_and(|b| &b == bytes))
    })
}

#[cfg(windows)]
pub(super) fn blocked_name(name: &str) -> Option<&'static str> {
    let name = Path::new(name).file_stem()?.to_str()?.to_lowercase();
    let exe = format!("{name}.exe");
    if SECURITY_EXES.contains(&exe.as_str()) {
        Some(SECURITY)
    } else if HELPER_EXES.contains(&exe.as_str()) || name == "brigadier computer use" {
        Some(HELPER)
    } else if BRIGADIER_EXES.contains(&exe.as_str()) {
        Some(BRIGADIER)
    } else {
        None
    }
}

#[cfg(windows)]
pub(super) fn check_path(data: &Path, path: &Path, pid: Option<i32>) -> Result<(), &'static str> {
    let name = exe_name(path);
    let original = version_name(path, "OriginalFilename")
        .unwrap_or_default()
        .to_lowercase();
    if [name.as_str(), original.as_str()]
        .iter()
        .any(|n| SECURITY_EXES.contains(n))
    {
        return Err(SECURITY);
    }
    let default = brigadier_core::default_data_dir();
    if [name.as_str(), original.as_str()]
        .iter()
        .any(|n| HELPER_EXES.contains(n))
        || [data, &default]
            .iter()
            .any(|dir| in_dir(path, &dir.join("computer")))
    {
        return Err(HELPER);
    }
    let installed = default.with_file_name(r"Programs\Brigadier");
    let beside = std::env::current_exe().ok();
    let is_brigadier = [name.as_str(), original.as_str()]
        .iter()
        .any(|n| BRIGADIER_EXES.contains(n))
        || version_name(path, "ProductName").is_some_and(|p| p.eq_ignore_ascii_case("Brigadier"))
        || in_dir(path, &installed)
        || [data, &default]
            .iter()
            .any(|dir| in_dir(path, &dir.join("bin")))
        || beside
            .as_deref()
            .and_then(Path::parent)
            .is_some_and(|dir| copied_binary(dir, path, BRIGADIER_EXES));
    if is_brigadier && !pid.is_some_and(|pid| test_copy(data, pid)) {
        return Err(BRIGADIER);
    }
    Ok(())
}

#[cfg(windows)]
pub(super) fn checked_app(data: &Path, pid: i64, window: u64) -> Result<PathBuf, &'static str> {
    let (path, app) = identity(pid, window)?;
    check_path(data, &path, Some(app))?;
    Ok(path)
}

#[cfg(windows)]
fn blocked_keys(keys: impl IntoIterator<Item = impl AsRef<str>>) -> bool {
    let mut keys: Vec<_> = keys
        .into_iter()
        .map(
            |key| match key.as_ref().trim().to_ascii_lowercase().as_str() {
                "win" | "windows" | "meta" | "super" | "lwin" | "rwin" => "win".into(),
                "ctrl" | "control" => "ctrl".into(),
                "del" | "delete" => "delete".into(),
                key => key.to_string(),
            },
        )
        .collect();
    keys.sort_unstable();
    matches!(&keys[..], [a, b] if a == "l" && b == "win" || a == "r" && b == "win")
        || matches!(&keys[..], [a, b, c] if a == "alt" && b == "ctrl" && c == "delete")
}

#[cfg(windows)]
pub(super) fn windows_app(data: &Path, me: &str, pid: i64) -> Result<PathBuf, &'static str> {
    if let Some(app) = selected(pid) {
        return Ok(app);
    }
    let window = super::lock(&super::SESSIONS)
        .get(me)
        .filter(|s| s.pid == pid)
        .map_or(0, |s| s.window);
    checked_app(data, pid, window)
}

#[cfg(windows)]
pub(super) fn check(
    data: &Path,
    me: &str,
    w: &Words,
    s: &Sess,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Result<(), Value> {
    if w.verb == "key" && blocked_keys(w.rest.join("").split('+')) {
        return Err(refuse(SYSTEM_KEYS));
    }
    if ["apps", "open"].contains(&w.verb) || (w.verb == "read" && !w.rest.is_empty()) || s.pid == 0
    {
        return Ok(());
    }
    let app = checked_app(data, s.pid, s.window).map_err(refuse)?;
    select(s.pid, app);
    super::asks::gate(data, me, s.pid, rows, here).map(drop)
}

#[cfg(windows)]
pub(super) fn opening(
    data: &Path,
    me: &str,
    app: &Path,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Result<Option<PathBuf>, Value> {
    if !level(data, me).0 {
        return Ok(None);
    }
    let asked = super::asks::asked(data, me, app, rows, here)?;
    Ok(asked.then(|| app.to_path_buf()))
}

#[cfg(windows)]
pub(super) fn matches_window(app: &Path, pid: i64, window: u64) -> bool {
    identity(pid, window).is_ok_and(|(path, _)| path == app)
}

#[cfg(windows)]
pub(super) fn open(
    data: &Path,
    me: &str,
    s: &mut Sess,
    w: &Words,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    use super::apps::windows_policy::{foreground, launch, windows_for_launch};
    use super::{call, sent};
    use serde_json::json;
    use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
    use std::time::{Duration, Instant};

    let (words, target) = match w.rest.split_last() {
        Some((last, words))
            if !words.is_empty() && (Path::new(last).is_absolute() || last.contains("://")) =>
        {
            (words, Some(*last))
        }
        _ => (w.rest.as_slice(), None),
    };
    let name = words.join(" ");
    if name.is_empty() {
        return Err(refuse("Name the app: brigadier computer open <app>."));
    }
    let app = launch(data, &name, here)?;
    let args = super::web::launch_args(data, &app, target)?;
    let asked = opening(data, me, &app.path, rows, here)?;
    let before = windows_for_launch(data, &app.path, here)?;
    let found = if let (None, Some(first)) = (target, before.first()) {
        *first
    } else {
        start(data, me, asked.as_deref())?;
        select(0, app.path.clone());
        checked(asked.is_none());
        let front = foreground();
        let done = AtomicBool::new(false);
        let took_front = AtomicBool::new(false);
        let found = std::thread::scope(|scope| {
            // Only observe the target. A user switching to another app is left in control.
            scope.spawn(|| {
                while !done.load(Relaxed) {
                    let now = foreground();
                    if now != front && now.0 != 0 && matches_window(&app.path, now.0, now.1) {
                        took_front.store(true, Relaxed);
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(16));
                }
            });
            let result = (|| {
                sent();
                let reply = call(data, "launch_app", args, here)?;
                let launched = Instant::now();
                let driver_window =
                    reply["windows"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .find_map(|w| {
                            let (pid, window) = (w["pid"].as_i64()?, w["window_id"].as_u64()?);
                            matches_window(&app.path, pid, window).then_some((pid, window))
                        });
                loop {
                    let windows = windows_for_launch(data, &app.path, here)?;
                    if let Some(window) = windows.iter().find(|w| !before.contains(w)) {
                        return Ok(*window);
                    }
                    if launched.elapsed() >= Duration::from_secs(3) {
                        return driver_window.or_else(|| windows.first().copied()).ok_or_else(|| {
                            refuse(&format!("Windows accepted the launch, but {} has no window I can find yet. Read it again once its window opens.", app.name))
                        });
                    }
                    if !here() || took_front.load(Relaxed) {
                        return Err(refuse("Stopped."));
                    }
                    std::thread::sleep(Duration::from_millis(200));
                }
            })();
            done.store(true, Relaxed);
            result
        });
        if took_front.load(Relaxed) {
            // Windows let the app take the front: it goes back to the window that had it, unless the
            // user has picked another window since.
            let now = foreground();
            let back = front.1 != 0
                && matches_window(&app.path, now.0, now.1)
                && super::open::own(
                    data,
                    "restore",
                    json!({"pid": front.0, "window": front.1}),
                    here,
                )
                .is_ok_and(|r| r["restored"] == true);
            let back = if back {
                ", and the window before it is back"
            } else {
                ""
            };
            return Err(refuse(&format!(
                "{} came to the foreground during launch{back}. Ask the user to open it.",
                app.name
            )));
        }
        found?
    };
    let (pid, window) = found;
    select(pid, checked_app(data, pid, window).map_err(refuse)?);
    super::asks::gate(data, me, pid, rows, here)?;
    *s = Sess {
        pid,
        window,
        app: app.name,
        ..Sess::default()
    };
    let body = super::window::read(data, me, s, w, here)?;
    let what = target.map_or(String::new(), |t| format!(" with {t}"));
    Ok(format!("Opened {}{what} in the background.\n{body}", s.app))
}
