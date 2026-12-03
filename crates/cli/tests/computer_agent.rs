//! An agent's `brigadier computer …`: on Linux a call says computer use isn't there; its help stays open everywhere.
use std::path::Path;

use serde_json::Value;

fn call(args: &[&str]) -> Value {
    let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
    brigadier::computer::agent(Path::new("/nonexistent"), "s1", &args, &Vec::new, &|| false)
}

#[test]
fn its_help_stays_open() {
    for args in [
        &["computer", "--help"][..],
        &["computer"],
        &["computer", "help"],
        &["computer", "read", "--help"],
    ] {
        let reply = call(args);
        assert_eq!(reply["ok"], true, "{args:?}: {reply}");
    }
}

#[cfg(target_os = "linux")]
#[test]
fn a_call_on_linux_says_it_isnt_there() {
    for args in [
        &["computer", "read", "Files"][..],
        &["computer", "run", "click 3"],
        &["computer", "apps"],
    ] {
        let reply = call(args);
        assert!(
            reply["error"]
                .as_str()
                .is_some_and(|e| e.starts_with("Computer use isn't on Linux")),
            "{args:?}: {reply}"
        );
    }
}
