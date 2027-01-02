//! The agent's own processes, which no turn left running: its CLI's server and MCP servers.

use brigadier_frames::procs;
use std::collections::BTreeSet;
use std::path::Path;

/// The CLI's server, when the agent is Brigadier's helper that holds it: the helper starts nothing
/// else. With it what it handed the helper's own pipes to, as a launcher does to the CLI it runs;
/// a tool or an MCP server gets its own.
pub(super) fn server(all: &[procs::Proc], child: i32) -> BTreeSet<i32> {
    let argv = procs::args(child).map(|a| a.0).unwrap_or_default();
    let helper = matches!(&argv[..], [exe, word, ..] if exe.contains(['/', '\\']) && procs::program_name(exe) == "brigadier" && word == "helper");
    let mut found = BTreeSet::new();
    for p in all.iter().filter(|p| helper && p.ppid == child) {
        found.insert(p.pid);
        let below = procs::descendants(all, p.pid).into_iter().map(|p| p.pid);
        match procs::stdio(p.pid) {
            Some(pipes) => found.extend(below.filter(|&b| procs::stdio(b) == Some(pipes))),
            // Unprovable here: the helper starts nothing else, so all below its child is the CLI's.
            None if !procs::STDIO_KNOWN => found.extend(below),
            None => {}
        }
    }
    found
}

/// The command lines, a program then its args, the session's agent may start an MCP server with: its
/// config's, the library's and Brigadier's own.
pub(super) fn mcp_lines(dir: &Path, fold: &super::Fold, backend: &str) -> Vec<Vec<String>> {
    let spec = std::fs::read(dir.join("session.json")).ok();
    let Some(mut spec) = spec.and_then(|b| serde_json::from_slice::<crate::Spec>(&b).ok()) else {
        return vec![];
    };
    spec.dir = dir.into();
    // On the account it runs on now, whose home holds its config.
    let spec = crate::account::as_run(&spec, fold, backend, None);
    let mut servers = crate::adapters::get(backend).map_or(vec![], |a| a.launched_servers(&spec));
    servers.extend(crate::library::on_for(
        &crate::data_of(&spec),
        crate::library::scope(&spec),
    ));
    let line = |s: &serde_json::Value| {
        let args = s["args"].as_array().into_iter().flatten();
        let args = args.filter_map(|a| a.as_str().map(String::from));
        Some(
            std::iter::once(s["command"].as_str()?.to_string())
                .chain(args)
                .collect(),
        )
    };
    let mut all: Vec<Vec<String>> = servers.iter().filter_map(line).collect();
    all.push(vec!["brigadier".into(), "mcp-server".into()]);
    all
}

/// Whether `p`, which the CLI started, is an MCP server by one of its `lines`: on pipes of its own.
pub(super) fn mcp(p: &procs::Proc, lines: &[Vec<String>]) -> bool {
    let argv = procs::argv(p.pid).unwrap_or_default();
    (procs::stdio(p.pid).is_some() || !procs::STDIO_KNOWN) && lines.iter().any(|l| runs(&argv, l))
}

/// Whether `argv` runs `line`, a program then its args, a program named by its path only there and
/// a bare one wherever its PATH found it: as it is, or through the interpreter its script names.
/// npx retitles itself `npm exec <its args from the package on>`, zeroing the rest.
fn runs(argv: &[String], line: &[String]) -> bool {
    let Some((program, args)) = line.split_first() else {
        return false;
    };
    let base = |a: &str| procs::program_name(a).to_string();
    let same = |a: &str| match program.contains('/') {
        true => a == program,
        false => base(a) == *program,
    };
    let at = (argv.len().checked_sub(args.len())).filter(|n| (1..=3).contains(n));
    let direct = at.is_some_and(|n| argv[n..] == *args && same(&argv[n - 1]));
    // Its options go, `-p <package>`'s value too (npm's `bin/npx-cli.js`).
    let at = (args.iter().enumerate())
        .find(|&(i, a)| {
            !a.starts_with('-') && (i == 0 || !["-p", "--package"].contains(&&*args[i - 1]))
        })
        .map_or(args.len(), |(i, _)| i);
    let title = std::iter::once("npm exec").chain(args[at..].iter().map(String::as_str));
    direct || (base(program) == "npx" && argv[..] == [title.collect::<Vec<_>>().join(" ")])
}

/// What runs under the agent `child` of session `dir` but its CLI, the CLI's `spare_helpers` and
/// Brigadier's own MCP server: a tool, a command, what another MCP server runs itself, and with
/// `servers` those it started too. Its stop ends them all, and what they held in memory.
/// Never a `console`, which holds nothing. Brigadier's own is the very line its agent was given,
/// the program beside this one by its path (the fake agent's stand-in too); where pipes can't be
/// told apart, only the CLI itself is its.
pub fn beside(
    dir: &Path,
    all: &[procs::Proc],
    fold: &super::Fold,
    child: i32,
    servers: bool,
) -> usize {
    let adapter = (fold.child.as_ref()).and_then(|c| crate::adapters::get(&c.backend));
    let spare = adapter.map_or(&[][..], |a| a.spare_helpers());
    let spared = |p: &procs::Proc| {
        let argv = procs::argv(p.pid).unwrap_or_default();
        (argv.first()).is_some_and(|a| spare.contains(&procs::program_name(a)))
    };
    let cli = server(all, child);
    let by_cli = |p: &procs::Proc| p.ppid == child || cli.contains(&p.ppid);
    let itself = (cli.iter().copied())
        .filter(|&pid| procs::STDIO_KNOWN || all.iter().any(|p| p.pid == pid && p.ppid == child));
    let at = |name: &str| brigadier_frames::beside(name);
    let own = |p: &procs::Proc| {
        let argv = procs::args(p.pid).map(|a| a.0).unwrap_or_default();
        match &argv[..] {
            [exe, word] => Path::new(exe) == at("brigadier") && word == "mcp-server",
            [exe, b, word] => {
                Path::new(exe) == at("brigadier-fake") && b == "brigadier" && word == "mcp-server"
            }
            _ => false,
        }
    };
    let below = procs::descendants(all, child);
    let mut skip: BTreeSet<i32> = itself.collect();
    for p in below.iter().filter(|p| own(p)) {
        skip.insert(p.pid);
        skip.extend(procs::descendants(all, p.pid).iter().map(|d| d.pid));
    }
    let lines = match servers {
        true => vec![],
        false => mcp_lines(dir, fold, adapter.map_or("", |a| a.name())),
    };
    for p in (below.iter()).filter(|p| by_cli(p) && mcp(p, &lines)) {
        skip.insert(p.pid);
        // With the program a launcher (npx) handed its own pipes to, as `left_running` has it.
        let pipes = procs::stdio(p.pid);
        let handed = |d: &&procs::Proc| pipes.is_some() && procs::stdio(d.pid) == pipes;
        let under = procs::descendants(all, p.pid);
        skip.extend(under.iter().filter(handed).map(|d| d.pid));
    }
    (below.iter())
        .filter(|p| !p.zombie && !skip.contains(&p.pid) && !console(p, fold) && !spared(p))
        .count()
}

/// Never a helper or a job, by name (the one exception to `background.rs`'s "never by name"), as
/// nothing else tells them: Windows' console host, which a console program started without one
/// gets as its child and which ends with that console; and git's own file-system monitor, which a
/// `git status` starts detached, which stays in the agent's job on Windows, and which git starts
/// again when it's needed (#927), under a shell of the CLI's own too (`Adapter::owns`).
pub(super) fn console(p: &procs::Proc, fold: &super::Fold) -> bool {
    let Some(exe) = procs::exe(p.pid) else {
        return false;
    };
    let name = exe.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let program = procs::program_name(name).to_ascii_lowercase();
    let monitor = || {
        let argv = procs::argv(p.pid).unwrap_or_default();
        match program == "git" {
            true => argv.iter().any(|a| a == "fsmonitor--daemon"),
            false => crate::adapters::get(&fold.backend).is_some_and(|a| a.owns(&argv)),
        }
    };
    (cfg!(windows) && name.eq_ignore_ascii_case("conhost.exe"))
        || ((program == "git" || program.ends_with("sh")) && monitor())
}

/// A readable one-line label from a call in `fold.calls` when `fold.typed` has none.
pub(in crate::fold) fn call_label(call: &serde_json::Value) -> Option<String> {
    ["description", "command", "prompt", "input", "name"]
        .into_iter()
        .find_map(|k| {
            call[k]
                .as_str()?
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty())
        })
        .map(|s| s.chars().take(200).collect())
}
