//! Windows' side: its own PowerShell, and what its programs expect to find.

/// Windows PowerShell, by its system folder.
pub fn powershell() -> String {
    let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    format!(r"{system}\System32\WindowsPowerShell\v1.0\powershell.exe")
}

/// What every Windows program expects to find, from this process's own environment: a child
/// started without them misses its profile, its temp folder and its system's own folders.
pub fn system_env() -> Vec<(String, String)> {
    const KEPT: [&str; 25] = [
        "SystemRoot",
        "SystemDrive",
        "windir",
        "ComSpec",
        "PATHEXT",
        "USERPROFILE",
        "HOMEDRIVE",
        "HOMEPATH",
        "APPDATA",
        "LOCALAPPDATA",
        "ProgramData",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramW6432",
        "CommonProgramFiles",
        "CommonProgramFiles(x86)",
        "USERNAME",
        "USERDOMAIN",
        "COMPUTERNAME",
        "TEMP",
        "TMP",
        "OS",
        "PROCESSOR_ARCHITECTURE",
        "NUMBER_OF_PROCESSORS",
        "PSModulePath",
    ];
    let kept = KEPT
        .iter()
        .filter_map(|k| Some((k.to_string(), std::env::var(k).ok()?)));
    kept.chain(long_paths()).collect()
}

/// Git's paths past 260 characters, as a worktree under `sessions/` soon has: `core.longpaths`
/// through Git's own variables, or those already set (the user's, or ours at start) as they are.
pub fn long_paths() -> Vec<(String, String)> {
    if std::env::var_os("GIT_CONFIG_COUNT").is_some() {
        let git = |k: &str| {
            ["COUNT", "KEY_", "VALUE_"]
                .iter()
                .any(|p| k.starts_with(&format!("GIT_CONFIG_{p}")))
        };
        return std::env::vars().filter(|(k, _)| git(k)).collect();
    }
    let vars = [
        ("GIT_CONFIG_COUNT", "1"),
        ("GIT_CONFIG_KEY_0", "core.longpaths"),
        ("GIT_CONFIG_VALUE_0", "true"),
    ];
    vars.map(|(k, v)| (k.to_string(), v.to_string())).to_vec()
}
