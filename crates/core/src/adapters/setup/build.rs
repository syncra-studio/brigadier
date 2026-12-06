//! What builds look for: Settings › Simulators' JDK and the standard Android SDK.

use std::path::{Path, PathBuf};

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
