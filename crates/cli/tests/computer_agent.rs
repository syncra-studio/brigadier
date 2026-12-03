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

#[test]
fn a_value_that_reads_help_asks_for_none() {
    for args in [
        &["computer", "run", "type 3", "--stdin", "--help"][..],
        &["computer", "read", "Files", "--query", "--help"],
    ] {
        let reply = call(args);
        assert_ne!(reply["ok"], true, "{args:?}: {reply}");
    }
}

#[cfg(target_os = "linux")]
#[test]
fn a_call_on_linux_says_it_isnt_there() {
    for args in [
        &["computer", "read", "Files"][..],
        &["computer", "run", "click 3"],
        &["computer", "apps"],
        // A value that reads `--help` asks for no help: the text typed, a query.
        &["computer", "run", "type 3", "--stdin", "--help"],
        &["computer", "read", "Files", "--query", "--help"],
        &["computer", "read", "--bogus"],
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
