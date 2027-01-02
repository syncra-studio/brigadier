//! An agent's call as it was typed, checked against its command's guide and flags.

use super::{form, refuse, spec};
use crate::routing::worded;
use brigadier_core::agent::COMMANDS;
use serde_json::Value;

/// The checked call: the command, its id if it takes one, its flags' values, and its plain flags.
pub(super) struct Call<'a> {
    pub(super) cmd: &'a str,
    pub(super) id: Option<&'a str>,
    /// Extra positional references for `brigadier read <ref1> <ref2> …`.
    pub(super) extra: Vec<&'a str>,
    /// `send`'s message, after its id.
    pub(super) text: Option<&'a str>,
    pub(super) values: Vec<(&'a str, &'a str)>,
    pub(super) flags: Vec<&'a str>,
}

impl Call<'_> {
    pub(super) fn value(&self, name: &str) -> Option<&str> {
        self.values
            .iter()
            .find_map(|&(k, v)| (k == name).then_some(v))
    }
    pub(super) fn has(&self, name: &str) -> bool {
        self.flags.contains(&name)
    }
    pub(super) fn number(&self, name: &str, default: u64, max: u64) -> Result<u64, Value> {
        // `--around 0` opens the one reference alone.
        let min = u64::from(name != "--around");
        match self.value(name).map(str::parse::<u64>) {
            None => Ok(default),
            Some(Ok(n)) if n >= min => Ok(n.min(max)),
            _ => Err(refuse(&format!(
                "{name} takes a whole number from {min} to {max}."
            ))),
        }
    }
}

/// Cuts text to `limit` bytes from its start, so the newest lines stay and total fits `<= limit`.
pub(crate) fn cap_to(text: &str, limit: usize) -> String {
    if text.len() <= limit {
        return text.to_string();
    }
    let body = limit.saturating_sub(64).max(256);
    let from = text.ceil_char_boundary(text.len() - body);
    format!(
        "[cut: the first {from} bytes; ask for less]\n{}",
        &text[from..]
    )
}

/// Cuts text to the default `CAP` from its start.
pub(crate) fn cap(text: &str) -> String {
    cap_to(text, super::CAP)
}

/// Caller's effective output byte cap: the smaller of `CAP` (16 KiB) and the caller session's
/// adapter shell output limit (`Adapter::shell_output_bytes()`), so Antigravity's 9,500 B ceiling
/// holds uniformly across `read`, `search`, `pack_many`, `sessions`, and every other command.
pub(crate) fn cap_for(data: &std::path::Path, me: &str) -> usize {
    let adapter_cap = brigadier_core::load(data, me)
        .ok()
        .and_then(|spec| {
            let b = brigadier_core::fold(&spec.dir, true)
                .ok()
                .map(|f| brigadier_core::rebirth::backend(&spec, &f.fold).to_string())
                .unwrap_or(spec.backend);
            brigadier_core::adapters::get(&b).map(|a| a.shell_output_bytes())
        })
        .unwrap_or(super::CAP);
    super::CAP.min(adapter_cap)
}

/// Checks a call against the allowlist: a known command, only its own flags, at most one id.
/// `on`: whether Routing is.
pub(super) fn parse(args: &[String], on: bool) -> Result<Call<'_>, Value> {
    let cmd = args.first().map_or("help", String::as_str);
    let Some((guide, values, plain)) = spec(cmd).filter(|_| COMMANDS.contains(&cmd)) else {
        return Err(super::unknown(cmd));
    };
    let wrong = |why: &str| refuse(&form::taught(why, &worded(guide, on), args));
    let mut call = Call {
        cmd,
        id: None,
        extra: vec![],
        text: None,
        values: vec![],
        flags: vec![],
    };
    let mut rest = args.iter().skip(1).map(String::as_str);
    while let Some(a) = rest.next() {
        if values.contains(&a) {
            let v = (rest.next()).ok_or_else(|| wrong(&format!("{a} needs a value.")))?;
            call.values.push((a, v));
        } else if plain.contains(&a) || matches!(a, "--json" | "--help") {
            call.flags.push(a);
            call.values.push((a, ""));
        } else if cmd == "start" && a == "--row" {
            // Rows became jobs [D388 Q8].
            return Err(refuse(
                "--row is gone. `brigadier help start` shows what it takes now.",
            ));
        } else if cmd == "send" && call.id.is_some() && call.text.is_none() {
            // A message may start with a dash.
            call.text = Some(a);
        } else if cmd == "read" && call.id.is_some() && !a.starts_with('-') {
            call.extra.push(a);
        } else if a.starts_with('-') || call.id.is_some() {
            return Err(wrong(&format!("`brigadier {cmd}` doesn't take `{a}`.")));
        } else {
            call.id = Some(a);
        }
    }
    Ok(call)
}
