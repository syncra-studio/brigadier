//! Claude Code: one long-lived `claude -p` per session reading stream-json from stdin, with its
//! control channel beside the messages [D159]. Frame names per its public CLI docs and observed output.

mod begins;
mod cleanup;
mod commands;
pub mod connector;
mod control;
pub mod hooks;
pub mod mcp;
pub(super) mod models;
mod settings;
mod tools;
mod trust;
mod turn;
mod updates;

use super::{
    Accounts, Adapter, Can, Check, Cut, Delivery, Event, Failed, Launch, ModelInfo, Retune,
    Rewound, Rule, Who, files::shell_home, probe_as, version,
};
use crate::Run;
use brigadier_frames::system::{home_path, s};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub struct Claude;

impl Adapter for Claude {
    fn name(&self) -> &'static str {
        "claude"
    }

    fn label(&self) -> &'static str {
        "Claude Code"
    }

    /// In print mode a key or token bills in place of the user's subscription; the effort
    /// and compaction are the app's; `CLAUDECODE` has it refuse to start.
    fn login_keys(&self, spec: &Run) -> Vec<&'static str> {
        const TOKENS: &[&str] = &[
            "ANTHROPIC_API_KEY",
            "ANTHROPIC_AUTH_TOKEN",
            "CLAUDE_CODE_OAUTH_TOKEN",
            "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
            "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
            "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
        ];
        let mut held = TOKENS.to_vec();
        held.extend([
            control::ENTRYPOINT,
            "CLAUDECODE",
            "CLAUDE_CODE_EFFORT_LEVEL",
            "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE",
            "DISABLE_AUTO_COMPACT",
            "DISABLE_COMPACT",
        ]);
        // The gateway a held key is for would get the subscription's token instead.
        let vars = super::setup::login().vars;
        let user = settings::read(&super::setup::setup_home(spec, ".claude").join("settings.json"));
        let set = |k: &&str| vars.contains_key(*k) || user["env"][*k].is_string();
        if TOKENS.iter().any(set) {
            held.push("ANTHROPIC_BASE_URL");
        }
        if spec.account.is_some() {
            held.extend([
                "CLAUDE_CODE_USE_BEDROCK",
                "CLAUDE_CODE_USE_VERTEX",
                "CLAUDE_CODE_USE_FOUNDRY",
            ]);
        }
        held
    }

    fn short_label(&self) -> &'static str {
        "Claude"
    }

    fn access(&self, check: &Value, model: &Value) -> super::Access {
        models::access(check, model)
    }

    fn plans(&self) -> bool {
        true
    }

    fn bin(&self) -> (&'static str, &'static [&'static str]) {
        ("claude", &[".local/bin"])
    }

    fn install(&self) -> Option<&'static str> {
        #[cfg(windows)]
        return Some("irm https://claude.ai/install.ps1 | iex");
        #[cfg(unix)]
        Some("curl -fsSL https://claude.ai/install.sh | bash")
    }

    /// `claude update` (code.claude.com/docs/en/setup#update-manually).
    fn update(&self, _: Option<&Path>) -> Option<&'static [&'static str]> {
        Some(&["update"])
    }

    fn latest(&self) -> Option<String> {
        updates::latest()
    }

    /// Claude's spark, from Simple Icons (CC0), in its brand colour (a theme token: the CSP refuses a style attribute), as the old app drew it [D123].
    fn mark(&self) -> Option<&'static str> {
        Some(include_str!("claude.svg"))
    }

    fn onboarding(&self) -> super::links::Onboarding {
        super::links::Onboarding {
            plain_label: Some("Claude"),
            about: Some("a small program from Anthropic"),
            // code.claude.com/docs/en/setup: the free plan doesn't include it.
            requirement: Some("Needs a paid Claude plan"),
            works_free: false,
            no_free_plan: Some("Claude Free isn't enough."),
            code_minutes: None,
            code_only: false,
            connected_note: None,
            docs: Some("https://code.claude.com/docs/en/quickstart"),
            changelog: Some("https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md"),
        }
    }

    fn sign_in(&self) -> Option<(&'static str, &'static [&'static str])> {
        Some(("Sign in", &["auth", "login"]))
    }

    /// "If the browser didn't open, visit: …": that page shows a code to paste back.
    fn code_page(&self) -> bool {
        true
    }

    /// The code as the page shows it (`code#state`). Given only a part, it answers on stderr and
    /// goes on waiting, so a part is refused here, where it can be said.
    fn sign_in_code(&self, code: &str) -> Result<String, String> {
        let code = code.trim();
        match code.split_once('#') {
            Some((c, state)) if !c.is_empty() && !state.is_empty() => Ok(code.into()),
            _ => Err(
                "That isn't the whole code. Copy all of it from the page, then paste it again."
                    .into(),
            ),
        }
    }

    /// `claude auth status` exits 0 when signed in and says how in its JSON.
    fn check(&self, spec: &Run, exe: &Path, cwd: &Path) -> Result<Check, String> {
        let out = probe_as(
            spec,
            exe,
            cwd,
            &self.login_keys(spec),
            &["auth", "status"],
            15,
        )?;
        let status: Value = serde_json::from_slice(&out.stdout).unwrap_or_default();
        let signed_in = out.status.success();
        let how = match s(&status, &["authMethod"]) {
            "claude.ai" => "Claude account",
            "api_key" | "api_key_helper" => "API key",
            "oauth_token" => "token",
            "third_party" => "cloud provider",
            other if signed_in => other,
            _ => "",
        };
        let listed = match signed_in {
            true => models::list(spec, exe, cwd),
            false => Check::default(),
        };
        // Its plan as the CLI shows it, else by its short name; its organisation by id, not name.
        let who = Who::read(&status, ["email", "subscriptionType", "orgId"]);
        Ok(Check {
            version: version(exe, cwd)?,
            signed_in: Some(signed_in),
            how: how.into(),
            who: Who {
                plan: listed.who.plan.clone().or(who.plan),
                ..who
            },
            ..listed
        })
    }

    /// `CLAUDE_CONFIG_DIR` keeps a Claude account's login apart, its Keychain entry included. A
    /// Console sign-in without an API key isn't kept apart, so only subscription sign-ins are
    /// allowed (code.claude.com/docs/en/authentication) [D51].
    fn accounts(&self) -> Option<Accounts> {
        Some(Accounts {
            var: "CLAUDE_CONFIG_DIR",
            home: ".claude",
            links: &["projects"],
            shared: &["CLAUDE.md"],
            vendor: "Anthropic",
            family: "claude",
            sign_in: &["auth", "login", "--claudeai"],
            sign_out: &["auth", "logout"],
            kinds: &["Claude account"],
            trust: Some(trust::TRUST),
        })
    }

    /// The folder each transcript was written in, from its own record, linked profiles' too.
    fn projects(&self) -> Vec<PathBuf> {
        cleanup::projects(self.name())
    }

    /// Its Git file watcher, `git fsmonitor--daemon run` with its locked-down `-c` flags, and the
    /// `sh` that wraps it; a watcher the agent or user starts lacks those flags.
    fn owns(&self, argv: &[String]) -> bool {
        let has = |a: &str| argv.iter().any(|x| x == a);
        argv.ends_with(&["fsmonitor--daemon".into(), "run".into()])
            && has("protocol.ext.allow=never")
            && has("core.hooksPath=/dev/null")
    }

    /// The turn that takes a message or a steer echoes its UUID; an answer or a stop is taken as
    /// written [D66], and so are an answer's images, which go just before it: no turn runs to
    /// echo them till the answer that lets it go on.
    fn acks_control(&self, msg: &Value) -> bool {
        msg["kind"] == "steer" && !msg["request"].is_object()
    }
    fn holds(&self, line: &str, uuid: &str) -> bool {
        line.contains("\"command_lifecycle\"") && line.contains(uuid)
    }
    /// Its first reply may wait on a slow model (proposed).
    fn confirm_ms(&self) -> u64 {
        30_000
    }

    fn launch(&self, spec: &Run, resume: Option<&str>, text: Option<&str>) -> Launch {
        let exe = self.exe().unwrap_or_default();
        let mut argv = vec![exe.display().to_string()];
        argv.extend(
            [
                "-p",
                "--output-format",
                "stream-json",
                "--input-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
            ]
            .map(String::from),
        );
        if let Some(model) = &spec.model {
            argv.extend(["--model".into(), model.clone()]);
        }
        if let Some(effort) = &spec.effort {
            argv.extend(["--effort".into(), effort.clone()]);
        }
        // Its prompts and questions come on the control channel, at the session's level; Full
        // can be taken later without a restart.
        argv.extend(
            [
                "--permission-prompt-tool",
                "stdio",
                "--allow-dangerously-skip-permissions",
            ]
            .map(String::from),
        );
        let level = spec.level.as_deref().unwrap_or("ask");
        argv.extend(["--permission-mode".into(), control::mode(level).into()]);
        // The session's grants, given again to a child its host starts anew [D193, D238].
        let rules = control::rules(&spec.grants);
        if !rules.is_empty() {
            argv.push("--allowedTools".into());
            argv.extend(rules);
        }
        // The standing text [D181], and its own messages between sessions off. Its hook echoes each
        // Bash call's input, whose folder its ask lacks, into the stream [D391].
        let standing = models::bar(spec, control::standing(spec));
        if resume.is_some_and(|id| cleanup::outdated(spec, id, &standing[1])) {
            argv.extend(["--system-prompt-snapshot".into(), "off".into()]);
        }
        argv.extend(standing);
        argv.push("--include-hook-events".into());
        // A note chat reads the session's checkout beside its own folder [D282].
        if let Some(dir) = spec.opts.get("reads") {
            argv.extend(["--add-dir".into(), dir.clone()]);
        }
        if let Some(id) = resume {
            argv.extend(["--resume".into(), id.into()]);
            // shortcut: this flag isn't in the CLI reference, only Anthropic's open-source SDK; replace it if the CLI documents another.
            argv.extend(
                spec.resume_at
                    .iter()
                    .map(|at| format!("--resume-session-at={at}")),
            );
        }
        let input = text.map(|t| turn::user(t, &spec.images, spec.cid.as_deref()));
        let mut env = control::env(spec, &exe);
        control::own(spec, &mut env);
        mcp::launch(spec, &mut argv, &mut env);
        settings::to_file(spec, &mut argv);
        // The queue's judge has no tools (code.claude.com/docs/en/cli-reference) [D771].
        if spec.opts.contains_key("no_tools") || spec.opts.contains_key("sealed") {
            argv.extend(["--tools".into(), "".into()]);
        }
        Launch {
            argv,
            env,
            keep_stdin: true,
            input,
        }
    }

    fn encode(&self, spec: &Run, text: &str) -> String {
        turn::user(text, &spec.images, spec.cid.as_deref())
    }

    /// Anthropic's own limits for an image in a message: 5 MB, 8,000 pixels a side.
    fn image_limits(&self) -> (Option<u64>, Option<u32>) {
        (Some(5 << 20), Some(8000))
    }

    fn can(&self) -> Can {
        Can::ALL
    }

    fn retune(&self, last: &Run, next: &Run) -> Retune {
        control::retune(last, next)
    }

    fn control(&self, spec: &Run, msg: &Value) -> Result<Delivery, String> {
        control::control(spec, msg)
    }
    fn fixed_commands(&self, cwd: Option<&Path>, run: Option<&Run>) -> Vec<Value> {
        commands::fixed(cwd, run)
    }
    fn skill_word(&self, run: &Run, skill: &Path, name: &str) -> Option<String> {
        commands::skill_word(run, skill, name)
    }
    fn relayed(&self) -> &'static [&'static str] {
        &["code-review"]
    }
    fn lent(&self, list: Vec<Value>) -> Vec<Value> {
        commands::lent(list)
    }
    fn mcp_servers(&self, spec: &Run, folder: &Path) -> Vec<Value> {
        mcp::mcp_servers(spec, folder)
    }
    fn tool_rule(&self, spec: &Run, servers: &[Value], tool: &str, args: &Value) -> Option<Rule> {
        settings::tool_rule(spec, servers, tool, args)
    }
    fn prompt_server<'a>(&self, name: &'a str) -> Option<&'a str> {
        commands::prompt_server(name)
    }
    fn locate(&self, run: &Run, list: &mut [Value]) {
        commands::locate(run, list)
    }
    fn parse(&self, line: &str) -> Vec<Event> {
        self.parse_with(line, &mut Value::Null)
    }

    fn parse_with(&self, line: &str, state: &mut Value) -> Vec<Event> {
        turn::parse_with(line, state)
    }

    /// In one conversation, cut at a transcript entry; before the first turn, a new one.
    fn can_cut(&self, cut: &Cut) -> bool {
        cut.kept
            .is_none_or(|k| k.end.is_some() && k.conv == cut.dropped.conv)
    }

    fn rewind(&self, spec: &Run, resume: &str, cut: &Cut) -> Result<Rewound, Failed> {
        cleanup::rewind(spec, resume, cut)
    }
    fn external(&self, spec: &Run, resume: &str) -> Vec<PathBuf> {
        cleanup::external(spec, resume)
    }
    fn scratch(&self, spec: &Run, resume: &str) -> Vec<PathBuf> {
        cleanup::scratch_of(spec, resume)
    }
    /// Its small model, by its family's name [D1029]: the one its id, an alias, names, else the
    /// newest by name ("Haiku 5.5").
    fn cheap(&self, _current: Option<&str>, models: &[ModelInfo]) -> Option<String> {
        let of = |m: &&ModelInfo| {
            let (family, version) = super::model::versioned(&m.name)?;
            (family.trim().eq_ignore_ascii_case("haiku")).then_some(version)
        };
        (models
            .iter()
            .find(|m| m.id.split('[').next() == Some("haiku")))
        .or_else(|| models.iter().filter(|m| of(m).is_some()).max_by_key(of))
        .map(|m| m.id.clone())
    }
    fn small(&self, model: &str) -> bool {
        model.contains("haiku")
    }
    fn glance(&self, current: Option<&str>, models: &[ModelInfo]) -> Option<String> {
        self.cheap(current, models)
    }

    fn forget(&self, spec: &Run, resume: &str) -> Result<(), String> {
        cleanup::forget(spec, resume).map_err(|e| e.to_string())
    }

    fn shared(&self, spec: &Run) -> Vec<PathBuf> {
        cleanup::shared(spec)
    }

    /// A message it took is in its transcript under the UUID it was written with. One missing
    /// proves nothing: a steer's is kept only as text [D66].
    fn accepted(&self, spec: &Run, resume: &str, cid: &str) -> bool {
        cleanup::holds(spec, resume, &brigadier_frames::system::uuid_of(cid))
    }

    fn lost(&self, spec: &Run, resume: &str) -> bool {
        cleanup::lost(spec, resume)
    }

    fn transcript(&self, spec: &Run, resume: &str) -> Option<(u64, u64)> {
        cleanup::counts(spec, resume)
    }

    fn api_host(&self) -> Option<String> {
        Some("api.anthropic.com:443".into())
    }

    fn overhead(&self) -> u64 {
        22_759
    }

    /// Its bundled `/code-review`.
    fn review(&self) -> Option<&'static str> {
        Some("code-review")
    }

    fn reach(&self) -> Option<&'static dyn super::reach::Reach> {
        Some(&Claude)
    }

    fn drive(&self, input: &Value) -> Option<Value> {
        hooks::drive(input)
    }

    fn looks(&self) -> &'static [&'static str] {
        &["-v", "mcp list", "mcp get", "auth status", "plugin list"]
    }

    fn plugins(&self, spec: &Run) -> Vec<(String, PathBuf, &'static str)> {
        commands::plugins(&super::setup::setup_home(spec, ".claude"))
    }
    fn begins_on(&self) -> Option<&'static str> {
        Some(begins::EVENT)
    }
    fn has_begins(&self, root: &Path) -> bool {
        !begins::hooks(root).is_empty()
    }
    fn begins(&self, spec: &Run, id: &str, root: &Path) -> Vec<String> {
        begins::begins(spec, id, root)
    }
    // shortcut: its words, until its stream marks a server throttle apart.
    fn throttled(&self, limit: &str) -> bool {
        limit.contains("not your usage limit")
    }
    fn user_rules(&self) -> Vec<PathBuf> {
        vec![
            shell_home("CLAUDE_CONFIG_DIR", ".claude").join("CLAUDE.md"),
            home_path(".claude/CLAUDE.md"),
        ]
    }
}
