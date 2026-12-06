//! Scripted turn directives for the drills and demos.

use super::{Agent, emit, limited, now, out, own_session, sh, sleeper};
use serde_json::json;
use std::process::{Command, Stdio};
use std::time::Duration;
use std::{env, fs, process, thread};

/// The directives that call a tool, each first put to Brigadier's tool hook as a real CLI's
/// PreToolUse is [repo-merge D92].
const TOOLS: &[&str] = &[
    "draft",
    "write",
    "shell",
    "brigadier",
    "out",
    "test",
    "tree",
    "serve",
    "server",
    "agent",
    "bgagent",
    "tool_sleep",
    "approve",
    "cargo",
    "image",
    "ask",
    "bg",
    "escape",
    "detach",
    "mcp",
    "mcpx",
    "build",
];

/// The tool hook's refusal, as `brigadier hook tool` gives it; none while no summary flag is there.
fn vetoed() -> Option<String> {
    let dir = env::var_os("BRIGADIER_SESSION")?;
    fs::exists(std::path::Path::new(&dir).join("summarizing"))
        .ok()?
        .then_some(())?;
    let out = Command::new("brigadier")
        .args(["hook", "tool"])
        .stdin(Stdio::null())
        .output();
    // A hook that can't run refuses, as Claude's `onFailure: "block"` does.
    out.map_or(Some("the tool hook didn't run".into()), |o| {
        (o.status.code() != Some(0)).then(|| String::from_utf8_lossy(&o.stderr).trim().into())
    })
}

impl Agent {
    /// A summary turn's words with the directives a `summary` mark in its home holds (`slow:N`, a
    /// tool's, `exit:1`): Brigadier's own prompt has none of its own [repo-merge D92].
    pub(super) fn summary_mark(&self, text: &str) -> Option<String> {
        let summary = text.starts_with("Brigadier renews this conversation next.");
        let mark = fs::read_to_string(self.home.join("summary")).ok()?;
        summary.then(|| format!("{text} {mark}"))
    }

    /// A summary turn's reply: the `summary.md` in its home, as the drills plant it, true lines
    /// and false ones [repo-merge D85].
    pub(super) fn summary_text(&self, text: &str) -> Option<String> {
        let summary = text.starts_with("Brigadier renews this conversation next.");
        summary.then(|| fs::read_to_string(self.home.join("summary.md")).ok())?
    }

    /// A summary turn's reply as Claude may give it: a text per block a `<block>` line ends.
    pub(super) fn say_summary(&self, text: &str) {
        match text.contains("\n<block>\n") {
            true => {
                emit(json!({"t": "says", "texts": text.split("\n<block>\n").collect::<Vec<_>>()}))
            }
            false => self.say(text),
        }
    }

    /// Acts out one directive. False when the turn ended inside it.
    pub(super) fn directive(&mut self, name: &str, n: u64, word: &str, done_before: u64) -> bool {
        let left = n.saturating_sub(done_before);
        if TOOLS.contains(&name)
            && let Some(why) = vetoed()
        {
            self.say(&format!("tool {word} refused: {why}"));
            return true;
        }
        match name {
            "say" => (0..n).for_each(|i| self.say(&format!("line {i}"))),
            // `draft`: Brigadier's own `show_draft` for Lucia; `draft:1` the same as a fence [D529].
            "draft" => {
                let msg = json!({"to": "Lucia · DM", "state": "draft", "text": format!("Hi Lucia,\nit ships on {}.", self.tools)});
                self.tools += 1;
                let id = format!("tl{}-{}", self.tools, now());
                if n == 1 {
                    self.say(&format!("```brigadier-message\n{msg}\n```"));
                } else {
                    emit(
                        json!({"t": "tool", "id": id, "name": "show_draft", "server": "brigadier", "input": msg}),
                    );
                    emit(json!({"t": "tool_done", "id": id, "output": "Shown to the user."}));
                }
            }
            "recall" => self.say(&format!("I remember: {}", self.conv().join(" | "))),
            "write" => {
                let file = word.split_once(':').map_or("", |w| w.1);
                let turn = self.conv().len();
                // An edit step around the write, the way a real CLI reports a file change [D1134].
                self.tools += 1;
                let id = format!("tl{}-{}", self.tools, now());
                let change = if fs::exists(file).unwrap_or(false) {
                    "modified"
                } else {
                    "added"
                };
                self.note(&format!("tool {word}"));
                emit(
                    json!({"t": "tool", "id": id, "name": "write", "path": file, "change": change}),
                );
                let ok = fs::write(file, format!("written in turn {turn}\n")).is_ok();
                self.note(&format!("finished {word}"));
                emit(json!({"t": "tool_done", "id": id, "ok": ok}));
                self.say(&format!("wrote {file}"));
            }
            // A file changed through a shell command, with no edit step, as `>>` in a real CLI [D1187].
            "shell" => {
                let file = word.split_once(':').map_or("", |w| w.1);
                let line = format!("written by a shell in turn {}", self.conv().len());
                if !self.tool(
                    word,
                    0,
                    done_before,
                    true,
                    &format!("echo '{line}' >> '{file}'"),
                ) {
                    return false;
                }
                self.say(&format!("ran a shell command on {file}"));
            }
            // `brigadier:read+s1+--user`: its session's `brigadier` as a shell step, `+` for each
            // space, then says what it printed, as an agent quotes it [D2026].
            "brigadier" => {
                let cmd = format!("brigadier {}", word[10..].replace('+', " "));
                self.tools += 1;
                let id = format!("tl{}-{}", self.tools, now());
                emit(json!({"t": "tool", "id": id, "name": "shell", "command": cmd}));
                let out = sh().arg("-c").arg(&cmd).output();
                let (ok, text) = match out {
                    Ok(o) => (o.status.success(), [o.stdout, o.stderr].concat()),
                    Err(e) => (false, e.to_string().into_bytes()),
                };
                emit(json!({"t": "tool_done", "id": id, "ok": ok}));
                // A start isn't quoted, so one message's starts stay one "started working" row.
                if !(ok && word[10..].starts_with("start+")) {
                    self.say(String::from_utf8_lossy(&text).trim_end());
                }
            }
            // `says:N`: N texts of 1 KiB in one output line, as a CLI's message of several blocks.
            "says" => {
                let texts: Vec<String> = (0..n)
                    .map(|i| format!("part {i} {}", "x".repeat(1000)))
                    .collect();
                emit(json!({"t": "says", "texts": texts}));
            }
            // `final:N`: the turn ends on one output line of N texts, its answer the last.
            "final" => {
                let mut texts: Vec<String> =
                    (1..n).map(|i| format!("note {i} on the way")).collect();
                texts.push("the final answer".into());
                emit(json!({"t": "says", "texts": texts}));
                emit(json!({"t": "mark", "end": self.conv().len().to_string()}));
                emit(json!({"t": "done"}));
                return false;
            }
            // `out:N`: a passing shell step with N KiB of numbered output, for reads that give it whole.
            "out" => {
                self.tools += 1;
                let id = format!("tl{}-{}", self.tools, now());
                emit(json!({"t": "tool", "id": id, "name": "shell", "command": "cat big.log"}));
                let output: String = (0..n * 16).map(|i| format!("{i:063}\n")).collect();
                emit(json!({"t": "tool_done", "id": id, "ok": true, "output": output}));
            }
            // `test:N`: a test run whose CLI reports exit N [D1188].
            "test" => {
                self.tools += 1;
                let id = format!("tl{}-{}", self.tools, now());
                emit(json!({"t": "tool", "id": id, "name": "shell", "command": "cargo test"}));
                emit(json!({"t": "tool_done", "id": id, "ok": n == 0, "exit": n}));
                // A step after it begins a later millisecond, as a real one would: "changed since"
                // needs an edit that began after the run ended [D1192].
                std::thread::sleep(std::time::Duration::from_millis(2));
            }
            "tree" => {
                let cmd = format!("sleep {left} & sleep {left} & wait");
                if !self.tool(word, n, done_before, false, &cmd) {
                    return false;
                }
            }
            // `build:N`: N seconds of a build's steps, short programs and 1.2 s ones, one at a time.
            "build" => {
                let cmd = format!(
                    "end=$((SECONDS+{left})); while [ $SECONDS -lt $end ]; do true; cat /dev/null; sleep 1.2; done"
                );
                if !self.tool(word, n, done_before, false, &cmd) {
                    return false;
                }
            }
            "mcp" | "mcpx" => self.mcp(n, name == "mcp"),
            // `serve:N`: a shell step that starts `sleep N` and leaves it running, as a dev server [D105].
            "serve" => {
                self.tools += 1;
                let id = format!("tl{}-{}", self.tools, now());
                let cmd = format!("sleep {n}");
                emit(json!({"t": "tool", "id": id, "name": "shell", "command": cmd}));
                let started = sh()
                    .arg("-c")
                    .arg(&cmd)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn();
                emit(json!({"t": "tool_done", "id": id, "ok": started.is_ok()}));
            }
            // `server:PORT`: a dev server left running on PORT, its address in the step's output (the New tab's Local servers) [D508].
            "server" => {
                self.tools += 1;
                let id = format!("tl{}-{}", self.tools, now());
                let cmd = format!("python3 -m http.server {n} --bind 127.0.0.1");
                emit(json!({"t": "tool", "id": id, "name": "shell", "command": cmd}));
                let started = sh()
                    .arg("-c")
                    .arg(&cmd)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn();
                let output = format!("\x1b[32m  ➜  Local:\x1b[0m   http://localhost:{n}/\n");
                emit(json!({"t": "tool_done", "id": id, "ok": started.is_ok(), "output": output}));
            }
            // `agent:N`: a subagent that takes N one-second steps of its own, then answers [D78];
            // `bgagent:N` runs it in the background, past its turn's end, and wakes itself on its end
            // as Claude's CLI does [D114, D106].
            "agent" | "bgagent" => {
                self.tools += 1;
                let id = format!("ag{}-{}", self.tools, now());
                emit(json!({"t": "tool", "id": id, "agent": "Find the parser"}));
                let run = move || {
                    for i in 0..n {
                        let step = format!("{id}-{i}");
                        emit(
                            json!({"t": "tool", "id": step, "name": "shell", "command": format!("rg parser crates/{i}"), "parent": id}),
                        );
                        thread::sleep(Duration::from_secs(1));
                        emit(json!({"t": "tool_done", "id": step, "ok": true, "parent": id}));
                    }
                    emit(
                        json!({"t": "tool_done", "id": id, "ok": true, "output": "The parser is in crates/core/src/norm.rs."}),
                    );
                };
                if name == "agent" {
                    run();
                } else {
                    thread::spawn(move || {
                        run();
                        emit(json!({"t": "turn"}));
                        emit(
                            json!({"t": "say", "text": "The subagent found it: the parser is in crates/core/src/norm.rs."}),
                        );
                        emit(json!({"t": "done"}));
                    });
                }
            }
            "tool_sleep" => {
                if !self.tool(word, n, done_before, true, &format!("sleep {left}")) {
                    return false;
                }
            }
            "approve" => {
                if !self.approve(n) {
                    return false;
                }
            }
            "cargo" => {
                let cargo = env::var("FAKE_CARGO").unwrap_or_else(|_| "cargo".into());
                let manifest = env::var("FAKE_CARGO_MANIFEST").unwrap_or_default();
                let target = self.home.join("target");
                let cmd = format!(
                    "end=$(( $(date +%s) + {left} )); while [ $(date +%s) -lt $end ]; do nice -n 15 '{cargo}' build -q --offline -j1 --manifest-path '{manifest}' --target-dir '{}' >/dev/null 2>&1; '{cargo}' clean -q --offline --manifest-path '{manifest}' --target-dir '{}' >/dev/null 2>&1; done",
                    target.display(),
                    target.display()
                );
                if !self.tool(word, n, done_before, false, &cmd) {
                    return false;
                }
            }
            "hang" => thread::sleep(Duration::from_secs(n)),
            // `image:<file>`: an image tool's run, kept in the session's attachments as a real
            // CLI's helper keeps it [D289]: its tile shows for N seconds (4 unsaid), then the file.
            "image" => {
                let file = word.split_once(':').map_or("", |w| w.1);
                self.tools += 1;
                let id = format!("iimg{}-{}", self.tools, now());
                emit(json!({"t": "image", "id": id, "progress": "running"}));
                thread::sleep(Duration::from_secs(if n > 1 { n } else { 4 }));
                let name = std::path::Path::new(file)
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string());
                let kept =
                    (env::var_os("BRIGADIER_SESSION").zip(name.clone())).and_then(|(dir, name)| {
                        let to = std::path::Path::new(&dir).join("attachments").join(&id);
                        fs::create_dir_all(&to)
                            .and_then(|_| fs::copy(file, to.join(&name)))
                            .ok()
                    });
                match kept {
                    Some(_) => emit(
                        json!({"t": "image", "id": id, "progress": "done", "attachment": id, "name": name}),
                    ),
                    None => emit(
                        json!({"t": "image", "id": id, "progress": "failed", "error": "failed"}),
                    ),
                }
            }
            "ask" => {
                self.waiting = true;
                let mut ask = json!({"t": "ask", "id": format!("q{}", now()), "text": "Proceed with the change?"});
                // `ask:N`: a round of N questions, each a shape a CLI's question tool can take [D177].
                if n > 1 {
                    let shapes = [
                        json!({"text": "Which package manager should the scripts use?", "options": [{"label": "pnpm", "description": "Already in the lockfile."}, {"label": "npm"}, {"label": "yarn"}], "recommended": 0, "multiSelect": false}),
                        json!({"text": "Which checks should run before each push?", "options": [{"label": "Typecheck"}, {"label": "Lint"}, {"label": "Bundle check"}], "recommended": null, "multiSelect": true}),
                        json!({"text": "What should the new command be called?", "options": [], "recommended": null, "multiSelect": false}),
                    ];
                    ask["title"] = "Release setup".into();
                    ask["items"] = (0..n as usize).map(|k| shapes[k % 3].clone()).collect();
                }
                emit(ask);
                return false;
            }
            "limit" if !limited() => {}
            // `limit:N` resets in N seconds, a minute without one.
            "limit" => {
                limit(if n > 0 { n } else { 60 });
                return false;
            }
            // `bare429`: a limit its CLI gives no time for [D74, D182].
            "bare429" if limited() => {
                emit(json!({"t": "error", "code": 429, "message": "rate limited"}));
                emit(json!({"t": "done", "ok": false}));
                return false;
            }
            "auth" => {
                emit(json!({"t": "error", "code": 401, "message": "login expired"}));
                emit(json!({"t": "done", "ok": false}));
                return false;
            }
            // `stepstart`: a start mid-turn, as OpenCode's `run` says at each step [D92].
            "stepstart" => emit(json!({"t": "turn"})),
            // `/compact`, as Brigadier's cycle sends Claude Code's own command [D31].
            "compact" | "/compact" => emit(json!({"t": "compact"})),
            // `ctx:N`: its context now holds N thousand tokens [D88].
            "ctx" => emit(json!({"t": "context", "used": n * 1000})),
            // `todo:N`: its to-do list of N steps, the first done and the next under way [D144].
            "todo" => emit(
                json!({"t": "plan", "steps": (0..n).map(|i| json!({"text": format!("Step {}", i + 1),
                "status": match i { 0 => "completed", 1 => "in_progress", _ => "pending" }})).collect::<Vec<_>>()}),
            ),
            // The notices' signals [D487]: its own retries, a reroute, a turn failing for a cause,
            // a reply held for checks, an action its rule turned down.
            "retry" => {
                for attempt in 1..=n.max(1) {
                    emit(
                        json!({"t": "retry", "attempt": attempt, "max": n.max(1), "at": now() + 2_000}),
                    );
                    thread::sleep(Duration::from_secs(2));
                }
            }
            "reroute" => emit(json!({"t": "reroute", "from": "fake-large", "to": "fake-small"})),
            "check" => {
                emit(json!({"t": "check", "on": true}));
                thread::sleep(Duration::from_secs(n.max(1)));
                emit(json!({"t": "check", "on": false}));
            }
            "deny" => emit(json!({"t": "deny"})),
            // Its account's usage file as it reads now, reported as a CLI reports it mid-run [D2039].
            "usage" => {
                let file = env::var("FAKE_USAGE").unwrap_or_default();
                let windows: serde_json::Value = fs::read(file)
                    .ok()
                    .and_then(|b| serde_json::from_slice(&b).ok())
                    .unwrap_or_default();
                emit(json!({"t": "limits", "windows": windows}));
            }
            why @ ("overload" | "timeout" | "bad" | "nomodel" | "blocked" | "unsafe" | "review"
            | "fail") => {
                let (why, message) = match why {
                    "overload" => ("capacity", "The model is overloaded (529)."),
                    "timeout" => ("timeout", "The request timed out."),
                    "bad" => ("", "Invalid request (400): messages must not be empty."),
                    "nomodel" => ("model", "Model fake-large not found."),
                    "blocked" => ("blocked", "The reply was withheld by a content filter."),
                    "unsafe" => ("ended", "This conversation was ended by a safety check."),
                    "review" => ("review", "Too many actions were denied."),
                    _ => ("", "The agent stopped: its connection closed."),
                };
                emit(json!({"t": "fail", "why": why, "message": message}));
                emit(json!({"t": "done", "ok": false}));
                return false;
            }
            // `apierr:` then claude, claude-other, codex or opencode: that agent's own API error [D339].
            "apierr" => {
                api_error(word.split_once(':').map_or("", |w| w.1));
                return false;
            }
            "unknown" => {
                emit(json!({"t": "mystery", "x": 1}));
                out(b"garbage <<<");
            }
            "badutf8" => out(&[0xff, 0xfe, b'o', b'k']),
            "bigline" => out(json!({"t": "say", "text": "x".repeat((n << 20) as usize)})
                .to_string()
                .as_bytes()),
            "bg" => drop(
                sleeper(&n.to_string())
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn(),
            ),
            "escape" => drop(own_session(sleeper("300").stdout(Stdio::null())).spawn()),
            // A shell step that double-forks into a session of its own, as a daemon does (port phase 3).
            "detach" => {
                self.tools += 1;
                let id = format!("tl{}-{}", self.tools, now());
                let cmd = r#""$0" hold "$1" </dev/null >/dev/null 2>&1 &"#;
                emit(json!({"t": "tool", "id": id, "name": "shell", "command": cmd}));
                let home = env::args().skip_while(|a| a != "--home").nth(1);
                let mut sh = sh();
                sh.args(["-c", cmd])
                    .arg(env::current_exe().unwrap_or_default())
                    .arg(home.unwrap_or_default())
                    .stdin(Stdio::null());
                let ran = own_session(&mut sh).status();
                emit(json!({"t": "tool_done", "id": id, "ok": ran.is_ok()}));
            }
            "exit" => process::exit(n as i32),
            "continue" => {
                if let Some((d, done)) = self.pending() {
                    let (name, n) = d
                        .split_once(':')
                        .map_or((d.as_str(), 0), |(a, b)| (a, b.parse().unwrap_or(0)));
                    let name = name.to_string();
                    return self.directive(&name, n, &d, done);
                }
            }
            _ => {}
        }
        true
    }
}

/// A turn failing as each agent's CLI reports an API error, in its own lines, through its own
/// parser (the fake's `as`): Claude's API error message and failed result, for no connection or a
/// bad request; Codex's failed turn; OpenCode's failed execution.
/// A turn at its usage limit, resetting in `secs`: when, as some CLIs say, the time its own message names.
pub(super) fn limit(secs: u64) {
    limit_at(now() + secs * 1000);
}

/// A turn at its usage limit, resetting at `at` (ms).
pub(super) fn limit_at(at: u64) {
    let secs = at.saturating_sub(now()) / 1000;
    let message = format!("rate limited, try again in {secs}s");
    emit(json!({"t": "error", "code": 429, "message": message, "resets": at}));
    emit(json!({"t": "done", "ok": false}));
}

pub(super) fn api_error(shape: &str) {
    let dns = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)";
    let bad = r#"API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"messages.1.content.0: unexpected tool_use_id"}}"#;
    let claude = |error: &str, text: &str| {
        let said = json!({"type": "assistant", "parent_tool_use_id": null, "error": error,
            "message": {"model": "<synthetic>", "content": [{"type": "text", "text": text}]}});
        let ended = json!({"type": "result", "subtype": "success", "is_error": true, "result": text, "usage": {}});
        vec![said, ended]
    };
    let lines = match shape {
        "codex" => vec![
            json!({"method": "turn/completed", "params": {"turn": {"id": "t1", "status": "failed",
            "error": {"message": "stream disconnected before completion: error sending request for url (https://api.openai.com/v1/responses)",
                      "codexErrorInfo": "responseStreamDisconnected"}}}}),
        ],
        "opencode" => vec![json!({"type": "session.execution.failed", "data": {"error":
            {"type": "provider.transport", "message": "Unable to connect. Is the computer able to access the url?"}}})],
        "claude-other" => claude("invalid_request", bad),
        _ => claude("server_error", dns),
    };
    let backend = shape.split('-').next().unwrap_or("claude");
    for line in lines {
        emit(json!({"t": "as", "backend": backend, "line": line.to_string()}));
    }
}
