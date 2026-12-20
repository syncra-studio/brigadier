//! What builds look for: the toolchain folders, Settings › Simulators' JDK and the standard Android SDK.

use std::path::{Path, PathBuf};

/// User build and toolchain variables preserved from the login shell (`setup::refresh`).
pub(super) const WANTED: &[&str] = &[
    "JAVA_HOME",
    "CARGO_BUILD_JOBS",
    "RAYON_NUM_THREADS",
    "RUSTC_WRAPPER",
    "CARGO_BUILD_RUSTC_WRAPPER",
];

/// Where Android Studio and Settings › Simulators' Install put the Android SDK.
pub fn android_standard() -> Option<PathBuf> {
    let home = std::env::home_dir()?;
    Some(if cfg!(target_os = "macos") {
        home.join("Library/Android/sdk")
    } else if cfg!(windows) {
        PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join(r"Android\Sdk")
    } else {
        home.join("Android/Sdk")
    })
}

/// The JDK Settings › Simulators put in `<data>/jdk/` when none was found: its home.
pub fn jdk_home(data: &Path) -> Option<PathBuf> {
    let java = if cfg!(windows) { "java.exe" } else { "java" };
    let jdk = data.join("jdk");
    [jdk.join("Contents/Home"), jdk]
        .into_iter()
        .find(|h| h.join("bin").join(java).is_file())
}

/// Adds the standard toolchain folders that exist and `path` lacks, after the user's own: a login
/// shell that skips them, or timed out, still finds cargo and Homebrew's tools.
pub(super) fn append_toolchains(path: &mut String) {
    let home = std::env::home_dir().unwrap_or_default();
    #[cfg(unix)]
    let (sep, dirs) = (
        ':',
        [
            home.join(".cargo/bin"),
            home.join(".local/bin"),
            "/opt/homebrew/bin".into(),
            "/opt/homebrew/sbin".into(),
            "/usr/local/bin".into(),
        ],
    );
    #[cfg(windows)]
    let (sep, dirs) = (';', [home.join(r".cargo\bin")]);
    for dir in dirs {
        let has = std::env::split_paths(path.as_str()).any(|p| match cfg!(windows) {
            true => p.as_os_str().eq_ignore_ascii_case(&dir),
            false => p == dir,
        });
        if has || !dir.is_absolute() || !dir.is_dir() {
            continue;
        }
        if !path.is_empty() {
            path.push(sep);
        }
        path.push_str(&dir.to_string_lossy());
    }
}

/// What a Gradle build looks for, so builds from agents and terminals find Brigadier's JDK, and the
/// standard SDK when nothing names another. A user's own shell files, sourced after, still win.
pub(super) fn env(data: &Path) -> Vec<(String, String)> {
    let mut env = vec![];
    if let Some(home) = jdk_home(data) {
        env.push(("JAVA_HOME".into(), home.display().to_string()));
    }
    let named = ["ANDROID_HOME", "ANDROID_SDK_ROOT"]
        .iter()
        .any(|k| std::env::var_os(k).is_some());
    if let Some(sdk) = android_standard().filter(|s| !named && s.join("platform-tools").is_dir()) {
        env.push(("ANDROID_HOME".into(), sdk.display().to_string()));
    }
    env
}
