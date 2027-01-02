//! Starting or reaching one MCP server, before any greeting.

use super::{Way, http, str};
use brigadier_core::adapters;
use http::{Got, Link};
use serde_json::{Map, Value};
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::thread;

/// Starts or reaches a server, and where what it says comes; `old`: over HTTP+SSE.
pub(super) fn reach(
    data: &Path,
    server: &Value,
    cwd: &Path,
    old: bool,
) -> Result<(Way, Receiver<Got>), String> {
    let name = str(&server["name"]);
    // Another browser while agents browse in Brigadier's (Settings › Browser).
    adapters::guard::browser::competes(server).map_or(Ok(()), Err)?;
    let (tell, heard) = channel();
    let unset = |n: String| format!("{name} needs {n}, which isn't set in the user's terminal");
    if let Some(url) = server["url"].as_str() {
        // A library one with its key or the daemon's current token, straight from the daemon.
        let ours = server["agent"] == "library";
        if ours && server["sign_in"] == "cli" {
            return Err(crate::signin::ONLY_AGENTS.into());
        }
        let signed = (server["key"].as_str().filter(|_| ours)).map(|k| (data.into(), k.into()));
        let url = filled(&url.into()).map_err(unset)?;
        let headers = filled(&server["headers"]).map_err(unset)?;
        let headers = headers.as_object().cloned().unwrap_or_default();
        let mut link = Link::new(str(&url).into(), headers, signed, tell);
        if old {
            link.old(&heard)?;
        }
        return Ok((Way::Http(Box::new(link)), heard));
    }
    let command = server["command"].as_str().filter(|c| !c.is_empty());
    let command = command.ok_or_else(|| format!("{name} has no command or url"))?;
    let var = |k: &str| std::env::var(k).unwrap_or_default();
    let mut c = Command::new(plain(command));
    let args = (server["args"].as_array().into_iter().flatten()).filter_map(Value::as_str);
    let env = filled(&server["env"]).map_err(unset)?;
    let env = env.as_object().cloned().unwrap_or_default();
    let dir = filled(&server["cwd"]).map_err(unset)?;
    let dir = (dir.as_str()).map_or(cwd.to_path_buf(), |d| cwd.join(d));
    c.args(args.map(plain))
        .current_dir(dir)
        .env_clear()
        .envs(brigadier_frames::system::system_env())
        .envs(
            (["HOME", "USER", "TMPDIR"].map(|k| (k, var(k))).into_iter())
                .filter(|(_, v)| !v.is_empty()),
        )
        .envs([
            ("LANG", "en_US.UTF-8".to_string()),
            ("PATH", adapters::setup::login().path),
        ])
        // What its arguments name and `plain` leaves for it to fill in.
        .envs((unshown(server).into_iter()).filter_map(|n| Some((n, set(n)?))))
        .envs(env.iter().map(|(k, v)| (k, str(v))))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // Its own process group, so a Stop of the agent's turn doesn't take it down.
    let mut child = brigadier_frames::spawn::grouped(&mut c)
        .map_err(|e| format!("{name} didn't start: {e}"))?;
    let (stdin, stdout) = (child.stdin.take().unwrap(), child.stdout.take().unwrap());
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str(&line)
                && tell.send(Got::Said(v)).is_err()
            {
                break;
            }
        }
    });
    Ok((Way::Pipe { child, stdin }, heard))
}

/// Whether an agent's own headers bring a key or token.
pub(super) fn has_key(headers: &Value) -> bool {
    (headers.as_object()).is_some_and(|h| h.keys().any(|k| k.eq_ignore_ascii_case("authorization")))
}

/// What the user's terminal, else Brigadier itself, has for `name`.
fn set(name: &str) -> Option<String> {
    (adapters::setup::login().vars.get(name).cloned())
        .or_else(|| std::env::var(name).ok())
        .filter(|v| !v.is_empty())
}

/// `text` with what `of` gives for each `${NAME}` and `${NAME:-default}` in it.
fn each<'a, E>(
    text: &'a str,
    mut of: impl FnMut(&'a str, Option<&'a str>, &'a str) -> Result<String, E>,
) -> Result<String, E> {
    let (mut out, mut rest) = (String::new(), text);
    while let Some(at) = rest.find("${") {
        out += &rest[..at];
        rest = &rest[at..];
        let whole = rest.find('}').map_or("", |end| &rest[..=end]);
        let inside = whole.get(2..whole.len().max(3) - 1).unwrap_or("");
        let (name, or) = (inside.split_once(":-")).map_or((inside, None), |(n, d)| (n, Some(d)));
        let plain = |c: char| c.is_ascii_alphanumeric() || c == '_';
        if name.is_empty() || !name.chars().all(plain) || name.starts_with(char::is_numeric) {
            out += "${";
            rest = &rest[2..];
            continue;
        }
        out += &of(name, or, whole)?;
        rest = &rest[whole.len()..];
    }
    Ok(out + rest)
}

/// The variables `text` names.
fn names(text: &str) -> Vec<&str> {
    let mut all = vec![];
    let _ = each(text, |name, _, _| {
        all.push(name);
        Ok::<_, ()>(String::new())
    });
    all
}

/// Whether others may read a variable's value: the user's name, or a path on this computer. Any
/// other may hold a secret, whatever it's called (`DATABASE_URL`).
fn public(name: &str, value: &str) -> bool {
    name == "USER" || Path::new(value).is_absolute() && Path::new(value).exists()
}

/// Part of a command line with its variables filled in, those `public`: others can read a command
/// line. Any other is left to the server, which gets it in its environment. So is one that isn't set.
fn plain(text: &str) -> String {
    let fill = |name: &str, or: Option<&str>, whole: &str| {
        let value = match set(name) {
            Some(v) => Some(v).filter(|v| public(name, v)),
            None => or.map(String::from),
        };
        Ok::<_, ()>(value.unwrap_or_else(|| whole.into()))
    };
    each(text, fill).unwrap_or_default()
}

/// The variables a server's arguments name that `plain` keeps off its command line.
fn unshown(server: &Value) -> Vec<&str> {
    let args = (server["args"].as_array().into_iter().flatten()).filter_map(Value::as_str);
    args.flat_map(names)
        .filter(|n| set(n).is_some_and(|v| !public(n, &v)))
        .collect()
}

/// What a server that doesn't answer may be missing, after why.
pub(super) fn hint(server: &Value) -> String {
    match unshown(server).as_slice() {
        [] => String::new(),
        all => format!(
            ". Its arguments name {}, which it gets in its environment only: others can read a command line",
            all.join(", ")
        ),
    }
}

/// A server's values with their variables filled in as it's reached, those that come out empty left
/// out: no list or log ever has them. Err: the variable that isn't set.
pub(super) fn filled(v: &Value) -> Result<Value, String> {
    Ok(match v {
        Value::String(text) => each(text, |name, or, _| {
            (set(name).or(or.map(String::from))).ok_or_else(|| name.to_string())
        })?
        .into(),
        Value::Object(all) => {
            let mut done = Map::new();
            for (k, v) in all {
                let value = filled(v)?;
                if value != "" || v == "" {
                    done.insert(k.clone(), value);
                }
            }
            done.into()
        }
        _ => v.clone(),
    })
}
