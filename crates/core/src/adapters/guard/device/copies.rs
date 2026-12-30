//! `xcodebuild` test runs that copy simulators: a copy fills the user's machine.

/// `xcodebuild`'s own run, or what `brigadier check "<cmd>"` runs, read as a command of its own.
pub(super) fn run(file: &str, args: &[String]) -> Option<String> {
    match (file, args) {
        ("brigadier", [verb, cmd @ ..]) if verb == "check" => super::drives(&cmd.join(" ")),
        ("xcodebuild", _) => copies(args),
        _ => None,
    }
}

/// `args` of a simulator test run that may clone its simulator for parallel tests, as Xcode's schemes can by default. A bare `id=` with a UUID is a simulator's; a phone's is shorter.
fn copies(args: &[String]) -> Option<String> {
    let tests = (args.iter()).any(|a| a == "test" || a == "test-without-building")
        && !args.iter().any(|a| a == "-enumerate-tests"); // Only lists them.
    let simulator = (args.iter())
        .any(|a| a.to_lowercase().contains("simulator") || a.starts_with("id=") && a.len() == 39);
    let single = (args.windows(2))
        .any(|p| p[0] == "-parallel-testing-enabled" && p[1].eq_ignore_ascii_case("no"));
    (tests && simulator && !single).then(|| {
        format!(
            "Refused: `xcodebuild test` on a simulator can copy it for parallel tests, and the copies fill the user's machine. Add `-parallel-testing-enabled NO` and run it on one they have: `-destination 'platform=iOS Simulator,id=<UDID>'` (`brigadier sim list`). Only if the user asked for parallel tests, end the command with `# --asked` and, {}.",
            super::super::asked::QUOTE
        )
    })
}
