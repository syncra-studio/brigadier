//! Windows' side of setup: the registry's environment, PowerShell, and PATHEXT finds.

use super::{LOGIN, Login};
use brigadier_frames::system::{long_paths, powershell};
use std::path::{Path, PathBuf};

/// PowerShell 7 where it's installed, else the Windows PowerShell every Windows has.
pub fn shell() -> String {
    (super::find("pwsh", &[]).map(|p| p.display().to_string())).unwrap_or_else(powershell)
}

/// The registry's environment again, as a new process would get it (an install may have changed
/// it): the machine's PATH then the user's, and this process's variables under the machine's, then
/// the user's.
pub fn refresh() -> Login {
    let (machine, user) = crate::os::registry_env("Path");
    let path = [machine, user]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(";");
    let mut vars: Vec<_> = std::env::vars_os()
        .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
        .filter(|(k, _)| !k.starts_with("BRIGADIER_"))
        .collect();
    for k in crate::os::registry_names() {
        let (machine, user) = crate::os::registry_env(&k);
        if let Some(v) = user.or(machine) {
            super::set_env(&mut vars, &k, &v);
        }
    }
    for (k, v) in long_paths() {
        super::set_env(&mut vars, &k, &v);
    }
    // The temp folders are this process's own: the registry's machine ones are the system's.
    for (k, v) in ["TEMP", "TMP"].map(|k| (k, std::env::var(k))) {
        v.into_iter().for_each(|v| super::set_env(&mut vars, k, &v));
    }
    vars.retain(|(k, v)| !super::own(k) && !v.is_empty());
    let mut login = Login {
        path: Some(path)
            .filter(|p| !p.is_empty())
            .unwrap_or_else(|| std::env::var("PATH").unwrap_or_default()),
        vars: vars.into_iter().collect(),
    };
    super::build::append_toolchains(&mut login.path);
    *LOGIN.lock().unwrap_or_else(|e| e.into_inner()) =
        Some((login.clone(), std::time::Instant::now()));
    login
}

/// `bin` in `dir`, as given or with one of PATHEXT's extensions. An npm `.cmd` shim is the
/// program it starts where that's an exe of the package's: Windows runs a `.cmd` through cmd, which
/// refuses an argument with a line break, as a prompt has.
pub(super) fn exe_in(dir: &Path, bin: &str) -> Option<PathBuf> {
    let found = brigadier_frames::procs::find(bin, Some(dir.to_str()?), "")?;
    let shim = found
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("cmd"));
    Some(match shim {
        true => shim_exe(&found, bin).unwrap_or(found),
        false => found,
    })
}

/// The exe an npm shim starts: its target itself, or the first `<bin>.exe` in the target's package.
/// shortcut: a package whose program is a script alone keeps its shim; resolve node plus the
/// script if one shows up.
fn shim_exe(shim: &Path, bin: &str) -> Option<PathBuf> {
    let text = std::fs::read_to_string(shim).ok()?;
    // The last: a script's shim names its `%dp0%\node.exe` first, the package's target after.
    let rel = text.rsplit('"').find_map(|w| w.strip_prefix(r"%dp0%\"))?;
    let target = shim.parent()?.join(rel);
    if target
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
    {
        return target.is_file().then_some(target);
    }
    // `node_modules\<package>`, or `\@scope\<package>`, the target's first folders.
    let parts: Vec<_> = std::path::Path::new(rel).components().collect();
    let depth = if rel.contains(r"\@") { 3 } else { 2 };
    let package = parts
        .iter()
        .take(depth)
        .fold(shim.parent()?.to_path_buf(), |p, c| p.join(c));
    let want = format!("{bin}.exe");
    let mut dirs = vec![(package, 0)];
    while let Some((dir, level)) = dirs.pop() {
        for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let (path, kind) = (e.path(), e.file_type().ok()?);
            if kind.is_file() && e.file_name().eq_ignore_ascii_case(&want) {
                return Some(path);
            }
            if kind.is_dir() && level < 5 {
                dirs.push((path, level + 1));
            }
        }
    }
    None
}

pub(super) fn is_exe(p: &Path) -> bool {
    p.is_file()
}
