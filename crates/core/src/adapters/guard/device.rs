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

/// `adb emu` commands `brigadier sim set`, `location` and `key` do.
const EMU: [&str; 11] = [
    "event", "finger", "geo", "gsm", "sms", "power", "sensor", "rotate", "fold", "unfold",
    "posture",
];

/// What `command` runs that `brigadier sim` does, as its refusal, read as `starts_agent` reads a
/// command: past wrappers, into `sh -c`'s and `eval`'s scripts, and never a brief's words.
pub fn drives(command: &str) -> Option<String> {
    super::started(command, &program, 0)
}

/// A program and its words: `xcrun simctl`, `simctl`, `idb`, `adb` or `scrcpy`.
fn program(file: &str, mut words: std::vec::IntoIter<String>) -> Option<String> {
    let file = match file {
        // xcrun's options before its tool, and those that take a value.
        "xcrun" => loop {
            let w = words.next()?;
            match w.as_str() {
                "--sdk" | "-sdk" | "--toolchain" | "-toolchain" => {
                    words.next();
                }
                o if o.starts_with('-') => {}
                tool => break tool.rsplit('/').next().unwrap_or(tool).to_string(),
            }
        },
        f => f.to_string(),
    };
    // The verb: the first word past the options, and the values `values` take.
    let verb = |words: &mut dyn Iterator<Item = String>, values: &[&str]| loop {
        let w = words.next()?;
        if values.contains(&w.as_str()) {
            words.next();
        } else if !w.starts_with('-') {
            return Some(w);
        }
    };
    match file.as_str() {
        "simctl" => match verb(&mut words, &["--set", "--profiles"])?.as_str() {
            "io" if words.any(|w| w == "screenshot") => {
                Some(refusal("simctl io screenshot", &["screenshot"]))
            }
            "ui" => Some(refusal(
                "simctl ui",
                &["appearance", "set text-size|contrast"],
            )),
            _ => None,
        },
        "idb" => match verb(&mut words, &["--log", "--companion"])?.as_str() {
            "ui" => Some(refusal(
                "idb ui",
                &["tap", "type", "key", "swipe", "snapshot"],
            )),
            "screenshot" => Some(refusal("idb screenshot", &["screenshot"])),
            _ => None,
        },
        "adb" => match verb(&mut words, &["-s", "-t", "-H", "-P", "-L"])?.as_str() {
            "shell" | "exec-out" => {
                // The device's command line, whether one word or many.
                let line = words.collect::<Vec<_>>().join(" ");
                super::parts(&line).into_iter().find_map(|part| {
                    let w: Vec<&str> = part.iter().map(String::as_str).collect();
                    match *w.iter().find(|w| !w.starts_with('-') && !w.contains('='))? {
                        "input" => {
                            Some(refusal("adb shell input", &["tap", "type", "key", "swipe"]))
                        }
                        "screencap" => Some(refusal("adb screencap", &["screenshot"])),
                        "uiautomator" if w.contains(&"dump") => {
                            Some(refusal("adb shell uiautomator dump", &["snapshot"]))
                        }
                        _ => None,
                    }
                })
            }
            "emu" => (words.next())
                .filter(|w| EMU.contains(&w.as_str()))
                .map(|w| refusal(&format!("adb emu {w}"), &["set", "location", "key"])),
            _ => None,
        },
        "scrcpy" => Some(refusal("scrcpy", &["show", "tap", "type", "key", "swipe"])),
        _ => None,
    }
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
