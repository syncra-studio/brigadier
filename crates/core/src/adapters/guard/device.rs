//! The devices' guard: an agent's shell command that drives or reads an iOS Simulator's or Android
//! emulator's screen itself is refused for `brigadier sim`'s verb, so the device's view shows who
//! is working there, and its owner can follow and take over. Only what `brigadier sim` does is
//! refused: building, installing, launching, logs and the rest stay the agent's.

/// Its refusal, naming the command and the `brigadier sim` verbs that do it.
fn refusal(what: &str, verbs: &[&str]) -> String {
    // `brigadier sim tap`, `type` or `swipe`.
    let mut named: Vec<String> = verbs.iter().map(|v| format!("`{v}`")).collect();
    named[0] = format!("`brigadier sim {}`", verbs[0]);
    let last = named.pop().unwrap_or_default();
    let way = match named.is_empty() {
        true => last,
        false => format!("{} or {last}", named.join(", ")),
    };
    format!(
        "Refused: `{what}` drives or reads the device outside Brigadier, where the user can't follow or take over. Use {way}; `brigadier help sim` says how."
    )
}

/// Reads wrappers and shell scripts the way the agent CLI guard does.
pub fn drives(command: &str) -> Option<String> {
    super::started(command, &program, 0, cfg!(windows))
}

/// Shell redirections and their targets disappear before the program sees its arguments.
fn arguments(mut words: impl Iterator<Item = String>) -> impl Iterator<Item = String> {
    std::iter::from_fn(move || {
        loop {
            let word = words.next()?;
            match super::redirection(&word) {
                Some(true) => {
                    words.next();
                }
                Some(false) => {}
                None => return Some(word),
            }
        }
    })
}

fn verb(words: &mut impl Iterator<Item = String>, values: &[&str]) -> Option<String> {
    loop {
        let word = words.next()?;
        if values.contains(&word.as_str()) {
            words.next();
        } else if !word.starts_with('-') {
            return Some(word);
        }
    }
}

fn program(file: &str, words: std::vec::IntoIter<String>) -> Option<String> {
    let mut words = arguments(words);
    let file = if file == "xcrun" {
        verb(&mut words, &["--sdk", "-sdk", "--toolchain", "-toolchain"])?
    } else {
        file.to_string()
    };
    let file = file.rsplit(['/', '\\']).next()?.to_ascii_lowercase();
    match file.strip_suffix(".exe").unwrap_or(&file) {
        "simctl" => simctl(&mut words),
        "idb" => idb(&mut words),
        "adb" => adb(&mut words),
        "scrcpy" => scrcpy(&mut words),
        _ => None,
    }
}

/// A serial that isn't an emulator's (`R5CR12345`, `192.168.1.5:5555`) is a phone, not Brigadier's.
fn phone(serial: Option<String>) -> bool {
    serial.is_some_and(|s| !s.starts_with("emulator-"))
}

fn scrcpy(words: &mut impl Iterator<Item = String>) -> Option<String> {
    while let Some(w) = words.next() {
        let serial = match w.as_str() {
            "-s" | "--serial" => words.next(),
            w => w.strip_prefix("--serial=").map(String::from),
        };
        if phone(serial)
            || matches!(
                w.as_str(),
                "-d" | "--select-usb"
                    | "-e"
                    | "--select-tcpip"
                    | "--otg"
                    | "-h"
                    | "--help"
                    | "-v"
                    | "--version"
                    | "--list-apps"
                    | "--list-cameras"
                    | "--list-camera-sizes"
                    | "--list-displays"
                    | "--list-encoders"
            )
        {
            return None;
        }
    }
    Some(refusal("scrcpy", &["show", "tap", "type", "key", "swipe"]))
}

fn simctl(words: &mut impl Iterator<Item = String>) -> Option<String> {
    let command = verb(words, &["--set", "--profiles"])?;
    let _device = verb(words, &[])?;
    let action = verb(words, &[])?;
    match (command.as_str(), action.as_str()) {
        ("io", "screenshot") => Some(refusal("simctl io screenshot", &["screenshot"])),
        // Each of these is also a query when called without a value.
        ("ui", action) if words.next().is_some_and(|w| !w.starts_with('-')) => {
            let verb = match action {
                "appearance" => "appearance",
                "increase_contrast" => "set contrast",
                "content_size" => "set text-size",
                _ => return None,
            };
            Some(refusal(&format!("simctl ui {action}"), &[verb]))
        }
        _ => None,
    }
}

fn idb(words: &mut impl Iterator<Item = String>) -> Option<String> {
    let command = verb(words, &["--log", "--companion", "--companion-path"])?;
    let (what, way) = match command.as_str() {
        "ui" => {
            let action = words.next()?;
            let way = match action.as_str() {
                "tap" => "tap",
                "text" => "type",
                "key" | "key-sequence" | "button" => "key",
                "swipe" => "swipe",
                "describe-all" | "describe-point" => "snapshot",
                _ => return None,
            };
            (format!("idb ui {action}"), way)
        }
        "screenshot" => ("idb screenshot".into(), "screenshot"),
        _ => return None,
    };
    (!words.any(|w| matches!(w.as_str(), "-h" | "--help"))).then(|| refusal(&what, &[way]))
}

fn adb(words: &mut impl Iterator<Item = String>) -> Option<String> {
    let command = loop {
        let word = words.next()?;
        match word.as_str() {
            "-d" => return None, // A USB device, outside Brigadier's emulator support.
            "-s" if phone(words.next()) => return None,
            "-s" => {}
            "-t" | "-H" | "-P" | "-L" => {
                words.next();
            }
            w if w.starts_with('-') => {}
            _ => break word,
        }
    };
    match command.as_str() {
        "shell" | "exec-out" => {
            let first = verb(words, &["-e"])?;
            // adb joins a single script or a list of words into a remote shell command.
            let line = std::iter::once(first)
                .chain(words)
                .collect::<Vec<_>>()
                .join(" ");
            super::started(&line, &android_shell, 0, false)
        }
        "emu" => emulator(words),
        _ => None,
    }
}

fn android_shell(file: &str, words: std::vec::IntoIter<String>) -> Option<String> {
    let mut words = arguments(words);
    let file = match file {
        "cmd" if words.next().as_deref() == Some("input") => "input",
        file => file,
    };
    match file {
        "input"
            if words
                .next()
                .is_some_and(|w| !matches!(w.as_str(), "-h" | "--help" | "help")) =>
        {
            Some(refusal("adb shell input", &["tap", "type", "key", "swipe"]))
        }
        "screencap" if !words.any(|w| w == "-h" || w == "--help") => {
            Some(refusal("adb screencap", &["screenshot"]))
        }
        "uiautomator" if words.next().as_deref() == Some("dump") => {
            Some(refusal("adb shell uiautomator dump", &["snapshot"]))
        }
        _ => None,
    }
}

fn emulator(words: &mut impl Iterator<Item = String>) -> Option<String> {
    let line = words.collect::<Vec<_>>().join(" ");
    let mut words = line.split_whitespace();
    let command = words.next()?;
    let action = words.next().unwrap_or("");
    let verbs: &[&str] = match (command, action) {
        ("event", "send")
            if words
                .any(|w| matches!(w.split(':').next(), Some("EV_KEY" | "EV_ABS" | "1" | "3"))) =>
        {
            &["tap", "key", "swipe"]
        }
        ("event", "text") => &["type"],
        ("finger", "touch") => &["set biometric"],
        ("geo", "fix") => &["location"],
        ("gsm", "call" | "cancel") => &["set call"],
        ("gsm", "signal-profile") => &["set signal"],
        ("sms", "send") => &["set sms"],
        ("power", "ac" | "capacity") => &["set battery"],
        ("sensor", "set") => &["set sensor"],
        ("fold" | "unfold", "") => &["set posture"],
        ("posture", _) if action.parse::<u8>().is_ok() => &["set posture"],
        _ => return None,
    };
    let what = format!("adb emu {command} {action}");
    Some(refusal(what.trim_end(), verbs))
}

#[cfg(test)]
mod tests {
    use super::drives;

    #[test]
    fn refuses_what_brigadier_sim_does() {
        for c in [
            "xcrun simctl io booted screenshot x.png",
            "xcrun --sdk iphonesimulator simctl --set /tmp/d io booted screenshot --type=png x.png",
            "cd app && xcrun simctl ui booted appearance dark",
            "idb ui tap 100 200",
            "idb screenshot x.png",
            "adb shell input tap 10 20",
            "adb -s emulator-5554 shell 'input text hello'",
            "adb exec-out screencap -p > s.png",
            "adb shell screencap -p /sdcard/s.png",
            "adb shell uiautomator dump /sdcard/ui.xml",
            "adb emu geo fix 2.29 48.85",
            "scrcpy --no-audio",
            "'bash' '-lc' 'xcrun simctl io booted screenshot x.png'",
            "sh -c \"timeout 5 adb shell input keyevent 4\"",
            "eval 'xcrun simctl io booted screenshot x.png'",
        ] {
            assert!(drives(c).is_some(), "{c}");
        }
    }

    #[test]
    fn allows_the_rest_and_briefs() {
        for c in [
            "xcrun simctl list devices",
            "xcrun simctl boot 'iPhone 16' && xcrun simctl install booted App.app",
            "xcrun simctl launch booted com.x.app",
            "xcrun simctl io booted recordVideo v.mov",
            "xcrun simctl openurl booted myapp://x",
            "xcrun simctl privacy booted grant photos com.x.app",
            "xcrun simctl status_bar booted override --time 9:41",
            "xcrun simctl spawn booted log stream",
            "xcodebuild -scheme App -sdk iphonesimulator build",
            "adb install app.apk && adb logcat -d | grep input",
            "adb devices; adb reverse tcp:8081 tcp:8081",
            "adb push a /sdcard/a && adb pull /sdcard/b",
            "adb shell am start -n com.x/.Main",
            "adb emu kill",
            "npx expo run:ios; npx react-native run-android; flutter run",
            "grep -rn 'simctl io' src",
            "brigadier sim screenshot",
            "brigadier start --title t \"Refuse xcrun simctl io booted screenshot and adb shell input tap\"",
            "brigadier send w1 'try `xcrun simctl io booted screenshot x.png`' 2>&1 | tail -1",
        ] {
            assert_eq!(drives(c), None, "{c}");
        }
    }
}
