//! Windows app identity comes from the process image, through the hosted window for UWP.

use super::super::still::{self, blocked_name, check_path};
use super::super::{call, refuse};
use brigadier_frames::canonical;
use serde_json::{Value, json};
use std::ffi::{OsStr, c_void};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM};
use windows_sys::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
};
use windows_sys::Win32::System::Threading::{
    CREATE_NO_WINDOW, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, EnumWindows, GetClassNameW, GetForegroundWindow, GetWindowThreadProcessId,
    IsWindowVisible,
};

const UNKNOWN: &str = "I can't identify that Windows app: read the app again.";
const APP_FOLDER: &str = r"shell:AppsFolder\";

struct App {
    pub path: PathBuf,
    pub pid: i64,
    pub window: u64,
    name: String,
    app_pid: i32,
}

pub(in crate::computer::verbs) fn path_key(path: &Path) -> PathBuf {
    path.to_string_lossy().to_lowercase().into()
}

pub(in crate::computer::verbs) fn exe_name(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase()
}

fn process_path(pid: i32) -> Option<PathBuf> {
    super::app_of(pid.into()).ok()
}

fn owner(window: HWND) -> i32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(window, &mut pid) };
    pid as i32
}

pub(in crate::computer::verbs) fn foreground() -> (i64, u64) {
    let window = unsafe { GetForegroundWindow() };
    (owner(window).into(), window as u64)
}

fn class_is(window: HWND, class: &str) -> bool {
    let mut wide = [0u16; 64];
    let len = unsafe { GetClassNameW(window, wide.as_mut_ptr(), wide.len() as i32) };
    len > 0
        && wide[..len as usize]
            .iter()
            .copied()
            .eq(class.encode_utf16())
}

fn hosted_pid(pid: i32, window: HWND) -> Option<i32> {
    unsafe extern "system" fn child(window: HWND, param: LPARAM) -> i32 {
        // EnumChildWindows calls back synchronously, with the scan alive in its caller.
        let pair = unsafe { &mut *(param as *mut (i32, Option<i32>)) };
        let pid = owner(window);
        if pid != 0 && pid != pair.0 && class_is(window, "Windows.UI.Core.CoreWindow") {
            pair.1 = Some(pid);
            return 0;
        }
        1
    }
    if owner(window) != pid || !class_is(window, "ApplicationFrameWindow") {
        return None;
    }
    let mut scan = (pid, None);
    unsafe { EnumChildWindows(window, Some(child), (&mut scan as *mut _) as LPARAM) };
    scan.1
}

fn frames() -> Vec<(i32, u64, i32)> {
    unsafe extern "system" fn frame(window: HWND, param: LPARAM) -> i32 {
        if unsafe { IsWindowVisible(window) } != 0 && class_is(window, "ApplicationFrameWindow") {
            let pid = owner(window);
            if let Some(app) = hosted_pid(pid, window) {
                let frames = unsafe { &mut *(param as *mut Vec<(i32, u64, i32)>) };
                frames.push((pid, window as u64, app));
            }
        }
        1
    }
    let mut frames = Vec::new();
    unsafe { EnumWindows(Some(frame), (&mut frames as *mut _) as LPARAM) };
    frames
}

pub(in crate::computer::verbs) fn identity(
    pid: i64,
    window: u64,
) -> Result<(PathBuf, i32), &'static str> {
    let pid = i32::try_from(pid).map_err(|_| UNKNOWN)?;
    let path = process_path(pid).ok_or(UNKNOWN)?;
    if exe_name(&path) != "applicationframehost.exe" {
        if window != 0 && owner(window as HWND) != pid {
            return Err(UNKNOWN);
        }
        return Ok((path, pid));
    }
    let app_pid = hosted_pid(pid, window as HWND).ok_or(UNKNOWN)?;
    Ok((process_path(app_pid).ok_or(UNKNOWN)?, app_pid))
}

fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain([0]).collect()
}

// PE version strings remain tied to the binary even when its file is renamed.
pub(in crate::computer::verbs) fn version_name(path: &Path, key: &str) -> Option<String> {
    let file = wide(path.as_os_str());
    let size = unsafe { GetFileVersionInfoSizeW(file.as_ptr(), null_mut()) };
    if size == 0 {
        return None;
    }
    let mut data = vec![0u32; (size as usize).div_ceil(4)];
    if unsafe { GetFileVersionInfoW(file.as_ptr(), 0, size, data.as_mut_ptr().cast()) } == 0 {
        return None;
    }
    let field = |name: &str| -> Option<(*const c_void, u32)> {
        let name = wide(OsStr::new(name));
        let (mut value, mut len) = (null_mut(), 0);
        let ok =
            unsafe { VerQueryValueW(data.as_ptr().cast(), name.as_ptr(), &mut value, &mut len) };
        (ok != 0 && !value.is_null()).then_some((value, len))
    };
    let (languages, bytes) = field(r"\VarFileInfo\Translation")?;
    let words = unsafe { std::slice::from_raw_parts(languages.cast::<u16>(), bytes as usize / 2) };
    words.as_chunks::<2>().0.iter().find_map(|lang| {
        let key = format!(r"\StringFileInfo\{:04x}{:04x}\{key}", lang[0], lang[1]);
        let (value, len) = field(&key)?;
        let value = unsafe { std::slice::from_raw_parts(value.cast::<u16>(), len as usize) };
        let name = String::from_utf16_lossy(value)
            .trim_end_matches('\0')
            .trim()
            .to_string();
        (!name.is_empty()).then_some(name)
    })
}

fn aumid(entry: &Value) -> Option<&str> {
    let path = entry["launch_path"].as_str()?;
    let (prefix, id) = path.split_at_checked(APP_FOLDER.len())?;
    (prefix.eq_ignore_ascii_case(APP_FOLDER) && id.contains('!')).then_some(id)
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetApplicationUserModelId(process: HANDLE, len: *mut u32, id: *mut u16) -> u32;
}

fn process_aumid(pid: i32) -> Option<String> {
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid as u32) };
    if process.is_null() {
        return None;
    }
    let mut name = [0u16; 130];
    let mut len = name.len() as u32;
    let result = unsafe {
        let result = GetApplicationUserModelId(process, &mut len, name.as_mut_ptr());
        CloseHandle(process);
        result
    };
    (result == 0).then(|| String::from_utf16_lossy(&name[..len.saturating_sub(1) as usize]))
}

fn entries(data: &Path, here: &dyn Fn() -> bool) -> Result<Vec<Value>, Value> {
    let listed = call(data, "list_apps", json!({}), here)?;
    Ok(listed["apps"].as_array().cloned().unwrap_or_default())
}

fn exe_stem(path: &Path) -> String {
    path.file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

fn running(entries: &[Value]) -> Vec<App> {
    let named = |app: &Value| app["name"].as_str().unwrap_or("").to_string();
    let mut running: Vec<_> = entries
        .iter()
        .filter(|a| a["running"] == true)
        .filter_map(|a| {
            let pid = a["pid"].as_i64()?;
            let app_pid = i32::try_from(pid).ok()?;
            let path = process_path(app_pid)?;
            if exe_name(&path) == "applicationframehost.exe" {
                return None;
            }
            let registered = a["bundle_id"].as_str().and_then(|p| canonical(p).ok());
            let name = if registered.as_ref() != Some(&path) {
                version_name(&path, "FileDescription").unwrap_or_else(|| exe_stem(&path))
            } else {
                named(a)
            };
            Some(App {
                path,
                pid,
                window: 0,
                name,
                app_pid,
            })
        })
        .collect();
    running.extend(frames().into_iter().filter_map(|(pid, window, app_pid)| {
        let path = process_path(app_pid)?;
        let app_id = process_aumid(app_pid).unwrap_or_default();
        let name = entries
            .iter()
            .find(|a| aumid(a).is_some_and(|id| id.eq_ignore_ascii_case(&app_id)))
            .map(named)
            .or_else(|| version_name(&path, "FileDescription"))
            .unwrap_or_else(|| exe_stem(&path));
        Some(App {
            path,
            pid: pid.into(),
            window,
            name,
            app_pid,
        })
    }));
    running
}

pub(in crate::computer::verbs) fn apps(
    data: &Path,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    let (pid, window) = foreground();
    let mut names = std::collections::BTreeMap::new();
    for app in running(&entries(data, here)?) {
        if check_path(data, &app.path, Some(app.app_pid)).is_err() {
            continue;
        }
        let front = app.pid == pid && (app.window == 0 || app.window == window);
        names
            .entry(app.name)
            .and_modify(|shown| *shown |= front)
            .or_insert(front);
    }
    let lines: Vec<_> = names
        .into_iter()
        .map(|(name, front)| {
            if front {
                format!("{name} (front)")
            } else {
                name
            }
        })
        .collect();
    Ok(format!("Running apps:\n{}", lines.join("\n")))
}

fn matches_name(name: &str, path: &Path, wanted: &str) -> u8 {
    if name.eq_ignore_ascii_case(wanted)
        || exe_stem(path).eq_ignore_ascii_case(wanted)
        || exe_name(path).eq_ignore_ascii_case(wanted)
    {
        2
    } else {
        // Any word of it, as packaged apps are listed by their full names ("Windows Calculator").
        let (name, wanted) = (name.to_lowercase(), wanted.to_lowercase());
        u8::from(name.starts_with(&wanted) || name.contains(&format!(" {wanted}")))
    }
}

pub(in crate::computer::verbs) fn find(
    data: &Path,
    name: &str,
    here: &dyn Fn() -> bool,
) -> Result<(i64, String), Value> {
    let (front_pid, front_window) = foreground();
    // A pid names one app exactly.
    let fits = |a: &App| match name.trim().parse::<i64>() {
        Ok(p) => 3 * u8::from(a.pid == p),
        Err(_) => matches_name(&a.name, &a.path, name),
    };
    let mut all = running(&entries(data, here)?);
    all.sort_by_key(|a| {
        std::cmp::Reverse((
            fits(a),
            a.pid == front_pid && (a.window == 0 || a.window == front_window),
        ))
    });
    // One exe open twice, as test copies of Brigadier are: none is picked for the agent.
    let both = twins(&all, &fits);
    if let [first, _, ..] = both[..] {
        let pids = (both.iter().map(i64::to_string))
            .collect::<Vec<_>>()
            .join(", ");
        return Err(refuse(&format!(
            "{name} is open {} times, as pids {pids}: name one by its pid, as `brigadier computer read {first}`.",
            both.len()
        )));
    }
    let mut refused = None;
    for app in all.into_iter().filter(|a| fits(a) > 0) {
        if let Err(why) = check_path(data, &app.path, Some(app.app_pid)) {
            refused.get_or_insert(why);
            continue;
        }
        still::select(app.pid, app.path);
        return Ok((app.pid, app.name));
    }
    Err(refused.or_else(|| blocked_name(name)).map_or_else(
        || refuse(&format!("No running app is named {name}. `brigadier computer apps` lists them; `open` starts one.")),
        refuse,
    ))
}

/// The pids of the best fit's exe, each once, when it fits as well more than once.
fn twins(all: &[App], fits: &dyn Fn(&App) -> u8) -> Vec<i64> {
    let best = all.first().map_or(0, fits);
    let pids: std::collections::BTreeSet<i64> = (all.iter())
        .filter(|a| best > 0 && fits(a) == best && a.path == all[0].path)
        .map(|a| a.pid)
        .collect();
    pids.into_iter().collect()
}

fn powershell(script: &str, value: &OsStr) -> Option<PathBuf> {
    let exe = std::env::var_os("SystemRoot")
        .map(PathBuf::from)?
        .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let out = std::process::Command::new(exe)
        .creation_flags(CREATE_NO_WINDOW)
        .env("BRIGADIER_COMPUTER_APP", value)
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .output()
        .ok()?;
    let path = PathBuf::from(String::from_utf8_lossy(&out.stdout).trim());
    (out.status.success() && path.is_absolute()).then_some(path)
}

/// A packaged app's exe and its real AUMID: Cua lists some, Settings among them, as `…!App`, an
/// id the package doesn't have, so a package's only app stands in for it.
fn packaged_exe(id: &str) -> Option<(PathBuf, String)> {
    let script = r#"
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        $family, $id = $env:BRIGADIER_COMPUTER_APP.Split('!', 2)
        $pkg = Get-AppxPackage -Name ($family.Substring(0, $family.LastIndexOf('_'))) |
            Where-Object PackageFamilyName -EQ $family | Select-Object -First 1
        if ($pkg) {
            $apps = @((Get-AppxPackageManifest -Package $pkg.PackageFullName).Package.Applications.Application)
            $app = $apps | Where-Object Id -EQ $id | Select-Object -First 1
            if (-not $app -and $apps.Count -eq 1) { $app = $apps[0] }
            if ($app.Executable) { (Join-Path $pkg.InstallLocation $app.Executable) + '|' + $family + '!' + $app.Id }
        }"#;
    let out = powershell(script, OsStr::new(id))?;
    let (path, id) = out.to_str()?.rsplit_once('|')?;
    let path = PathBuf::from(path);
    Some((canonical(&path).unwrap_or(path), id.to_string()))
}

pub(in crate::computer::verbs) fn absolute_exe(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute() {
        return None;
    }
    let path = canonical(path).ok()?;
    let exe = if path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("lnk"))
    {
        let script = r#"
            [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
            (New-Object -ComObject WScript.Shell).CreateShortcut($env:BRIGADIER_COMPUTER_APP).TargetPath"#;
        canonical(powershell(script, path.as_os_str())?).ok()?
    } else {
        path
    };
    (exe.is_file()
        && exe
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe")))
    .then_some(exe)
}

pub(in crate::computer::verbs) struct Launch {
    pub path: PathBuf,
    pub launch_path: String,
    pub name: String,
}

pub(in crate::computer::verbs) fn launch(
    data: &Path,
    name: &str,
    here: &dyn Fn() -> bool,
) -> Result<Launch, Value> {
    let path = Path::new(name);
    if let Some(why) = blocked_name(name).filter(|_| !path.is_absolute()) {
        return Err(refuse(why));
    }
    let no = || {
        refuse(&format!(
            "I can't identify the executable for {name}. Give its full .exe path or ask the user to open it."
        ))
    };
    let from_path = |path: PathBuf| Launch {
        launch_path: format!("\"{}\"", path.display()),
        name: version_name(&path, "FileDescription").unwrap_or_else(|| exe_stem(&path)),
        path,
    };
    let launch = if path.is_absolute() {
        from_path(absolute_exe(path).ok_or_else(no)?)
    } else {
        let all = entries(data, here)?;
        let best = all
            .iter()
            .filter_map(|a| {
                let label = a["name"].as_str()?;
                let path = a["bundle_id"].as_str().unwrap_or("");
                let score = matches_name(label, Path::new(path), name);
                (score > 0).then_some((score, label, a))
            })
            .max_by_key(|(score, _, entry)| {
                (*score, aumid(entry).is_some(), entry["running"] == true)
            });
        // Use the no-activation ShellExecute route: Cua's explicit AUMID route activates.
        if let Some((_, label, entry)) = best {
            if let Some(id) = aumid(entry) {
                let (path, id) = packaged_exe(id).ok_or_else(no)?;
                Launch {
                    path,
                    launch_path: format!("{APP_FOLDER}{id}"),
                    name: label.into(),
                }
            } else {
                let target = entry["bundle_id"]
                    .as_str()
                    .and_then(|p| absolute_exe(Path::new(p)))
                    .or_else(|| {
                        entry["pid"]
                            .as_i64()
                            .and_then(|p| i32::try_from(p).ok())
                            .and_then(process_path)
                    });
                Launch {
                    name: label.into(),
                    ..from_path(target.ok_or_else(no)?)
                }
            }
        } else if ["explorer", "file explorer"]
            .iter()
            .any(|n| name.eq_ignore_ascii_case(n))
        {
            let root = std::env::var_os("SystemRoot")
                .map(PathBuf::from)
                .ok_or_else(no)?;
            from_path(absolute_exe(&root.join("explorer.exe")).ok_or_else(no)?)
        } else {
            let app = running(&all)
                .into_iter()
                .find(|a| matches_name(&a.name, &a.path, name) > 0);
            from_path(app.map(|a| a.path).ok_or_else(no)?)
        }
    };
    check_path(data, &launch.path, None).map_err(refuse)?;
    Ok(launch)
}

pub(in crate::computer::verbs) fn windows_for_launch(
    data: &Path,
    path: &Path,
    here: &dyn Fn() -> bool,
) -> Result<Vec<(i64, u64)>, Value> {
    let listed = call(data, "list_windows", json!({"on_screen_only": false}), here)?;
    Ok(listed["windows"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|w| {
            let (pid, window) = (w["pid"].as_i64()?, w["window_id"].as_u64()?);
            (w["layer"].as_i64().unwrap_or(0) == 0
                && identity(pid, window).is_ok_and(|(exe, _)| exe == path))
            .then_some((pid, window))
        })
        .collect())
}

#[cfg(test)]
#[path = "apps_windows_tests.rs"]
mod tests;
