//! Google Antigravity CLI (`agy`): chat runs `agy acp` through Brigadier's helper, one ACP
//! session per chat in its own agy folder, made from `~/.gemini` or an added account's `GEMINI_HOME`.

mod control;
mod events;
pub mod hooks;
mod leftovers;
mod models;
mod rules;
mod server;
mod servers;
mod worker;

use super::{
    Accounts, Adapter, Can, Check, Delivery, Event, Launch, ModelInfo, Retune, Rule, Timing,
    files::shell_home,
};
use crate::Run;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

/// One file a platform, each naming its newest release (antigravity.google/cli/install.sh).
const MANIFESTS: &str =
    "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";

pub struct Antigravity;

impl Adapter for Antigravity {
    fn name(&self) -> &'static str {
        "antigravity"
    }

    fn label(&self) -> &'static str {
        "Antigravity"
    }

    fn short_label(&self) -> &'static str {
        "Antigravity"
    }

    fn shell_output_bytes(&self) -> usize {
        9_500
    }

    fn prompt_bytes(&self) -> Option<usize> {
        Some(160_000)
    }

    fn access(&self, check: &Value, model: &Value) -> super::Access {
        super::Access::of(check, model)
    }

    fn maker(&self, model: &str) -> Option<&'static str> {
        models::maker(model)
    }

    fn cheap(&self, _current: Option<&str>, models: &[ModelInfo]) -> Option<String> {
        models::cheap(models)
    }

    fn small(&self, model: &str) -> bool {
        ["hydrogen", "helium", "flash"]
            .iter()
            .any(|f| model.contains(f))
    }

    fn glance(&self, _current: Option<&str>, models: &[ModelInfo]) -> Option<String> {
        models::cheap(models)
    }

    fn bin(&self) -> (&'static str, &'static [&'static str]) {
        #[cfg(windows)]
        return ("agy", &["AppData/Local/agy/bin", ".local/bin", ".agy/bin"]);
        #[cfg(not(windows))]
        ("agy", &[".local/bin", ".agy/bin"])
    }

    fn install(&self) -> Option<&'static str> {
        #[cfg(windows)]
        return Some("irm https://antigravity.google/cli/install.ps1 | iex");
        #[cfg(unix)]
        Some("curl -fsSL https://antigravity.google/cli/install.sh | bash")
    }

    fn update(&self, _: Option<&Path>) -> Option<&'static [&'static str]> {
        Some(&["update"])
    }

    /// From the file its own installer and updater read.
    fn latest(&self) -> Option<String> {
        let os = match std::env::consts::OS {
            "macos" => "darwin",
            os => os,
        };
        let arch = match std::env::consts::ARCH {
            "aarch64" => "arm64",
            _ => "amd64",
        };
        crate::version::published(&format!("{MANIFESTS}/{os}_{arch}.json"), "version")
    }

    fn mark(&self) -> Option<&'static str> {
        Some(include_str!("antigravity.svg"))
    }

    fn onboarding(&self) -> super::links::Onboarding {
        super::links::Onboarding {
            plain_label: Some("Google Gemini"),
            about: Some("a small free program from Google"),
            requirement: Some("Free with a Google account"),
            works_free: true,
            no_free_plan: None,
            code_minutes: None,
            code_only: true,
            connected_note: None,
            docs: Some("https://antigravity.google/docs/cli/reference"),
            changelog: Some("https://antigravity.google/docs/changelog"),
        }
    }

    fn sign_in(&self) -> Option<(&'static str, &'static [&'static str])> {
        Some(("Sign in", &["acp", "--login"]))
    }

    fn code_page(&self) -> bool {
        true
    }

    fn sign_in_args(&self, spec: &Run) -> Vec<String> {
        control::account_flags(spec)
    }

    fn sign_in_env(&self, spec: &Run, exe: &Path) -> Vec<(String, String)> {
        control::env(spec, exe)
    }

    fn login_keys(&self, spec: &Run) -> Vec<&'static str> {
        match spec.account {
            Some(_) => vec!["GEMINI_API_KEY", "GOOGLE_API_KEY"],
            None => vec![],
        }
    }

    fn check(&self, spec: &Run, exe: &Path, cwd: &Path) -> Result<Check, String> {
        models::check(spec, exe, cwd)
    }

    fn accounts(&self) -> Option<Accounts> {
        Some(Accounts {
            var: "GEMINI_HOME",
            home: ".gemini",
            links: &["config"],
            shared: &["AGENTS.md", "GEMINI.md"],
            vendor: "Google",
            family: "gemini",
            sign_in: &["acp", "--login"],
            sign_out: &[],
            kinds: &["Google account", "API key"],
            trust: None,
        })
    }

    fn tidy(&self, data: &Path, stop: &'static AtomicBool) {
        leftovers::start(data.into(), stop);
    }

    fn queue_key(&self, spec: &Run) -> Option<&'static str> {
        worker::sends_at_once(spec).then_some("Alt+M")
    }
    fn steer_waits_for_ack(&self) -> bool {
        true
    }

    /// A steer is answered once agy reads it, at its next model step.
    fn confirm_ms(&self) -> u64 {
        30_000
    }

    fn helper(&self, args: &[String]) -> Result<(), String> {
        server::run(args)
    }

    fn can(&self) -> Can {
        Can::ALL
    }

    fn retune(&self, last: &Run, next: &Run) -> Retune {
        let unset = last.effort != next.effort && next.effort.is_none();
        // Its compaction limit is read at start only.
        let limit = |run: &Run| crate::rebirth::net(run, "antigravity");
        if unset || (last.model != next.model && limit(last) != limit(next)) {
            return Retune::Restart;
        }
        Retune::InMessage
    }

    fn control(&self, spec: &Run, msg: &Value) -> Result<Delivery, String> {
        control::control(spec, msg)
    }

    fn mcp_servers(&self, spec: &Run, folder: &Path) -> Vec<Value> {
        servers::mcp_servers(spec, folder)
    }

    fn tool_rule(&self, spec: &Run, servers: &[Value], tool: &str, _: &Value) -> Option<Rule> {
        server::tool_rule(spec, servers, tool)
    }

    fn fixed_commands(&self, cwd: Option<&Path>, run: Option<&Run>) -> Vec<Value> {
        control::fixed_commands(cwd, run)
    }

    fn launch(&self, spec: &Run, resume: Option<&str>, text: Option<&str>) -> Launch {
        let exe = self.exe().unwrap_or_default();
        let helper = brigadier_frames::beside("brigadier");
        let open = json!({
            "open": control::open(spec, resume),
            "grants": spec.grants,
            "id": spec.cid,
            "warm": text.is_none(),
        });
        let lines = [Some(open), text.map(|t| control::turn(spec, t))];
        let mut argv = vec![
            helper.display().to_string(),
            "helper".into(),
            "antigravity".into(),
            exe.display().to_string(),
        ];
        match worker::run_flags(spec, resume) {
            Ok(flags) => argv.extend(flags),
            Err(err) => argv.extend(["--setup-error".into(), err]),
        }
        Launch {
            argv,
            env: control::env(spec, &exe),
            keep_stdin: true,
            input: Some(lines.iter().flatten().map(|l| format!("{l}\n")).collect()),
        }
    }

    fn encode(&self, spec: &Run, text: &str) -> String {
        format!("{}\n", control::turn(spec, text))
    }

    fn parse(&self, line: &str) -> Vec<Event> {
        events::parse(line)
    }

    fn timing(&self) -> Timing {
        Timing {
            silent_ms: 20_000,
            // Antigravity runs subagents and background waits inside its language server without
            // emitting intermediate ACP frames, so 2 minutes trips false Stalled lines.
            stall_ms: 600_000,
            no_start_ms: 30_000,
        }
    }

    fn api_host(&self) -> Option<String> {
        Some("daily-cloudcode-pa.googleapis.com:443".into())
    }

    fn overhead(&self) -> u64 {
        10_016
    }

    fn plugins(&self, spec: &Run) -> Vec<(String, PathBuf, &'static str)> {
        servers::plugins(spec)
    }

    fn user_rules(&self) -> Vec<PathBuf> {
        let home = shell_home("GEMINI_HOME", ".gemini");
        vec![home.join("AGENTS.md"), home.join("GEMINI.md")]
    }

    /// Its notes can't be switched off, so the `memory` setting has no say.
    fn keeps_memory(&self) -> bool {
        false
    }

    fn setting_notes(&self) -> &'static [(&'static str, &'static str)] {
        // agy 1.6.4 has no switch for the rule files it reads itself.
        &[
            ("memory", "Antigravity’s can’t be switched here."),
            (
                "project_rules",
                "Antigravity reads AGENTS.md and GEMINI.md either way.",
            ),
        ]
    }

    fn forget(&self, spec: &Run, resume: &str) -> Result<(), String> {
        worker::forget(spec, resume);
        if let Some(exe) = self.exe() {
            control::clean(spec, &exe, Path::new(&spec.cwd), resume);
        }
        Ok(())
    }
}
