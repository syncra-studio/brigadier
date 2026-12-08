//! The one owner-approved file in Codex's home [native-harness D29, D72].

use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::{fs, io};

/// Before thread/start loads rules, using the server's own home, including a wrapper's override.
pub fn install(config: &Value) -> io::Result<()> {
    let home = config["layers"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|l| l["name"]["type"] == "user")
        .and_then(|l| l["name"]["file"].as_str())
        .map(Path::new)
        .and_then(Path::parent)
        .ok_or_else(|| io::Error::other("Codex didn't name its user config folder."))?;
    let exe = brigadier_frames::canonical(brigadier_frames::beside("brigadier"))?;
    let rule = format!(
        "prefix_rule(pattern = [{}], decision = \"allow\")\n",
        serde_json::json!(exe)
    );
    let dir = home.join("rules");
    fs::create_dir_all(&dir)?;
    let path = dir.join("brigadier.rules");
    // Record the exact external path before writing, so uninstall also finds custom homes.
    let paths = crate::data_dir().join("codex-rules");
    fs::create_dir_all(&paths)?;
    let bytes = serde_json::to_vec(&path)?;
    fs::write(paths.join(crate::adapters::sha1(&bytes)), bytes)?;
    match fs::read_to_string(&path) {
        Ok(old) if old == rule => return Ok(()),
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    // Each launch has its own temporary file; Codex only loads the .rules extension.
    let tmp = path.with_extension(format!("{}-tmp", crate::adapters::uuid()));
    let done = fs::write(&tmp, rule).and_then(|_| fs::rename(&tmp, &path));
    let _ = fs::remove_file(tmp);
    done
}

/// Uninstall leaves Codex's other rules and logins alone; account removal takes its own home.
pub fn uninstall(data: &Path) -> io::Result<()> {
    let paths = match fs::read_dir(data.join("codex-rules")) {
        Ok(paths) => paths,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    for entry in paths {
        let entry = entry?;
        let path: PathBuf = serde_json::from_slice(&fs::read(entry.path())?)?;
        if !path.is_absolute() || !path.ends_with("rules/brigadier.rules") {
            return Err(io::Error::other("Invalid Brigadier rule path."));
        }
        match fs::remove_file(path) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        fs::remove_file(entry.path())?;
    }
    Ok(())
}

/// Codex's exec policy matches the rule's path as written, never a bare name found on PATH, and runs
/// a line of more than one command in its sandbox, where `brigadier` can't reach Brigadier and a
/// pipe hides that it failed (archived-bench D68). One plain call by the bare name is rewritten to
/// the rule's path; a line running it beside anything else gets a hint, and still runs.
pub fn drive(input: &Value) -> Option<Value> {
    // Codex's shell, never an MCP tool whose arguments merely have a `command`.
    if input["tool_name"] != "Bash" {
        return None;
    }
    let line = input["tool_input"]["command"].as_str()?;
    let one = crate::adapters::guard::line::one(line);
    // The rule allows the whole executable [D82], so any one plain command of it.
    let bare = (one.as_deref()).is_some_and(|o| o.starts_with("brigadier "));
    if bare {
        let exe = brigadier_frames::canonical(brigadier_frames::beside("brigadier")).ok()?;
        let exe = exe.to_str()?;
        // Codex matches a rule only on a bare word as the command's name, never a quoted one
        // (codex-rs shell-command bash.rs `parse_plain_command_from_node`).
        let plain = |c: char| c.is_ascii_alphanumeric() || "/._-+".contains(c);
        if !exe.chars().all(plain) {
            return None;
        }
        let rest = line.trim_start().strip_prefix("brigadier")?;
        let command = json!({"command": format!("{exe}{rest}")});
        return Some(
            json!({"hookEventName": "PreToolUse", "permissionDecision": "allow", "updatedInput": command}),
        );
    }
    // Full runs unsandboxed, so it works there.
    let sandboxed = input["permission_mode"] != "bypassPermissions";
    (sandboxed && one.is_none() && crate::adapters::guard::line::runs_brigadier(line))
        .then(|| json!({"hookEventName": "PreToolUse", "additionalContext": CHAINED}))
}

const CHAINED: &str = "Brigadier: beside anything else (a pipe, `2>&1`, `cd`, `;`, a `$`), `brigadier` runs in Codex's sandbox, where it can't reach Brigadier, and a pipe hides that it failed. Run each `brigadier` command as its own call, alone.";
