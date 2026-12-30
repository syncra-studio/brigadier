//! The devices' guard: an agent's shell command that opens, boots, shuts down, creates, deletes or
//! erases an iOS Simulator or Android emulator, or drives or reads its screen, itself is refused for
//! `brigadier sim`'s verb, so the device's view shows who is working there, and its owner can follow
//! and take over; unless the user asked for it in this session. Building, testing, installing,
//! launching, logs and the rest stay the agent's: they open no window, and the device shows them.

mod copies;
use std::path::Path;

/// Its refusal, naming the command and the `brigadier sim` verbs that do it.
fn refusal(what: &str, verbs: &[&str]) -> String {
    shell(&format!("`{what}`"), &sim_verbs(verbs))
}

/// A shell command's refusal, its `--asked` a comment at its end.
fn shell(what: &str, way: &str) -> String {
    outside(what, way, "end the command with `# --asked`")
}

/// `brigadier sim tap`, `type` or `swipe`.
pub fn sim_verbs(verbs: &[&str]) -> String {
    let mut named: Vec<String> = verbs.iter().map(|v| format!("`{v}`")).collect();
    named[0] = format!("`brigadier sim {}`", verbs[0]);
    let last = named.pop().unwrap_or_default();
    match named.is_empty() {
        true => last,
        false => format!("{} or {last}", named.join(", ")),
    }
}

/// The refusal of `what`, a device run outside Brigadier, naming the `way` Brigadier does it;
/// `add` says how the agent's `--asked` goes in.
pub fn outside(what: &str, way: &str, add: &str) -> String {
    format!(
        "Refused: {what} runs a device outside Brigadier, where the user can't follow or take over. Use {way}; `brigadier help sim` says how. Only if the user asked you in this session to do it outside Brigadier, {add} and, {}.",
        super::asked::QUOTE
    )
}

/// Reads wrappers and shell scripts the way the agent CLI guard does.
pub fn drives(command: &str) -> Option<String> {
    super::started(command, &program, 0, cfg!(windows))
}

/// `drives`, unless the command quotes after `--asked` what `asked::user_asked` takes from session
/// `dir` [D21]: `open -a Simulator # --asked "open the real simulator"`.
pub fn refused(command: &str, dir: Option<&Path>) -> Option<String> {
    let why = drives(command)?;
    // Up to its closing quote, as a wrapper may follow it (Claude's `eval '…' < /dev/null && …`),
    // its `'` back from a single-quoted wrapper's `'\''`.
    let quote = command.split_once("--asked").map(|(_, q)| {
        let q = q.lines().next().unwrap_or("").replace(r"'\''", "'");
        let q = q.trim_start();
        match q.strip_prefix('"') {
            Some(q) => q.split('"').next().unwrap_or("").to_string(),
            None => q.to_string(),
        }
    });
    match quote {
        Some(q) if dir.is_some_and(|d| super::asked::user_asked(d, &q)) => None,
        Some(_) => Some(format!("{}{why}", super::asked::NOT_QUOTED)),
        None => Some(why),
    }
}

/// The way past for an MCP tool the agent calls itself: the shell, where `--asked` goes.
pub const SHELL: &str = "do it in the shell instead, ending the command with `# --asked`";

/// An MCP tool that boots, opens, runs on, shuts down, creates, deletes or erases a simulator or
/// emulator, by its name: such a verb and such a noun side by side, either way round, past words
/// that only say which (`ios`, `android`): XcodeBuildMCP's `boot_sim`, `open_sim`, `erase_sims`
/// and `build_run_sim` (which opens Apple's window), ios-simulator-mcp's `open_simulator`,
/// `boot_ios_simulator`, `simulator_boot`, `bootSimulator`, `bootsimulator`, an Android server's
/// `start_emulator`. Building, installing, launching an app (`launch_app_sim`) and logs pass; `add` is where `--asked` goes.
/// shortcut: told by the tool's name, `mcp__<server>__` cut; upgrade if one slips past.
pub fn mcp(tool: &str, add: &str) -> Option<String> {
    let name = tool.rsplit("__").next().unwrap_or(tool);
    let verbs = [
        "boot", "open", "run", "start", "launch", "shutdown", "stop", "kill", "create", "clone",
        "delete", "erase",
    ];
    let nouns = [
        "sim",
        "sims",
        "simulator",
        "simulators",
        "emulator",
        "emulators",
        "avd",
        "avds",
    ];
    let which = [
        "ios", "android", "iphone", "ipad", "apple", "xcode", "the", "a", "new", "all", "device",
        "devices",
    ];
    // Words split at any other character, a whole `iOS` or `iPhone` dropped, then where a lower
    // case letter meets an upper case one or a capitals' run meets a word (`IOSSimulator`).
    let mut words: Vec<String> = vec![];
    for part in name.split(|c: char| !c.is_ascii_alphanumeric()) {
        if which.contains(&part.to_ascii_lowercase().as_str()) {
            continue;
        }
        let c: Vec<char> = part.chars().collect();
        let up = |j: usize| c.get(j).is_some_and(char::is_ascii_uppercase);
        let low = |j: usize| c.get(j).is_some_and(char::is_ascii_lowercase);
        words.push(String::new());
        for (i, ch) in c.iter().enumerate() {
            if i > 0 && up(i) && (low(i - 1) || (up(i - 1) && low(i + 1))) {
                words.push(String::new());
            }
            words
                .last_mut()
                .expect("pushed")
                .push(ch.to_ascii_lowercase());
        }
    }
    words.retain(|w| !w.is_empty() && !which.contains(&w.as_str()));
    let verb = |w: &str| verbs.contains(&w);
    let noun = |w: &str| nouns.contains(&w);
    // Joined with no mark between: `bootsimulator`, `simulatorboot`.
    let joined = |w: &str| {
        let split = |a: &dyn Fn(&str) -> bool, b: &dyn Fn(&str) -> bool| {
            (1..w.len()).any(|i| a(&w[..i]) && b(&w[i..]))
        };
        split(&verb, &noun) || split(&noun, &verb)
    };
    // A noun then a verb boots it only as the name's end: `sim_launch_app` launches an app.
    let last = words.len().saturating_sub(1);
    let lifecycle = words.iter().any(|w| joined(w))
        || (words.windows(2)).any(|p| verb(&p[0]) && noun(&p[1]))
        || (last > 0 && noun(&words[last - 1]) && verb(&words[last]));
    let way = sim_verbs(&["boot", "launch", "shutdown", "create", "erase"]);
    lifecycle.then(|| outside(&format!("`{tool}`"), &way, add))
}

/// Apple's Simulator or Device Hub, or the Android emulator's own window, by its app's or
/// program's name, `.app` cut.
pub fn outside_app(name: &str) -> bool {
    let name = name
        .trim_end_matches('/')
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(name);
    let name = name.to_ascii_lowercase();
    let name = name.strip_suffix(".app").unwrap_or(&name);
    matches!(
        name,
        "simulator" | "device hub" | "devicehub" | "devicestrampoline" | "android emulator"
    ) || name.starts_with("qemu-system-")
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
    let file = file.strip_suffix(".exe").unwrap_or(&file);
    match file {
        // Simulator.app's or Device Hub.app's own program, run by its path.
        "simulator" | "devicehub" | "devicestrampoline" => Some(refusal(file, &["boot", "show"])),
        "open" => {
            let raw: Vec<String> = words.collect();
            (super::steer::opens_simulator(&raw))
                .then(|| refusal(&format!("open {}", raw.join(" ")), &["boot", "show"]))
        }
        // Headless (`-no-window`) opens no window: the device shows nowhere, so it's left alone.
        "emulator" => {
            let raw: Vec<String> = words.collect();
            (super::steer::boots_emulator(&raw) && !raw.iter().any(|a| a == "-no-window"))
                .then(|| refusal(&format!("emulator {}", raw.join(" ")), &["boot", "show"]))
        }
        "avdmanager" => match verb(&mut words, &["--sdk_root"])?.as_str() {
            "create" => Some(refusal("avdmanager create", &["create"])),
            "delete" => Some(refusal("avdmanager delete", &["delete"])),
            _ => None,
        },
        // `npx expo run:ios`: the program it runs.
        "npx" | "bunx" => {
            let next = verb(&mut words, &["-p", "--package"])?;
            program(&next, words.collect::<Vec<_>>().into_iter())
        }
        "expo" | "react-native" => run_ios(file, words.collect()),
        "simctl" => simctl(&mut words),
        "xcodebuild" | "brigadier" => copies::run(file, &words.collect::<Vec<_>>()),
        "idb" => idb(&mut words),
        "adb" => adb(&mut words),
        "scrcpy" => scrcpy(&mut words),
        _ => None,
    }
}

/// Expo's `run:ios` and React Native's `run-ios` open Apple's Simulator window for a simulator,
/// whatever their flags (@expo/cli ensureSimulatorAppRunning.ts, cli-platform-apple
/// runOnSimulator.ts); a phone, or Expo's `--device generic`, which only builds, opens none.
/// shortcut: a device given by name is taken for a phone's; upgrade if a simulator's slips past.
fn run_ios(file: &str, raw: Vec<String>) -> Option<String> {
    let run = raw.iter().find(|w| !w.starts_with('-'))?;
    if !matches!(
        (file, run.as_str()),
        ("expo", "run:ios") | ("react-native", "run-ios")
    ) {
        return None;
    }
    // A simulator's UDID, as `brigadier sim boot` gives: 8-4-4-4-12 hex digits.
    let udid = |t: &str| {
        t.len() == 36
            && (t.char_indices()).all(|(i, c)| match i {
                8 | 13 | 18 | 23 => c == '-',
                _ => c.is_ascii_hexdigit(),
            })
    };
    let (mut target, mut words) = (None, raw.iter());
    while let Some(w) = words.next() {
        let (flag, value) = w.split_once('=').unwrap_or((w, ""));
        match flag {
            "-h" | "--help" | "--list-devices" => return None,
            "--simulator" => target = Some(String::new()),
            "-d" | "--device" | "--udid" if !value.is_empty() => target = Some(value.into()),
            "-d" | "--device" | "--udid" => {
                let next = words.clone().next().filter(|v| !v.starts_with('-'));
                target = Some(next.cloned().unwrap_or_default());
            }
            _ => {}
        }
    }
    let way = "xcodebuild -destination 'platform=iOS Simulator,id=<UDID>' to build, then `brigadier sim launch /abs/path/App.app`";
    let what = format!("`{file} {run}`, which opens Apple's Simulator window,");
    (target.is_none_or(|t| t.is_empty() || udid(&t))).then(|| shell(&what, way))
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
    let lifecycle = match command.as_str() {
        "boot" | "shutdown" | "create" | "delete" | "erase" => Some(command.as_str()),
        "bootstatus" if words.any(|w| w == "-b") => Some("boot"),
        "clone" => Some("boot"),
        _ => None,
    };
    if let Some(verb) = lifecycle {
        return Some(refusal(&format!("simctl {command}"), &[verb]));
    }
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
        ("kill", "") => &["shutdown"],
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
            "open -a Simulator",
            "open -a \"Device Hub\"",
            "open -b com.apple.dt.Devices",
            "open \"$(xcode-select -p)/Applications/Simulator.app\" --args -CurrentDeviceUDID X",
            "/Applications/Xcode.app/Contents/Applications/DeviceHub.app/Contents/MacOS/DevicesTrampoline",
            "xcrun simctl boot 'iPhone 16' && xcrun simctl install booted App.app",
            "xcrun simctl shutdown all; xcrun simctl erase all",
            "xcrun simctl create x com.apple.CoreSimulator.SimDeviceType.iPhone-16",
            "xcrun simctl delete unavailable",
            "xcrun simctl bootstatus X -b",
            "emulator -avd Pixel_9 -no-snapshot",
            "$ANDROID_HOME/emulator/emulator @Pixel_9 &",
            "avdmanager create avd -n x -k 'system-images;android-35;google_apis;arm64-v8a'",
            "adb emu kill",
        ] {
            assert!(drives(c).is_some(), "{c}");
        }
    }

    #[test]
    fn allows_the_rest_and_briefs() {
        for c in [
            "xcrun simctl list devices",
            "xcrun simctl install booted App.app",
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
            "adb -s R5CR12345 emu kill",
            "emulator -list-avds; emulator -avd Pixel_9 -no-window",
            "open -a Xcode; open index.html",
            "avdmanager list avd",
            "xcodebuild test -scheme App -destination 'platform=iOS Simulator,id=X' -parallel-testing-enabled NO",
            "./gradlew installDebug",
            "npx expo run:ios --device generic; npx react-native run-android; flutter run",
            "grep -rn 'simctl io' src",
            "brigadier sim screenshot",
            "brigadier start --title t \"Refuse xcrun simctl io booted screenshot and adb shell input tap\"",
            "brigadier send w1 'try `xcrun simctl io booted screenshot x.png`' 2>&1 | tail -1",
        ] {
            assert_eq!(drives(c), None, "{c}");
        }
    }
}
