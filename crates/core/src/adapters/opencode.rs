//! OpenCode: chat holds its own server (`opencode serve`) for the session through Brigadier's helper,
//! never the owner's own service [D86, D159]. It uses OpenCode's own store, so a key the user saved there
//! works in every session, and delete removes the session through OpenCode itself [D35, D89].

mod commands;
mod control;
mod events;
mod grants;
mod http;
mod image;
mod models;
mod record;
mod rewind;
mod server;

use super::setup::run as bounded;
use super::{
    Adapter, Can, Check, Cut, Delivery, Event, Failed, Landing, Launch, ModelInfo, Retune, Rewound,
    Timing, base_env, home_path, probe, s, sha1, uuid, version,
};
use crate::Spec;
use control::{answers, before_2, message, model_ref, rules, stopped};
use events::tool_use;
use serde_json::{Value, json};
use std::path::{Component, Path, PathBuf};
use std::process::Command;

pub struct OpenCode;

/// Providers that run on this Mac: OpenCode finds their servers by itself [D68].
const LOCAL: [&str; 3] = ["ollama", "lmstudio", "vllm"];

impl OpenCode {
    fn env(&self, spec: &Spec) -> Vec<(String, String)> {
        let mut env = base_env(spec, &self.exe().unwrap_or_default(), &self.keys());
        // Keep credentials in its normal database; even output missed during a stream drop is
        // session-owned and removed on delete [D35, D89].
        let db = home_path(".local/share/opencode/opencode.db");
        let paths = [
            ("XDG_DATA_HOME", spec.dir.join("runtime")),
            ("XDG_STATE_HOME", spec.dir.join("state")),
            ("OPENCODE_DB", db),
        ];
        env.extend(paths.map(|(key, path)| (key.into(), path.display().to_string())));
        // The commit style the message writer follows, so the agent's own commits match [D1029], and the `brigadier` line [D2025]:
        // an instructions file in the session's folder, given as inline config, which OpenCode
        // merges with the user's own and loads beside AGENTS.md.
        let style = spec.dir.join("commit-style.md");
        if std::fs::write(
            &style,
            crate::agent::standing(spec, &control::rule_files(spec)),
        )
        .is_ok()
        {
            let config = control::config(spec, &style, &mut env);
            env.push(("OPENCODE_CONFIG_CONTENT".into(), config.to_string()));
        }
        env
    }

    /// Its own command on a private server, bounded; what it printed, or why it failed.
    fn run(&self, spec: &Spec, args: &[&str]) -> Result<String, String> {
        let mut command = Command::new(self.exe().ok_or("OpenCode is not installed")?);
        command
            .args(args)
            .arg("--standalone")
            .env_clear()
            .envs(self.env(spec))
            // A project folder since moved or removed must not block deleting its session.
            .current_dir(match Path::new(&spec.cwd) {
                cwd if cwd.is_dir() => cwd,
                _ => spec.dir.as_path(),
            });
        let out = bounded(&mut command, 60)?;
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        if out.status.success() {
            Ok(text)
        } else {
            Err(text + &String::from_utf8_lossy(&out.stderr))
        }
    }
}

impl Adapter for OpenCode {
    fn name(&self) -> &'static str {
        "opencode"
    }

    fn label(&self) -> &'static str {
        "OpenCode"
    }
    fn maker(&self, model: &str) -> Option<&'static str> {
        models::maker(model)
    }
    fn subagents(&self) -> super::Subagents {
        super::Subagents::Defaults
    }
    fn bin(&self) -> (&'static str, &'static [&'static str]) {
        ("opencode", &[".opencode/bin"])
    }
    fn install(&self) -> Option<&'static str> {
        // OpenCode 2's own npm package: its docs give no Windows installer or package manager.
        // Without npm, PowerShell's own error would say only that a term isn't recognized.
        #[cfg(windows)]
        return Some(
            "if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { Write-Host 'OpenCode installs with npm, which this PC doesn''t have. Install Node.js from nodejs.org, then Install again.'; exit 1 }; npm install -g @opencode/cli",
        );
        #[cfg(unix)]
        Some("curl -fsSL https://opencode.ai/v2/install | bash")
    }

    /// `opencode upgrade` (opencode.ai/v2/docs/cli/commands); OpenCode 1's stays on 1 unless given
    /// `--major`, which OpenCode 2's refuses and a 1 before it lacks, so only where its help offers
    /// it; an older 1 first updates to the newest 1 [D2115].
    fn update(&self, exe: Option<&Path>) -> Option<&'static [&'static str]> {
        let offers = |e: &Path| {
            probe(e, Path::new("/"), &[], &["upgrade", "--help"], 10).is_ok_and(|o| {
                String::from_utf8_lossy(&[o.stdout, o.stderr].concat()).contains("--major")
            })
        };
        let old = exe
            .is_some_and(|e| version(e, Path::new("/")).is_ok_and(|v| before_2(&v)) && offers(e));
        Some(if old {
            &["upgrade", "--major"]
        } else {
            &["upgrade"]
        })
    }

    fn latest(&self) -> Option<String> {
        super::setup::npm_latest("@opencode/cli", "latest")
    }

    /// The frame of its mark (opencode.ai/favicon.svg), in the current colour, as the old app drew it [D123].
    fn mark(&self) -> Option<&'static str> {
        Some(include_str!("opencode/opencode.svg"))
    }

    /// Its own picker, every provider and method it offers (a subscription's sign-in, a device
    /// code or an API key), in its own prompt [D45, D51, D2078].
    fn sign_in(&self) -> Option<(&'static str, &'static [&'static str])> {
        Some(("Sign in", &["auth", "login", "--standalone"]))
    }

    fn sign_in_prompts(&self) -> bool {
        true
    }

    /// The variables its providers' keys are read from, as its last check found them, and the ones
    /// people most often use with it; a saved account wins over a variable.
    fn keys(&self) -> Vec<String> {
        let kept = std::fs::read_to_string(models::keys_file()).unwrap_or_default();
        let usual = [
            "ANTHROPIC_API_KEY",
            "OPENAI_API_KEY",
            "GOOGLE_GENERATIVE_AI_API_KEY",
            "GOOGLE_API_KEY",
            "GEMINI_API_KEY",
            "OPENROUTER_API_KEY",
            "GROQ_API_KEY",
            "DEEPSEEK_API_KEY",
            "MISTRAL_API_KEY",
            "XAI_API_KEY",
            "OPENCODE_API_KEY",
        ];
        (usual.into_iter().chain(kept.lines()))
            .map(String::from)
            .collect()
    }

    /// Signed in means a saved account (`auth list`); usable means `models` lists something for
    /// this folder: a saved or variable key, a local server it found, or its free models.
    fn check(&self, _spec: &Spec, exe: &Path, cwd: &Path) -> Result<Check, String> {
        let version = version(exe, cwd)?;
        // Every command here takes flags version 2 added; an older one answers them with its help.
        if before_2(&version) {
            return Err(format!(
                "This version of OpenCode ({version}) is too old. Brigadier needs OpenCode 2 or newer: update it, then check again."
            ));
        }
        let text = |args: &[&str]| -> Result<String, String> {
            let out = probe(exe, cwd, &self.keys(), args, 30)?;
            let said = String::from_utf8_lossy(&out.stdout).into_owned();
            match out.status.success() {
                true => Ok(said),
                false => Err(said + &String::from_utf8_lossy(&out.stderr)),
            }
        };
        // Each takes a second or two: asked side by side.
        let local = |id: &str| LOCAL.iter().any(|p| id.starts_with(&format!("{p}/")));
        let (bin, at, keys) = (exe.to_path_buf(), cwd.to_path_buf(), self.keys());
        let models = std::thread::spawn(move || models::list(&bin, &at, &keys, &local));
        let ask = ["auth", "list", "--format", "json", "--standalone"];
        let auth = text(&ask);
        let models = models.join().map_err(|_| "model list panicked")?;
        // On OpenCode's first run, two at once race through its setup and one exits early: asked again alone.
        let auth = auth.or_else(|_| text(&ask))?;
        let models = models.or_else(|_| models::list(exe, cwd, &self.keys(), &local))?;
        let auth: Value =
            serde_json::from_str(&auth[auth.find('[').unwrap_or(0)..]).unwrap_or_default();
        let saved: Vec<&str> = auth
            .as_array()
            .into_iter()
            .flatten()
            // A key read from the environment is listed too, but saves nothing: not a sign-in.
            .filter(|p| {
                p["connections"]
                    .as_array()
                    .is_some_and(|c| c.iter().any(|c| c["type"] != "environment"))
            })
            .map(|p| s(p, &["name"]))
            .collect();
        let plan = (models.iter().any(|m| m.id.starts_with("opencode-go/"))).then(|| "Go".into());
        let who = super::Who {
            plan,
            ..Default::default()
        };
        Ok(Check {
            version,
            signed_in: Some(!saved.is_empty()),
            how: saved.join(", "),
            who,
            logins: saved.iter().map(|n| n.to_string()).collect(),
            models,
            ..Default::default()
        })
    }

    /// None: its own keeps too little, so each crossing rebirths, it only nets one turn [D132].
    fn compactions(&self) -> u64 {
        0
    }
    fn per_turn(&self) -> bool {
        false
    }
    /// Its own inbox is the strip (research/opencode §2) [D65 Q19].
    fn inbox(&self) -> bool {
        true
    }
    /// Its PTY daemon, started at the first shell command; the commands run under it.
    fn helpers(&self) -> &[&str] {
        &["opencode-pty"]
    }
    /// Each line to the helper is one request to its server, applied only once its reply names it.
    fn acks(&self) -> bool {
        true
    }
    fn helper(&self, args: &[String]) -> Result<(), String> {
        server::run(args)
    }

    /// Its server runs in Brigadier's helper, on the session's level and model, with the
    /// session's grants [D159, D193]. Chat talks to it through the helper's stdin.
    fn launch(&self, spec: &Spec, resume: Option<&str>, text: Option<&str>) -> Launch {
        let exe = self.exe().unwrap_or_default().display().to_string();
        let env = self.env(spec);
        let helper = brigadier_frames::beside("brigadier");
        let argv = vec![
            helper.display().to_string(),
            "helper".into(),
            "opencode".into(),
            exe,
        ];
        let mut open = json!({"location": {"directory": spec.cwd}});
        if let Some(id) = resume {
            open["id"] = id.into();
        }
        let grants: Vec<Value> = (spec.grants.iter())
            .map(|g| json!({"action": g["cli"]["action"], "save": g["cli"]["save"]}))
            .collect();
        let w = crate::background::writable(spec);
        let mut lines = vec![json!({"open": open, "grants": grants, "writes": w, "must": true})];
        // With none picked, OpenCode's own default.
        lines.extend(model_ref(spec).map(|m| json!({"model": m, "must": true})));
        lines.extend(control::permissions(spec));
        lines.extend(text.map(|t| message(spec, t)));
        Launch {
            argv,
            env,
            keep_stdin: true,
            input: Some(lines.iter().map(|l| format!("{l}\n")).collect()),
        }
    }

    fn encode(&self, spec: &Spec, text: &str) -> String {
        format!("{}{}\n", control::redial(spec), message(spec, text))
    }

    /// Auto as its own per-tool rules [D130].
    fn can(&self) -> Can {
        Can {
            steer: true,
            stop: true,
            resume: true,
            levels: &["ask", "auto", "full"],
        }
    }

    /// A new model, effort or level goes to the idle session as its own requests, each confirmed
    /// before the message [D222].
    fn retune(&self, last: &Spec, next: &Spec) -> Retune {
        let mut lines = vec![];
        if (&last.model, &last.effort) != (&next.model, &next.effort) {
            lines.extend(model_ref(next).map(|m| json!({"model": m})));
        }
        if last.level != next.level {
            lines.push(json!({"permissions": rules(next)}));
        }
        if lines.is_empty() {
            return Retune::InMessage;
        }
        let ids: Vec<String> = lines
            .iter()
            .map(|_| format!("brigadier-{}", uuid()))
            .collect();
        let lines = lines.into_iter().zip(&ids).map(|(mut l, id)| {
            l["id"] = id.as_str().into();
            format!("{l}\n")
        });
        Retune::Confirm(Delivery::Stdin(lines.collect()), ids)
    }

    /// A control message as the helper's line, named by its command id [D159, D192, D193].
    fn control(&self, spec: &Spec, msg: &Value) -> Result<Delivery, String> {
        let r = &msg["request"];
        let mut line = match s(msg, &["kind"]) {
            "steer" => control::steer(spec, msg, &r["cli"]["session"]),
            "inbox" => json!({"inbox": {"of": msg["of"], "delivery": msg["delivery"]}}),
            "interrupt" => json!({"interrupt": true}),
            "stop_task" => json!({"prompt": stopped(spec, msg)}),
            "answer" if r["items"].is_array() => {
                json!({"form": {"session": r["cli"]["session"], "id": r["id"], "answer": answers(r, msg)}})
            }
            "answer" => {
                let mut p =
                    json!({"session": r["cli"]["session"], "id": r["id"], "decision": "once"});
                let mut line = json!({});
                match s(msg, &["decision"]) {
                    "allow" => {}
                    // Held by the helper for this session; its `always` saves lasting rules [D193].
                    "allowSession" if r["grant"].is_object() => {
                        line["grant"] =
                            json!({"action": r["cli"]["action"], "save": r["cli"]["save"]});
                    }
                    "deny" => {
                        p["decision"] = "reject".into();
                        p["message"] = super::denied(msg).into();
                    }
                    other => return Err(format!("no such decision here: {other:?}")),
                }
                line["permission"] = p;
                line
            }
            _ => control::other(msg)?,
        };
        line["id"] = spec.cid.clone().into();
        Ok(Delivery::Stdin(format!("{line}\n")))
    }

    fn fixed_commands(&self, cwd: Option<&Path>, _run: Option<&Spec>) -> Vec<Value> {
        commands::fixed(cwd)
    }

    fn command(&self, spec: &Spec, name: &str) -> Result<Delivery, String> {
        commands::command(spec, name)
    }

    fn mcp_servers(&self, folder: &Path) -> Vec<Value> {
        commands::mcp_servers(folder)
    }

    fn parse(&self, line: &str) -> Vec<Event> {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            return vec![Event::Unknown(line.into())];
        };
        if let Some(events) = events::server(&v) {
            return events;
        }
        // A turn of `run`, as sessions before its server logged them.
        let part = &v["part"];
        let mut events: Vec<Event> = v["sessionID"]
            .as_str()
            .map(|id| Event::Resume(id.into()))
            .into_iter()
            .collect();
        match s(&v, &["type"]) {
            "step_start" => events.push(Event::TurnStart),
            "step_finish" => {}
            "text" => events.push(Event::Text(s(part, &["text"]).into())),
            "tool_use" => events.extend(tool_use(part)),
            "error" => {
                events.push(events::refusal(&v["error"]).unwrap_or(Event::Unknown(line.into())))
            }
            _ => events.push(Event::Unknown(line.into())),
        }
        events
    }

    fn timing(&self) -> Timing {
        Timing {
            silent_ms: 20_000,
            stall_ms: 120_000,
            no_start_ms: 30_000,
        }
    }

    /// Its commands' output files, as the session recorded them, only ever in its shell folder;
    /// and the snapshot repo of the session's own worktree. One of a folder others use stays.
    fn external(&self, spec: &Spec, _resume: &str) -> Vec<PathBuf> {
        let mut files = vec![];
        let _ = crate::read(&spec.dir, |item| {
            if item["kind"] == "external" {
                files.push(PathBuf::from(s(item, &["path"])));
            }
        });
        files.retain(|p| {
            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
            let shell = p.parent().and_then(Path::parent).and_then(Path::file_name);
            let plain =
                (p.components()).all(|c| matches!(c, Component::RootDir | Component::Normal(_)));
            p.is_absolute()
                && plain
                && name.starts_with("sh_")
                && name.ends_with(".out")
                && shell == Some("shell".as_ref())
        });
        // The worktree its record holds, its own or one handed on to it [D1080].
        let made = (spec.dir.join("worktree.json").exists()).then(|| {
            brigadier_frames::canonical(&spec.dir)
                .unwrap_or(spec.dir.clone())
                .join("worktree")
        });
        if let Some(worktree) = crate::worktrees::folder(&spec.dir).or(made) {
            // Named by the SHA-1 of the worktree's real path, under each project's folder.
            let name = sha1(worktree.to_string_lossy().as_bytes());
            let projects = std::fs::read_dir(home_path(".local/share/opencode/snapshot"));
            let snapshots =
                (projects.into_iter().flatten().flatten()).map(|p| p.path().join(&name));
            files.extend(snapshots);
        }
        files
    }

    /// The cheapest its server lists on the session model's own provider, never a free one, which may
    /// keep what it's sent; None for a session on a free or local model [D1029].
    fn cheap(&self, current: Option<&str>, models: &[ModelInfo]) -> Option<String> {
        let provider = |id: &str| id.split_once('/').map(|(p, _)| p.to_string());
        let own = provider(current?)?;
        let priced = |id: &str| {
            models
                .iter()
                .find(|m| m.id == id)?
                .cost
                .filter(|c| *c > 0.0)
        };
        priced(current?)?;
        (models.iter())
            .filter(|m| provider(&m.id).as_ref() == Some(&own))
            .filter_map(|m| Some((m, m.cost.filter(|c| *c > 0.0)?)))
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(m, _)| m.id.clone())
    }

    /// Its log and its commands' output files, in the session's own data folder: nothing reads
    /// them once it stops, and a restored session makes them again.
    fn scratch(&self, spec: &Spec, _resume: &str) -> Vec<PathBuf> {
        let data = spec.dir.join("runtime/opencode");
        vec![data.join("log"), data.join("shell")]
    }

    /// Deletes the session and its child sessions from OpenCode's store; one already gone counts
    /// as deleted. Never touches credentials or other sessions.
    fn forget(&self, spec: &Spec, resume: &str) -> Result<(), String> {
        match self.run(spec, &["session", "delete", resume]) {
            Err(e) if !e.contains("Session not found") => Err(format!("OpenCode: {}", e.trim())),
            _ => Ok(()),
        }
    }

    fn can_cut(&self, cut: &Cut) -> bool {
        cut.dropped.start.is_some()
    }

    fn rewind(&self, spec: &Spec, resume: &str, cut: &Cut) -> Result<Rewound, Failed> {
        rewind::cut(self.exe(), self.env(spec), spec, resume, cut)
    }

    fn landed(&self, spec: &Spec, resume: &str, cut: &Cut, _at: u64) -> Landing {
        rewind::landed(self.exe(), self.env(spec), spec, resume, cut)
    }

    fn lost(&self, _spec: &Spec, resume: &str) -> bool {
        record::lost(resume)
    }

    fn transcript(&self, spec: &Spec, resume: &str) -> Option<(u64, u64)> {
        record::counts(self, spec, resume)
    }
}
