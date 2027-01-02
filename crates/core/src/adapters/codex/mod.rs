//! Codex CLI: chat runs its app-server through Brigadier's helper, a thread per session [D159].

use super::{
    Accounts, Adapter, Can, Check, Cut, Delivery, Event, Failed, Landing, Launch, Retune, Rewound,
    Rule, base_env, cli_home, files::shell_home, probe_as, version,
};
use crate::Run;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

mod archive;
mod control;
mod events;
mod grants;
mod home;
pub(super) mod models;
mod plugins;
mod record;
pub(super) mod rules;
mod server;
mod trust;
use record::{forget_thread, held, helpers, rollouts, spawned, thread_files};

pub struct Codex;

impl Adapter for Codex {
    fn uninstall(&self, data: &Path) -> std::io::Result<()> {
        rules::uninstall(data)
    }
    fn name(&self) -> &'static str {
        "codex"
    }
    fn unguarded(&self, data: &Path) -> Option<String> {
        control::veto::unguarded(&crate::cli_version_in(Some(data), self))
    }
    fn label(&self) -> &'static str {
        "Codex"
    }
    fn access(&self, check: &Value, model: &Value) -> super::Access {
        super::Access::of(check, model)
    }
    /// Its newest GPT Luna, its small model; `sealed` turns its tools off at launch (control.rs).
    fn glance(&self, _current: Option<&str>, models: &[super::ModelInfo]) -> Option<String> {
        let luna = |m: &&super::ModelInfo| super::family(&m.name).filter(|f| f.0 == "gptluna");
        let newest = models.iter().filter_map(|m| Some((luna(&m)?.1, m)));
        newest
            .max_by(|a, b| a.0.cmp(&b.0))
            .map(|(_, m)| m.id.clone())
    }
    /// The message writer's and the queue judge's, as Claude's Haiku is [beat-competitors D78].
    fn cheap(&self, current: Option<&str>, models: &[super::ModelInfo]) -> Option<String> {
        self.glance(current, models)
    }
    fn small(&self, model: &str) -> bool {
        ["luna", "terra"].iter().any(|f| model.contains(f))
    }

    fn draws_first(&self) -> bool {
        true
    }

    fn bin(&self) -> (&'static str, &'static [&'static str]) {
        #[cfg(windows)]
        return (
            "codex",
            &["AppData/Local/Programs/OpenAI/Codex/bin", ".local/bin"],
        );
        #[cfg(not(windows))]
        ("codex", &[".local/bin"])
    }

    fn install(&self) -> Option<&'static str> {
        // Also its update, run again (learn.chatgpt.com/docs/codex/cli). Without the variable the
        // installer asks "Start Codex now?" on the terminal, and a yes starts Codex inside the
        // install, which fails there and fails the install.
        #[cfg(windows)]
        return Some(
            "$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex",
        );
        #[cfg(unix)]
        Some("curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh")
    }

    /// What its installer installs, the version npm names latest, as the old app read it.
    fn latest(&self) -> Option<String> {
        super::setup::npm_latest("@openai/codex", "latest")
    }

    /// The OpenAI logo, from apps-sdk-ui (MIT), in the current colour, as the old app drew it [D123].
    fn mark(&self) -> Option<&'static str> {
        Some(include_str!("codex.svg"))
    }

    fn onboarding(&self) -> super::links::Onboarding {
        super::links::Onboarding {
            plain_label: Some("ChatGPT"),
            about: Some("a small free program from OpenAI"),
            // help.openai.com/en/articles/11369540: on every plan, Free and Go too.
            requirement: Some("Works with every plan, the free one too"),
            works_free: true,
            no_free_plan: None,
            code_minutes: Some(15),
            code_only: false,
            connected_note: None,
            docs: Some("https://developers.openai.com/codex/cli"),
            changelog: Some("https://github.com/openai/codex/releases"),
        }
    }

    /// The device code sign-in: no callback to this computer's browser, so any browser works. The
    /// fallback here to `accounts().sign_in`, and a phone's way.
    fn sign_in(&self) -> Option<(&'static str, &'static [&'static str])> {
        Some(("Sign in", &["login", "--device-auth"]))
    }

    // On Windows `codex login` starts a browser inside the terminal's job and ignores launch errors.
    fn browser_helper(&self) -> bool {
        cfg!(windows)
    }

    /// "2. Enter this one-time code (expires in 15 minutes)", then the code on the next line in
    /// colour (codex-cli 0.167.1).
    fn device_code(&self, out: &str) -> Option<String> {
        let after = &out[out.find("one-time code")?..];
        let line = after.split_once('\n')?.1;
        let mut code = String::new();
        let mut chars = line.chars();
        while let Some(c) = chars.next() {
            match c {
                // A colour escape, `ESC [ … m`.
                '\x1b' => while chars.next().is_some_and(|c| !c.is_ascii_alphabetic()) {},
                c if c.is_ascii_alphanumeric() || c == '-' => code.push(c),
                _ if code.is_empty() => {}
                _ => break,
            }
        }
        (code.len() >= 6).then_some(code)
    }

    /// Its last line: a failed sign-in ends on its error, "Error logging in: …" or "ChatGPT
    /// login is disabled. …" (codex-rs/cli/src/login.rs).
    fn sign_in_error(&self, out: &str) -> Option<String> {
        let mut said = String::new();
        let mut chars = out.chars();
        while let Some(c) = chars.next() {
            match c {
                // A terminal escape, `ESC [ … m`.
                '\x1b' => while chars.next().is_some_and(|c| !c.is_ascii_alphabetic()) {},
                c => said.push(c),
            }
        }
        let line = said.lines().map(str::trim).rfind(|l| !l.is_empty())?;
        Some(line.into())
    }

    /// `codex login status` exits 0 when signed in and says how on stderr. Only the kind of
    /// sign-in is kept: its API-key line shows part of the key.
    fn check(&self, spec: &Run, exe: &Path, cwd: &Path) -> Result<Check, String> {
        let out = probe_as(
            spec,
            exe,
            cwd,
            &self.login_keys(spec),
            &["login", "status"],
            15,
        )?;
        let said = String::from_utf8_lossy(&out.stderr).to_string()
            + &String::from_utf8_lossy(&out.stdout);
        let signed_in = out.status.success();
        let how = if !signed_in {
            ""
        } else if said.contains("ChatGPT") {
            "ChatGPT account"
        } else if said.contains("API key") {
            "API key"
        } else {
            "signed in"
        };
        let listed = match signed_in {
            true => models::list(spec, exe, cwd, 15).ok_or("Codex didn't answer in time.")?,
            false => Check::default(),
        };
        Ok(Check {
            version: version(exe, cwd)?,
            signed_in: Some(signed_in),
            // Its account's kind where it's read, else by its words.
            how: match listed.how.as_str() {
                "" => how.into(),
                kind => kind.into(),
            },
            ..listed
        })
    }

    /// `OPENAI_API_KEY` signs nothing in: only a provider the user's config names reads it.
    fn login_keys(&self, _spec: &Run) -> Vec<&'static str> {
        vec!["CODEX_ACCESS_TOKEN", "CODEX_API_KEY"]
    }

    /// `CODEX_HOME` holds its login, in `auth.json` or a keyring entry keyed by that folder
    /// (developers.openai.com/codex/auth), and its history [D51].
    fn accounts(&self) -> Option<Accounts> {
        Some(Accounts {
            var: "CODEX_HOME",
            home: ".codex",
            links: &["sessions", "archived_sessions"],
            shared: &[
                "config.toml",
                "AGENTS.md",
                "AGENTS.override.md",
                "hooks.json",
                "plugins",
            ],
            vendor: "OpenAI",
            family: "gpt",
            sign_in: &["login"],
            sign_out: &["logout"],
            kinds: &["ChatGPT account", "API key"],
            trust: Some(trust::TRUST),
        })
    }

    /// The folder each rollout ran in, from its first line.
    fn projects(&self) -> Vec<PathBuf> {
        record::projects(self.name())
    }

    fn warms(&self) -> bool {
        true
    }

    /// Started at its first code-mode call, inside a turn; `node_repl`, the ChatGPT app's MCP server
    /// in Codex's config, again for each subagent's thread.
    fn helpers(&self) -> &[&str] {
        &["codex-code-mode-host", "node_repl"]
    }

    fn spare_helpers(&self) -> &[&str] {
        &["codex-code-mode-host"]
    }

    fn helper(&self, args: &[String]) -> Result<(), String> {
        if let [mode, exe] = args
            && mode == "sign-in"
        {
            return models::sign_in(Path::new(exe));
        }
        server::run(args)
    }

    fn queue_key(&self, _spec: &Run) -> Option<&'static str> {
        Some("Tab")
    }
    fn can(&self) -> Can {
        Can::ALL
    }

    /// Level, model and effort ride on the next `turn/start`, checked with it [D222]; a mapped call's (`control::mapped`).
    fn retune(&self, last: &Run, next: &Run) -> Retune {
        control::mapped::retune(last, next)
    }

    fn retune_live(&self, last: &Run, next: &Run) -> Retune {
        control::mapped::live(last, next)
    }

    fn control(&self, spec: &Run, msg: &Value) -> Result<Delivery, String> {
        control::control(spec, msg)
    }

    fn mcp_servers(&self, spec: &Run, folder: &Path) -> Vec<Value> {
        control::shared(spec, folder)
    }
    fn tool_rule(&self, spec: &Run, servers: &[Value], tool: &str, _: &Value) -> Option<Rule> {
        control::tool_rule(spec, servers, tool)
    }
    fn launched_servers(&self, spec: &Run) -> Vec<Value> {
        control::servers(spec)
    }

    /// The commands mapped to calls, and its skills, its plugins' too (`control::skills`).
    fn fixed_commands(&self, cwd: Option<&Path>, run: Option<&Run>) -> Vec<Value> {
        let skills = control::skills(cwd, run);
        control::mapped::rows().into_iter().chain(skills).collect()
    }
    fn relayed(&self) -> &'static [&'static str] {
        &["imagegen"]
    }

    fn launch(&self, spec: &Run, resume: Option<&str>, text: Option<&str>) -> Launch {
        let exe = self.exe().unwrap_or_default();
        let helper = brigadier_frames::beside("brigadier");
        let mut open = control::open(spec, resume);
        // Its app-server's own flags for the library [D407].
        let flags = (open.as_object_mut()).and_then(|o| o.remove("launch"));
        let flags = (flags
            .into_iter()
            .flat_map(|f| f.as_array().cloned().unwrap_or_default()))
        .filter_map(|f| f.as_str().map(String::from));
        let mut env = base_env(spec, &exe, &self.login_keys(spec));
        // The helper can't find it: its own `CODEX_HOME` is the account's.
        let main = super::own_home(".codex").join("rules");
        let rules = rules::share(spec, &main).err().map(|e| e.to_string());
        let open = json!({"open": open, "grants": spec.grants, "id": spec.cid, "rules": rules, "main": main});
        let lines = [Some(open), text.map(|t| control::turn(spec, t))];
        if let Err(e) = home::own(spec, &mut env) {
            eprintln!("Codex reads its own AGENTS.md, as it got no home of its own: {e}");
        }
        Launch {
            argv: [helper, "helper".into(), "codex".into(), exe.clone()]
                .map(|a| a.display().to_string())
                .into_iter()
                .chain(flags)
                .collect(),
            env,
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

    fn api_host(&self) -> Option<String> {
        Some("api.openai.com:443".into())
    }

    fn overhead(&self) -> u64 {
        18_862
    }

    /// Its mapped call runs it as `review/start`.
    fn review(&self) -> Option<&'static str> {
        Some("review")
    }

    fn reach(&self) -> Option<&'static dyn super::reach::Reach> {
        Some(&Codex)
    }

    fn drive(&self, input: &Value) -> Option<Value> {
        rules::drive(input)
    }

    #[rustfmt::skip]
    fn looks(&self) -> &'static [&'static str] {
        &["help", "features list", "mcp list", "mcp get", "login status"]
    }

    /// What lands within 150 ms goes at once [D48].
    // shortcut: each its own `turn/steer`, back to back; merge them if Codex ever takes them apart.
    fn gather_ms(&self) -> u64 {
        150
    }

    fn plugins(&self, spec: &Run) -> Vec<(String, PathBuf, &'static str)> {
        control::plugins(spec)
    }
    /// It asks again at each update of the plugin, and runs none until then.
    fn yields_begins(&self) -> bool {
        true
    }
    fn user_rules(&self) -> Vec<PathBuf> {
        let home = shell_home("CODEX_HOME", ".codex");
        Vec::from_iter(control::global_rules(&|f| home.join(f)))
    }
    fn setting_notes(&self) -> &'static [(&'static str, &'static str)] {
        control::SETTING_NOTES
    }

    fn tidy(&self, data: &Path, stop: &'static std::sync::atomic::AtomicBool) {
        archive::start(data.into(), stop);
    }

    fn external(&self, spec: &Run, resume: &str) -> Vec<PathBuf> {
        let names = spawned(self, spec, resume);
        let ends: Vec<_> = names.iter().map(|id| format!("-{id}.jsonl")).collect();
        let mut paths = rollouts(&cli_home(spec, ".codex", ""), &ends);
        paths.extend(thread_files(spec, &names));
        paths
    }

    /// The thread and the Auto reviewers that worked for it, each by its own id; the thread goes
    /// last, so a retry after a failure can still find them [D35].
    fn forget(&self, spec: &Run, resume: &str) -> Result<(), String> {
        let mut ids = helpers(&cli_home(spec, ".codex", ""), &spawned(self, spec, resume));
        ids.push(resume.to_string());
        for id in &ids {
            forget_thread(self, spec, id)?;
        }
        Ok(())
    }

    /// Its record keeps each message with the id `turn/start` gave it.
    fn accepted(&self, spec: &Run, resume: &str, cid: &str) -> bool {
        let found = rollouts(&cli_home(spec, ".codex", ""), &[format!("-{resume}.jsonl")]);
        found.iter().any(|path| {
            std::fs::read_to_string(path).is_ok_and(|all| {
                all.lines()
                    .filter_map(|l| serde_json::from_str::<Value>(l).ok())
                    .any(|v| v["payload"]["item"]["client_id"] == cid)
            })
        })
    }

    fn can_cut(&self, cut: &Cut) -> bool {
        cut.kept.is_none_or(|k| k.end.is_some())
    }

    /// Before the first turn, a new thread; otherwise a fork that ends at the last turn kept.
    fn rewind(&self, spec: &Run, _resume: &str, cut: &Cut) -> Result<Rewound, Failed> {
        let Some(kept) = cut.kept else {
            return Ok(Rewound {
                fresh: true,
                ..Rewound::default()
            });
        };
        let exe = (self.exe()).ok_or_else(|| Failed::Refused("Codex is not installed".into()))?;
        let id = models::fork(
            spec,
            &exe,
            Path::new(&spec.cwd),
            &kept.conv,
            kept.end.as_deref().unwrap_or(""),
        )?;
        Ok(Rewound {
            turns: held(spec, &id),
            moved: Some(id),
            ..Rewound::default()
        })
    }

    /// Its original never changes: whether or not a fork was made, this cut didn't take.
    fn landed(&self, spec: &Run, resume: &str, cut: &Cut, at: u64) -> Landing {
        if let (Some(kept), Some(exe)) = (cut.kept, self.exe()) {
            models::drop_fork(spec, &exe, Path::new(&spec.cwd), &kept.conv, resume, at);
        }
        Landing::NotApplied
    }

    fn lost(&self, spec: &Run, resume: &str) -> bool {
        record::lost(spec, resume)
    }

    fn transcript(&self, spec: &Run, resume: &str) -> Option<(u64, u64)> {
        record::transcript(self, spec, resume)
    }

    fn diffs(&self, resume: &str, turn: u64) -> Option<Vec<Vec<(String, String)>>> {
        record::diffs(resume, turn)
    }
}
