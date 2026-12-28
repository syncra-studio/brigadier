#![cfg(target_os = "linux")]

use brigadier_core::{Run, Spec, adapters::base_env};
use std::{env, path::Path, process::Command};

#[test]
fn agent_launch_keeps_desktop_application_search_paths() {
    const FLAG: &str = "BRIGADIER_TEST_DESKTOP_ENV";
    const DIRS: &str = "/fixture/flatpak/exports/share:/usr/share";
    if env::var_os(FLAG).is_some() {
        let vars = base_env(
            &Run::own_login(&Spec::default()),
            Path::new("/usr/bin/codex"),
            &[],
        );
        for (name, want) in [("XDG_DATA_DIRS", DIRS), ("XDG_CURRENT_DESKTOP", "KDE")] {
            let got = vars
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.as_str());
            assert_eq!(got, Some(want), "{name}");
        }
        return;
    }
    assert!(
        Command::new(env::current_exe().unwrap())
            .args([
                "--exact",
                "agent_launch_keeps_desktop_application_search_paths"
            ])
            .env(FLAG, "1")
            .env("XDG_DATA_DIRS", DIRS)
            .env("XDG_CURRENT_DESKTOP", "KDE")
            .status()
            .unwrap()
            .success()
    );
}
