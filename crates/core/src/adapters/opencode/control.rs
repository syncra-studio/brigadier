//! What OpenCode's server is told: the model, the level as its permission rules, messages and
//! answers.

use super::super::{ModelInfo, s};
use crate::Spec;
use serde_json::{Value, json};

mod naked;

/// The rule files [D11]: its config folder is the session's own and the project's and
/// `~/.claude`'s are off (`naked`), so OpenCode loads none itself. Its own order: the user's
/// AGENTS.md, else `~/.claude/CLAUDE.md`; each folder's AGENTS.md, else CLAUDE.md.
pub fn rule_files(spec: &Spec) -> String {
    use crate::standing::rules;
    let home = crate::adapters::home_path;
    let global = [
        home(".config/opencode/AGENTS.md"),
        home(".claude/CLAUDE.md"),
    ];
    let on = crate::writer::switch;
    let own = rules::project(&rules::home(spec).0, &["AGENTS.md", "CLAUDE.md"]);
    let own = own.into_iter().filter(|_| on("project_rules"));
    let global = global
        .into_iter()
        .filter(|p| on("global_rules") && p.is_file());
    let picks: Vec<_> = (global.take(1)).chain(own).map(|p| (p, false)).collect();
    rules::text(&rules::gather(&picks, &|_| false))
}

/// Its inline config: the instructions file, and its compaction past the ceiling only, so
/// Brigadier's cycle comes first and its own catches one turn that keeps growing: the room its
/// model's window leaves above 1.2 × its line, never under 10% [D31; D65 Q13], else 10%; in the
/// turn, as one counted path (proposed) [D31, D64]; in its own config folder (`naked`), with
/// Brigadier's guard last [D28].
pub fn config(spec: &Spec, style: &std::path::Path, env: &mut Vec<(String, String)>) -> Value {
    let mut config =
        json!({"instructions": [style.display().to_string()], "compaction": {"auto": false}});
    // A percentage buffer is 2.2.5's: an older one keeps no compaction of its own [D88].
    if super::super::setup::newer(&crate::cli_version(spec, &super::OpenCode), "2.2.4") {
        // shortcut: a model picked live keeps the buffer its launch's window gave (OpenCode's
        // config is read at start); one with a smaller window ignores a buffer it can't leave
        // and keeps OpenCode's own 15%. Upgrade once OpenCode takes config changes live.
        let window = spec
            .model
            .as_deref()
            .and_then(|m| crate::rebirth::window(spec, "opencode", m));
        let buffer = window.map_or(json!("10%"), |w| {
            json!(w - crate::rebirth::ceiling(Some(w)))
        });
        config["compaction"] = json!({"auto": true, "background": false});
        // A summary turn has none: OpenCode's own buffer.
        if !spec.opts.contains_key("summary") {
            config["compaction"]["buffer"] = buffer;
        }
    }
    // Its to-do tool, an experimental flag (packages/schema/src/config/flag.ts) [D104, D116].
    config["experimental"] = json!({"todo": crate::rebirth::todo()});
    // Where a rule names OpenCode, its subagent-mode agents start on the session's model and
    // capped effort; its task tool can still name others [D376].
    if let Some(model) = spec.model.as_deref().filter(|_| spec.ruled.touched) {
        let mut agent = json!({"model": model});
        if let Some(e) = &spec.effort {
            agent["variant"] = e.as_str().into();
        }
        config["agent"] = json!({"general": agent, "explore": agent});
    }
    // Every launch is naked, a lead's too [D58]: none of the user's own servers, the library
    // alone, the CLI's own built-in skills and commands kept [D60, D62].
    naked::launch(spec, &mut config, env);
    // The library's local servers start on first use through `brigadier mcp`, as on Claude and
    // Codex [D209]: OpenCode starts every one it's given with the session, and keeps it.
    if let Some(kit) = crate::library::kit(spec, &[], true) {
        // The user's own config alone: a project's names programs, and the naked launch reads none.
        let user = super::super::home_path(".config/opencode");
        let own = super::commands::mcp_servers(&user);
        library(&mut config, &kit, &own);
    }
    naked::guard(spec, &mut config);
    config
}

/// The library [D2043]: its skills' folder, which outranks the user's own of a name
/// (opencode.ai/docs/skills#precedence), its local servers by their Brigadier names, and the
/// user's own copy of each server off for this session (opencode.ai/docs/mcp-servers) [D407].
fn library(config: &mut Value, kit: &crate::library::Kit, own: &[Value]) {
    // After a skill run's own folder, which the library mustn't replace [D60].
    let mut skills = config["skills"].as_array().cloned().unwrap_or_default();
    skills.push(json!(kit.skills));
    config["skills"] = skills.into();
    let mut mcp = serde_json::Map::new();
    let (mut given, off) = crate::library::split(&kit.servers, own);
    // `brigadier mcp` doesn't reach a mod's.
    let mods = |s: &Value| s["key"].as_str().is_some_and(|k| k.starts_with("mod:"));
    given.retain(|s| {
        crate::adapters::guard::browser::competes(s).is_none() && (s["to"].is_string() || mods(s))
    });
    // The user's own copy a found server yields to, its env and headers too: the naked launch
    // reads no config of theirs [D62, D64].
    let kept = own.iter().filter(|o| {
        o["url"].is_string()
            && (kit.servers.iter()).any(|s| crate::library::keeps(s) && crate::library::same(o, s))
            && crate::adapters::guard::browser::competes(o).is_none()
    });
    for o in kept {
        let entry = json!({"type": "remote", "url": o["url"], "headers": o["headers"].as_object().cloned().unwrap_or_default()});
        // Read twice (its folder is the user's), the first of a name stands.
        mcp.entry(o["name"].as_str().unwrap_or("").to_string())
            .or_insert(entry);
    }
    for s in &given {
        let name = crate::library::named(s["name"].as_str().unwrap_or(""));
        // A remote one through the proxy, its own OAuth off; one only each agent signs in to keeps it.
        if s["to"].is_string() {
            let mut remote = json!({"type": "remote", "url": s["to"], "headers": s["headers"]});
            if s["sign_in"] != "cli" {
                remote["oauth"] = false.into();
            }
            mcp.insert(name, remote);
            continue;
        }
        let args = s["args"].as_array().cloned().unwrap_or_default();
        let command: Vec<Value> = std::iter::once(s["command"].clone()).chain(args).collect();
        let env = s["env"].as_object().cloned().unwrap_or_default();
        mcp.insert(
            name,
            json!({"type": "local", "command": command, "environment": env}),
        );
    }
    for name in off {
        // Off whether its entry is replaced or merged: a stub that never connects.
        let off = json!({"type": "local", "command": ["true"], "disabled": true});
        mcp.insert(name, off);
    }
    config["mcp"] = json!({ "servers": mcp });
}

/// A model from its server's list, as the old app read it: its name, its variants as its efforts,
/// and images where its input names them or says nothing [D2098].
/// `images`: whether its server has an image model, by which it makes images [D331].
pub fn model_info(m: &Value, local: &impl Fn(&str) -> bool, images: Option<bool>) -> ModelInfo {
    let id = format!("{}/{}", s(m, &["providerID"]), s(m, &["id"]));
    let input = m["capabilities"]["input"].as_array();
    let variants = m["variants"].as_array().into_iter().flatten();
    let mut efforts: Vec<String> = variants
        .filter_map(|v| v["id"].as_str().map(String::from))
        .collect();
    super::super::sort_efforts(&mut efforts);
    ModelInfo {
        name: m["name"].as_str().unwrap_or(&id).into(),
        efforts,
        images: Some(input.is_none_or(|i| i.is_empty() || i.iter().any(|x| x == "image"))),
        window: window(m),
        draws: super::image::draws(m, images),
        cost: (m["cost"][0]["input"]
            .as_f64()
            .zip(m["cost"][0]["output"].as_f64()))
        .map(|(i, o)| i + o),
        // A server of the user's own on this computer, whatever it's named.
        ..ModelInfo::plain(
            &id,
            local(&id) || crate::agent::local_address(s(m, &["settings", "baseURL"])),
        )
    }
}

/// The window OpenCode's own compaction measures: its input limit where smaller (gpt-6-luna:
/// 922k of 1.05M), so the buffer left above the line is left where it counts [D31].
pub fn window(m: &Value) -> Option<u64> {
    let limit = |k: &str| m["limit"][k].as_u64().filter(|&n| n > 0);
    ["input", "context"].into_iter().filter_map(limit).min()
}

/// The model picked, as its server names it: `provider/model`, the effort as its variant.
pub fn model_ref(spec: &Spec) -> Option<Value> {
    let model = spec.model.as_deref()?;
    let (provider, id) = model.split_once('/').unwrap_or(("opencode", model));
    let mut r = json!({"id": id, "providerID": provider});
    if let Some(e) = &spec.effort {
        r["variant"] = e.as_str().into();
    }
    Some(r)
}

/// Commands Auto still asks before: destructive ones, in any folder `-C` names, and network
/// installs [D130, C82]. A plain curl runs; one piped into a shell asks, as OpenCode checks each
/// part of a pipe [D152]. A tool server's tool asks too, however its call is written.
const RISKY: &str = concat!(
    "rm *|rmdir *|sudo *|dd *|mkfs*|chmod -R *|chown *|kill *|pkill *|killall *|git push*|",
    "git reset --hard*|git clean *|git checkout -- *|git -C * push*|git -C * reset --hard*|git -C * clean *|",
    "git -C * checkout -- *|sh|bash|zsh|sh -s *|bash -s *|npx *|bunx *|bun x *|",
    "uvx *|pnpm dlx *|yarn dlx *|npm exec *|pipx *|uv tool *|npm install*|npm i *|npm add *|pnpm add *|pnpm install *|yarn add *|bun add *|pip install *|",
    "pip3 install *|uv add *|cargo install *|brew install *|gem install *|",
    "*mcp?*call*|*mcp*$*|*brigadier $*|*brigadier ?$*|*xargs*brigadier*",
);

/// A summary turn's rules [D92]: the level's, then every tool denied, so OpenCode offers it none
/// and refuses any call before it runs; the helper puts the level's back before the next message.
pub fn veto(spec: &Spec) -> Option<Value> {
    spec.opts.contains_key("summary").then_some(())?;
    Some(json!({"permissions": denied(&rules(spec)), "veto": true, "must": true}))
}

/// `rules` with every tool denied after them.
pub fn denied(rules: &Value) -> Value {
    let mut all = rules.as_array().cloned().unwrap_or_default();
    all.push(json!({"action": "*", "resource": "*", "effect": "deny"}));
    all.into()
}

/// The level's rules at a launch, and a summary turn's veto after them.
pub fn permissions(spec: &Spec) -> Vec<Value> {
    let rules = json!({"permissions": rules(spec), "must": true});
    std::iter::once(rules).chain(veto(spec)).collect()
}

/// The Auto rules that ask for a command naming an absolute, home or `..` path [D130].
#[cfg(not(windows))]
pub(super) const PATHS: &[&str] = &["* /*", "* ~*", "*..*"];
#[cfg(windows)]
pub(super) const PATHS: &[&str] = &["*/*", "*~*", "*..*", "*:*", "*%*%*", "*$*", "*`*"];

/// A level as its permission rules, the last match winning [D175]. Ask (proposed): it reads,
/// searches, asks questions and keeps its to-do list freely [D116], and asks before anything else
/// and before reading secrets. Auto, on OpenCode's own per-tool rules: it also edits, runs commands,
/// fetches pages and starts its subagents in the project unasked; outside the project, destructive
/// commands and network installs still ask [D130].
pub fn rules(spec: &Spec) -> Value {
    let rule = |action: &str, resource: &str, effect: &str| json!({"action": action, "resource": resource, "effect": effect});
    // A folder chat reads the repos where they are and never edits them there, at every level,
    // after the level's own rules so they win [D494]. Reads stay the level's: secrets still ask.
    let folder = crate::folder::of(spec).map(|p| format!("{}/*", p.folder));
    let folder = (folder.iter()).flat_map(|f| {
        [("external_directory", "allow"), ("edit", "deny")].map(|(a, e)| rule(a, f, e))
    });
    // The desktop app's synced computer-use skill, found by OpenCode in ~/.claude/skills, says
    // computer use is missing; here it's `brigadier computer` [D922].
    let folder = folder.chain([rule("skill", "computer-use", "deny")]);
    // Its own skills the library holds off here (opencode.ai/docs/skills#permissions).
    let hidden = crate::library::hidden(&crate::data_of(spec), crate::library::scope(spec));
    let own = super::commands::fixed(Some(std::path::Path::new(&spec.cwd)));
    let off: Vec<Value> = (own.iter().filter(|k| hidden.has(k)))
        .map(|k| rule("skill", k["name"].as_str().unwrap_or(""), "deny"))
        .collect();
    let folder = folder.chain(off);
    // osascript to System Events or an app, and cliclick, drive the user's apps in front of them;
    // `brigadier computer` stays behind (proposed) [D929]. OpenCode checks each part of a pipe:
    // a bare osascript reads its script from a pipe or a heredoc, unseen.
    let drive = [
        "*osascript*System Events*",
        "*osascript*tell app*",
        "*osascript*Application(*",
        "*osascript*Application (*",
        "osascript",
        "*cliclick*",
    ];
    let folder = folder.chain(drive.map(|c| rule("shell", c, "deny")));
    if spec.level.as_deref() == Some("full") {
        return [rule("*", "*", "allow")]
            .into_iter()
            .chain(folder)
            .collect();
    }
    let free = ["read", "glob", "grep", "question", "todowrite"];
    let free = free.map(|a| rule(a, "*", "allow"));
    let secrets = [
        rule("read", "*.env", "ask"),
        rule("read", "*.env.*", "ask"),
        rule("read", "*.env.example", "allow"),
    ];
    let mut all = vec![rule("*", "*", "ask")];
    all.extend(free);
    // Its folders beyond its own, at every level as Claude's --add-dir and Codex's writableRoots
    // [C73]: in them it asks what it asks in its own folder.
    for tmp in super::grants::folders(spec) {
        all.push(rule("external_directory", &format!("{tmp}/*"), "allow"));
    }
    if spec.level.as_deref() == Some("auto") {
        all.extend(["edit", "shell", "webfetch", "subagent"].map(|a| rule(a, "*", "allow")));
        // OpenCode checks only a command's folder (cd), not the paths it names: a command naming
        // one asks, and the helper answers it when each resolves inside the project or a folder
        // it may write (`inside`).
        all.extend(PATHS.iter().map(|p| rule("shell", p, "ask")));
        all.extend(RISKY.split('|').map(|c| rule("shell", c, "ask")));
    }
    all.extend(super::grants::drawings(spec));
    all.extend(secrets);
    all.extend(folder);
    all.into()
}

/// A question's answers by field key, or the user's own message as the first one. A skipped
/// question says so; a multiselect takes the labels it names, else the text as one answer.
pub fn answers(r: &Value, msg: &Value) -> Value {
    let fields = r["cli"]["fields"].as_array().cloned().unwrap_or_default();
    let given = match msg["reply"].is_string() {
        true => vec![msg["reply"].clone()],
        false => msg["answers"].as_array().cloned().unwrap_or_default(),
    };
    let mut out = serde_json::Map::new();
    for (f, a) in fields.iter().zip(&given) {
        let a = a.as_str().unwrap_or(crate::adapters::SKIPPED);
        let labels: Vec<&str> = (f["options"].as_array().into_iter().flatten())
            .filter_map(|o| o["label"].as_str())
            .collect();
        let picked: Vec<&str> = a.split(", ").collect();
        let value = match f["type"] == "multiselect" {
            true if picked.iter().all(|p| labels.contains(p)) => json!(picked),
            true => json!([a]),
            false => a.into(),
        };
        out.insert(s(f, &["key"]).into(), value);
    }
    out.into()
}

/// A message as the helper's line: one whose chip names its own command goes as that command, the
/// rest of the message its text; any other as a prompt [D164].
pub fn message(spec: &Spec, text: &str) -> Value {
    let mut line = said(spec, text);
    // The summary turn's own prompt, which runs under its veto [D92].
    if spec.opts.contains_key("summary") {
        line["summary"] = true.into();
    }
    line
}

fn said(spec: &Spec, text: &str) -> Value {
    let picked = (spec.commands.iter()).find(|c| c["kind"] == "command" && c["instant"] != true);
    let Some(name) = picked.and_then(|c| c["name"].as_str()) else {
        return json!({"prompt": prompt(spec, text), "id": spec.cid});
    };
    let mut command = prompt(spec, text.replacen(&format!("/{name}"), "", 1).trim());
    command["name"] = name.into();
    json!({"command": command, "id": spec.cid})
}

/// A message as OpenCode's prompt: its text, each image as a v2 attachment by its `file:` uri
/// [D2008], each skill its chips name by its id [D2009].
pub fn prompt(spec: &Spec, text: &str) -> Value {
    let files: Vec<Value> = (spec.images.iter())
        .map(|p| json!({"uri": super::image::file_uri(p), "name": p.file_name().map(|n| n.to_string_lossy())}))
        .collect();
    let skills: Vec<Value> = (spec.commands.iter())
        .filter(|c| c["kind"] == "skill")
        .map(|c| json!({"id": c["name"]}))
        .collect();
    let mut prompt = json!({"text": text});
    if !files.is_empty() {
        prompt["files"] = files.into();
    }
    if !skills.is_empty() {
        prompt["skills"] = skills.into();
    }
    prompt
}

/// A job the user stopped from the card, said plainly and steered into the wake its own exit
/// notice starts, so the agent doesn't start it again [D117].
pub fn stopped(spec: &Spec, msg: &Value) -> Value {
    let mut p = prompt(spec, &super::super::stopped(msg));
    p["delivery"] = "steer".into();
    p
}

/// A message into the running turn. A worker's result is a message the model reads as user input
/// that the user didn't type, shown by its label (`POST .../synthetic`) [D48; research/opencode §3].
/// The strip's waiting row (`priority: "queue"`) goes into its inbox for the turn's end, then is
/// cancelled with `DELETE inbox/:id` or made a steer with `PATCH` (`inbox` lines) [D65 Q19].
pub fn steer(spec: &Spec, msg: &Value, session: &Value) -> Value {
    if msg["description"].is_string() && spec.images.is_empty() {
        let synthetic =
            json!({"text": msg["text"], "description": msg["description"], "delivery": "steer"});
        return json!({"synthetic": synthetic, "session": session});
    }
    let mut line = said(spec, s(msg, &["text"]));
    // A command is never steered in: it waits in its inbox for the turn's end [D54, D65 Q19].
    let key = if line["command"].is_object() {
        "command"
    } else {
        "prompt"
    };
    let queue = msg["priority"] == "queue" || key == "command";
    line[key]["delivery"] = if queue { "queue" } else { "steer" }.into();
    json!({key: line[key], "session": session})
}

/// The chat renamed in Brigadier names its session too (`PATCH` its title) [D54].
pub fn other(msg: &Value) -> Result<Value, String> {
    match msg["kind"] == "rename" {
        true => Ok(json!({"title": msg["title"]})),
        false => Err("unknown control message".into()),
    }
}

/// Its `--version` line ("1.19.5", "opencode v2.2.7") names a version before 2.
pub(super) fn before_2(version: &str) -> bool {
    let number = version.trim_start_matches(|c: char| !c.is_ascii_digit());
    matches!(number.split('.').next(), Some("0" | "1"))
}

/// Environment for a short-lived OpenCode probe or model catalogue without user MCP servers.
pub(super) fn probe_env(exe: &std::path::Path, keys: &[String]) -> Vec<(String, String)> {
    naked::probe_env(exe, keys)
}

/// Bounded OpenCode probe in an isolated config environment without MCP servers or plugins.
pub(super) fn probe(
    exe: &std::path::Path,
    cwd: &std::path::Path,
    keys: &[String],
    args: &[&str],
    secs: u64,
) -> Result<std::process::Output, String> {
    let mut command = std::process::Command::new(exe);
    command
        .args(args)
        .env_clear()
        .envs(probe_env(exe, keys))
        .current_dir(cwd);
    super::super::setup::run(&mut command, secs)
}

/// Standalone Windows install from npm's `@opencode/cli-windows-*` package using PowerShell and
/// Windows' built-in `tar.exe` (no Node.js needed): resolves the latest version and SRI SHA-512
/// from the registry, picks `windows-arm64`, `windows-x64`, or `windows-x64-baseline` (without
/// AVX2), verifies the archive and binary, replaces `%USERPROFILE%\.opencode\bin\opencode.exe`
/// atomically with its `opencode2.cmd` shim and User `Path` entry, and cleans up on failure.
#[cfg(windows)]
pub(super) const WIN_INSTALL: &str = concat!(
    "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';",
    "[Net.ServicePointManager]::SecurityProtocol=[Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12;",
    "$raw=if($env:PROCESSOR_ARCHITEW6432){$env:PROCESSOR_ARCHITEW6432}else{$env:PROCESSOR_ARCHITECTURE};",
    "$arch=if($raw -ieq 'ARM64' -or \"$env:PROCESSOR_IDENTIFIER\" -like 'ARM*'){'arm64'}elseif($raw -ieq 'AMD64'){'x64'}else{throw \"Unsupported Windows architecture: $raw\"};",
    "$target=\"windows-$arch\";",
    "if($arch -eq 'x64'){$avx2=try{(Add-Type -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern bool IsProcessorFeaturePresent(int f);' -Name K32 -Namespace OC -PassThru)::IsProcessorFeaturePresent(40)}catch{$false};if(-not $avx2){$target='windows-x64-baseline'}};",
    "$pkg=\"@opencode/cli-$target\";$meta=Invoke-RestMethod -UseBasicParsing -Uri \"https://registry.npmjs.org/$pkg/latest\";",
    "$ver=[string]$meta.version;$url=[string]$meta.dist.tarball;$sri=[string]$meta.dist.integrity;",
    "if(-not $ver -or -not $url.StartsWith('https://registry.npmjs.org/') -or -not $sri.StartsWith('sha512-')){throw \"Unexpected npm registry metadata for $pkg\"};",
    "$tar=Join-Path $env:SystemRoot 'System32\\tar.exe';if(-not (Test-Path -LiteralPath $tar -PathType Leaf)){throw 'Windows tar.exe is required to install OpenCode.'};",
    "$dir=Join-Path $env:USERPROFILE '.opencode\\bin';$tmp=Join-Path $env:TEMP ('opencode-install-'+[Guid]::NewGuid().ToString('N'));$staged=$null;",
    "try{New-Item -ItemType Directory -Force -Path $tmp|Out-Null;$tgz=Join-Path $tmp 'opencode.tgz';",
    "Write-Host \"Installing OpenCode $ver ($target)...\";Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $tgz;",
    "$sha=[System.Security.Cryptography.SHA512]::Create();$fs=[System.IO.File]::OpenRead($tgz);",
    "try{$actual=[Convert]::ToBase64String($sha.ComputeHash($fs))}finally{$fs.Dispose();$sha.Dispose()};",
    "if($actual -cne $sri.Substring(7)){throw \"Integrity check failed for $pkg@$ver\"};",
    "& $tar -xzf $tgz -C $tmp package/bin/opencode.exe;if($LASTEXITCODE -ne 0){throw \"tar failed with exit code $LASTEXITCODE\"};",
    "$src=Join-Path $tmp 'package\\bin\\opencode.exe';if(-not (Test-Path -LiteralPath $src -PathType Leaf)){throw 'Archive did not contain package/bin/opencode.exe'};",
    "New-Item -ItemType Directory -Force -Path $dir|Out-Null;$staged=Join-Path $dir ('opencode.tmp.'+[Guid]::NewGuid().ToString('N')+'.exe');",
    "Copy-Item -LiteralPath $src -Destination $staged -Force;Unblock-File -LiteralPath $staged -ErrorAction SilentlyContinue;",
    "& $staged --version|Out-Null;if($LASTEXITCODE -ne 0){throw \"Downloaded opencode.exe failed verification (exit $LASTEXITCODE)\"};",
    "Move-Item -LiteralPath $staged -Destination (Join-Path $dir 'opencode.exe') -Force;$staged=$null;",
    "Remove-Item -LiteralPath (Join-Path $dir 'opencode2'),(Join-Path $dir 'opencode2.exe') -Force -ErrorAction SilentlyContinue;",
    "Set-Content -LiteralPath (Join-Path $dir 'opencode2.cmd') -Value \"@echo off`r`n`\"%~dp0opencode.exe`\" %*`r`nexit /b %errorlevel%\" -Encoding Ascii;",
    // Its Path as written, `%…%` and kind kept; clearing a name that isn't there tells open apps.
    "try{$key=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment');$kind=if($key.GetValueNames() -contains 'Path'){$key.GetValueKind('Path')}else{'ExpandString'};$parts=@([string]$key.GetValue('Path','','DoNotExpandEnvironmentNames') -split ';'|Where-Object{$_});",
    "if(-not ($parts|Where-Object{[Environment]::ExpandEnvironmentVariables($_).TrimEnd('\\') -ieq $dir.TrimEnd('\\')})){$key.SetValue('Path',(($parts+$dir) -join ';'),$kind);[Environment]::SetEnvironmentVariable('BrigadierPathChanged',$null,'User')}}catch{};",
    "Write-Host \"Installed OpenCode $ver.\"}finally{",
    "if($staged -and (Test-Path -LiteralPath $staged)){Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue};",
    "if(Test-Path -LiteralPath $tmp){Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue}}"
);

/// `opencode upgrade` args; None on Windows npm or standalone `.opencode\bin` installs so setup
/// re-runs `install()` instead of `opencode upgrade` (which shells out to bash / hits Windows'
/// file lock on the running `.exe`).
pub(super) fn update_args(exe: Option<&std::path::Path>) -> Option<&'static [&'static str]> {
    if cfg!(windows)
        && exe.is_some_and(|e| {
            let s = e.to_string_lossy().to_ascii_lowercase().replace('/', "\\");
            s.contains("\\npm\\") || s.contains("\\.opencode\\bin\\") || s.ends_with(".cmd")
        })
    {
        return None;
    }
    let cwd = std::env::temp_dir();
    let offers = |e: &std::path::Path| {
        probe(e, &cwd, &[], &["upgrade", "--help"], 10).is_ok_and(|o| {
            String::from_utf8_lossy(&[o.stdout, o.stderr].concat()).contains("--major")
        })
    };
    let old = exe.is_some_and(|e| {
        crate::adapters::version(e, &cwd).is_ok_and(|v| before_2(&v)) && offers(e)
    });
    Some(if old {
        &["upgrade", "--major"]
    } else {
        &["upgrade"]
    })
}

/// The servers the session's proxy couldn't connect OpenCode to, to connect again ahead of the
/// message: it never dials a failed one again itself.
/// A summary turn's veto goes first too [D92].
pub fn redial(spec: &Spec) -> String {
    let names = crate::library::unreached(spec);
    let veto = veto(spec).map_or(String::new(), |v| format!("{v}\n"));
    match names.is_empty() {
        true => veto,
        false => format!("{}\n{veto}", json!({"redial": names})),
    }
}
