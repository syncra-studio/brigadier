//! Which programs a shell command line runs, through its wrappers, scripts and `brigadier check`.

use super::shell::{basename, parts, script, unwrap_shell, words};

/// A command line's programs as written, each shell `-c` script's (behind `timeout 60` too) and
/// `( … )` group's and `brigadier check`'s taken in turn: `rg 'a|cargo build'` is one,
/// `sh -c 'cd x && cargo test'` two, `echo sh -c 'cargo test'` one.
pub fn programs(command: &str) -> Vec<String> {
    (parts(command).into_iter())
        .flat_map(|p| {
            let text = p.text.trim();
            // Its program, past wrappers and their options (`timeout 60`, `env A=1`).
            let words = words(text);
            let program = prog_idx(&words);
            let inner = (program.and_then(|i| words.get(i..i + 3))).filter(|w| {
                matches!(basename(&w[0]), "sh" | "bash" | "zsh") && matches!(&*w[1], "-c" | "-lc")
                    || is_check(w, 0)
            });
            match (group(text), inner) {
                (Some(group), _) => programs(group),
                (_, Some(w)) => programs(&w[2]),
                _ if script(text).is_some() => programs(&unwrap_shell(text)),
                // Past its wrappers (`VAR=1 cargo test`, `sudo cargo build`): the program it runs.
                _ => match program.filter(|&i| i > 0) {
                    Some(i) => vec![words[i..].join(" ")],
                    None => vec![text.to_string()],
                },
            }
        })
        .collect()
}

/// A command line's last part that runs anything, a shell `-c` script's own last: what its exit is.
pub fn last_part(command: &str) -> Option<String> {
    let text = parts(command)
        .into_iter()
        .map(|p| p.text.trim().to_string())
        .rfind(|t| !t.is_empty())?;
    match script(&text) {
        Some(_) => last_part(&unwrap_shell(&text)),
        None => Some(text),
    }
}

/// Index of the executable word in `w`, skipping leading env assignments and standard wrappers,
/// and the word a wrapper's option takes (`env -u NAME`, `sudo -u me`, `timeout -s KILL 60`).
fn prog_idx(w: &[String]) -> Option<usize> {
    let mut takes = false;
    w.iter().position(|word| {
        if std::mem::take(&mut takes) {
            return false;
        }
        takes = matches!(
            &**word,
            "-u" | "-g" | "-s" | "-k" | "-n" | "--unset" | "--signal"
        );
        !(matches!(
            basename(word),
            "timeout" | "env" | "nice" | "nohup" | "time" | "exec" | "sudo" | "command"
        ) || word.starts_with(['-', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'])
            || word.contains('='))
    })
}

/// Whether `w[i..]` is a `brigadier check` that runs a check: `--list` and `--help` run none.
fn is_check(w: &[String], i: usize) -> bool {
    w.len() > i + 1
        && basename(&w[i]) == "brigadier"
        && w[i + 1] == "check"
        && w.get(i + 2)
            .is_none_or(|a| !matches!(&**a, "--list" | "--help"))
}

/// A `( … )` group's own line.
fn group(text: &str) -> Option<&str> {
    text.strip_prefix('(')?.strip_suffix(')')
}

/// The commands a line's `brigadier check`s run, as each keeps them: its words past `check`, joined
/// (its parts hold no redirection), a shell `-c` script's too.
pub fn checks(command: &str) -> Vec<String> {
    (parts(command).iter())
        .flat_map(|p| {
            let text = p.text.trim();
            let w = words(text);
            let at = prog_idx(&w);
            match at.filter(|&i| w.len() > i + 2 && is_check(&w, i)) {
                Some(i) => vec![w[i + 2..].join(" ")],
                None if group(text).is_some() => checks(group(text).unwrap_or_default()),
                None if script(text).is_some() => checks(&unwrap_shell(text)),
                None => vec![],
            }
        })
        .collect()
}

/// Whether a command line runs `brigadier check`, by any path to it, in any of its parts or a shell
/// `-c` script's.
pub fn runs_check(command: &str) -> bool {
    parts(command).iter().any(|p| {
        let text = p.text.trim();
        let w = words(text);
        prog_idx(&w).is_some_and(|i| is_check(&w, i))
            || group(text).is_some_and(runs_check)
            || script(text).is_some() && runs_check(&unwrap_shell(text))
    })
}
