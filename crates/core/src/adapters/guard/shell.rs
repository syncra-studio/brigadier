//! A shell command refused, in every agent [D28, D175, D929]: the few that reach past Brigadier to
//! the user's own apps, browsers, devices, accounts or processes. Each has the one way through,
//! `# --asked` with the user's own words (`asked`).

use super::{SHELLS, asked, browser, credit, device, kills, line, said, started};
use crate::standing::extensions::{no_driving, on};
use std::path::Path;

/// Why `command` is refused in session `dir`, if it is and the user didn't ask for it.
pub fn refused(command: &str, data: &Path, dir: Option<&Path>) -> Option<String> {
    // What `brigadier check "<cmd>"` runs is a command of its own.
    let checked = |file: &str, words: std::vec::IntoIter<String>| {
        let words: Vec<String> = words.collect();
        match (file, &words[..]) {
            ("brigadier", [verb, cmd @ ..]) if verb == "check" => judged(&cmd.join(" "), data),
            _ => None,
        }
    };
    let why = judged(command, data).or_else(|| started(command, &checked, 0, cfg!(windows)))?;
    asked::unless(&why, &asked::quotes(command), asked::SHELL, dir)
}

fn judged(command: &str, data: &Path) -> Option<String> {
    apps(command, data)
        .or_else(|| browser::opens(command))
        .or_else(|| starts_agent(command))
        .or_else(|| device::drives(command).filter(|_| crate::mods::simulators_on(data)))
        .or_else(|| kills::kills(command))
        .or_else(|| credit::attribution(command))
}

/// Why a command that drives the user's apps is refused: only while computer use is on, which does
/// the same behind them [D929]. A user's own hook is checked for this alone.
pub fn apps(command: &str, data: &Path) -> Option<String> {
    let on = || Some(on(data)).filter(|on| on.iter().any(|o| o == "computer-use"));
    (drives(command).then(on).flatten())
        .map(|on| format!("Refused: {}", no_driving("refused", &on)))
}

/// Why a command that starts an agent's CLI is refused: one by an adapter's name, its program's or
/// the file the user chose for it in Settings. Run that way it is unseen by Brigadier, outside its
/// launch and on the user's own account. What only prints passes.
fn starts_agent(command: &str) -> Option<String> {
    let agents = crate::adapters::all().map(|a| {
        let chosen = crate::adapters::setup::chosen(a.name());
        let chosen = chosen.and_then(|p| Some(p.file_name()?.to_str()?.to_string()));
        let chosen = chosen.map(|f| line::program(&f, cfg!(windows)));
        (a, chosen.filter(|f| !f.is_empty()))
    });
    let found = |file: &str, words: std::vec::IntoIter<String>| {
        let named = |a: &dyn crate::adapters::Adapter| [a.name(), a.bin().0].contains(&file);
        let (agent, _) = (agents.iter().filter(|(a, _)| a.name() != "fake"))
            .find(|(a, chosen)| named(*a) || chosen.as_deref() == Some(file))?;
        (!prints(words.as_slice(), agent.looks())).then(|| file.to_string())
    };
    let cli = started(command, &found, 0, cfg!(windows))?;
    Some(format!(
        "Refused: `{cli}` is an agent's CLI, and started here it would run unseen, on the user's account. Another agent's skill runs with `brigadier skill run <name>` (`brigadier skill` lists them); other work goes to a worker, `brigadier start`."
    ))
}

/// Whether an agent CLI's `words` start no agent: its version, the help of it or a command of its,
/// or one of its own `looks`.
fn prints(words: &[String], looks: &[&str]) -> bool {
    let help = |w: &String| w == "--help" || w == "-h";
    let version = |w: &String| w == "--version" || w == "-V";
    let all = words.join(" ");
    let looks = looks.iter().any(|l| {
        let rest = all.strip_prefix(l);
        rest.is_some_and(|r| r.is_empty() || r.starts_with(' ') && !l.starts_with('-'))
    });
    match words {
        [] => false,
        [commands @ .., last]
            if help(last) && commands.iter().all(|w| !w.starts_with(['-', '\0'])) =>
        {
            true
        }
        _ => looks || words.iter().all(|w| help(w) || version(w)),
    }
}

/// Whether a command drives the user's apps in front of them: cliclick, or osascript to System
/// Events or an app [D929], read as the programs it starts; a brief to a worker that names them
/// doesn't [D28]. A shell reading a pipe runs what's piped, so the line as said is read then.
fn drives(command: &str) -> bool {
    let app = ["system events", "tell app", "application(", "application ("];
    let to_app = |s: &str| {
        let s = s
            .to_lowercase()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        s.contains("cliclick") || (s.contains("osascript") && app.iter().any(|w| s.contains(w)))
    };
    let found = |file: &str, words: std::vec::IntoIter<String>| {
        let ran = match file {
            "cliclick" => true,
            // Without `-e` or a heredoc, it runs a file or what's piped: the line as said is read.
            "osascript" => {
                let words: Vec<String> = words.collect();
                let piped = !words.iter().any(|w| w == "-e" || w.starts_with('\0'));
                to_app(&format!("osascript {}", words.join(" ")))
                    || (piped && to_app(&said(command)))
            }
            sh => SHELLS.contains(&sh) && to_app(&said(command)),
        };
        ran.then(String::new)
    };
    started(command, &found, 0, cfg!(windows)).is_some()
}

#[cfg(test)]
mod tests {
    use super::drives;

    #[test]
    fn refuses_driving_not_a_brief_naming_it() {
        assert!(drives(
            "osascript -e 'tell application \"Finder\" to activate'"
        ));
        assert!(drives("echo x | osascript -e 'tell app \"Mail\"'"));
        assert!(drives("'bash' '-lc' 'cliclick c:10,10'"));
        assert!(drives("brigadier start \"cliclick\" | sh"));
        for c in [
            "brigadier keep \"no osascript tell app\" 2>&1 | tail -1; brigadier start --title t \"refuse cliclick\"",
            "'bash' '-lc' 'brigadier start --title t \"refuse osascript to System Events\"'",
        ] {
            assert!(!drives(c), "{c}");
        }
    }
}
