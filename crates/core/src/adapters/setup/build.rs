//! What builds look for: the toolchain folders, Settings › Simulators' JDK and the standard Android SDK.

use brigadier_frames::system::{android_standard, jdk_home};
use std::path::Path;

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

/// What a Gradle build looks for, so builds from agents and terminals find Brigadier's JDK and the
/// standard SDK where the user's own variables name none.
pub(super) fn add(env: &mut Vec<(String, String)>, data: &Path) {
    let named = |keys: &[&str]| env.iter().any(|(k, _)| keys.contains(&k.as_str()));
    let jdk = jdk_home(data).filter(|_| !named(&["JAVA_HOME"]));
    let sdk = android_standard()
        .filter(|_| !named(&["ANDROID_HOME", "ANDROID_SDK_ROOT"]))
        .filter(|s| s.join("platform-tools").is_dir());
    for (key, home) in [("JAVA_HOME", jdk), ("ANDROID_HOME", sdk)] {
        env.extend(home.map(|h| (key.into(), h.display().to_string())));
    }
}
