//! The guard on a kill by process name, refused as osascript is [archived-bench D39].

/// The refusal of a kill by name: `pkill`, `killall`, or a kill fed by `pgrep`; on Windows `taskkill /IM`,
/// `Stop-Process -Name`, or one fed by a `Get-Process` that isn't by id.
/// shortcut: a pgrep-fed kill is told by its text (`$(pgrep`, a backtick, `xargs`) beside a `kill`
/// program; upgrade if one slips past.
pub fn kills(command: &str) -> Option<String> {
    let named = |f: &str, words: std::vec::IntoIter<String>| {
        // Later it can be an option's value or, past `--`, the pattern itself.
        let asks = words.as_slice().first().is_some_and(|w| w == "--help");
        // A parameter by its first letters; past `-n`, which is a signal's number to Unix's `kill`.
        let by = |p: &str, least: usize| {
            (words.as_slice().iter()).any(|w| {
                let w = w.to_lowercase();
                let w = w.split(':').next().unwrap_or_default();
                w.len() > least && p.starts_with(w)
            })
        };
        let name = match f {
            "pkill" | "killall" => !asks,
            // Git Bash's `//IM` too; its filters can name one as well.
            "taskkill" => (words.as_slice().iter()).any(|w| {
                let w = w.to_lowercase();
                w.trim_start_matches(['/', '-']) == "im" || w.starts_with("imagename")
            }),
            "stop-process" => by("-name", 1) || by("-processname", 1),
            "kill" => by("-name", 2) || by("-processname", 2),
            _ => false,
        };
        name.then(|| f.to_string())
    };
    let kill = |f: &str, _| (f == "kill").then(String::new);
    let runs = |found| super::started(command, found, 0, cfg!(windows));
    let listed = |f: &str, mut words: std::vec::IntoIter<String>| {
        let id = words.any(|w| w.eq_ignore_ascii_case("-id"));
        (f == "get-process" && !id).then(String::new)
    };
    // One given its pid isn't fed.
    let stops = |f: &str, mut words: std::vec::IntoIter<String>| {
        let pid = words.any(|w| w.parse::<u32>().is_ok());
        let stop = matches!(f, "stop-process" | "kill") || f.ends_with(".kill");
        (stop && !pid).then(String::new)
    };
    let said = super::said(command);
    let fed = (["$(pgrep", "`pgrep"].iter().any(|w| said.contains(w))
        || said.contains("pgrep") && said.contains("xargs"))
        && runs(&kill).is_some();
    let by = (runs(&named).or(fed.then(|| "pgrep".into()))).or_else(|| {
        (runs(&listed).and(runs(&stops)))
            .filter(|_| feeds(command, &listed, &stops))
            .map(|_| "Get-Process".into())
    })?;
    Some(format!(
        "Refused: `{by}` kills by name, which also hits the user's own apps and other sessions' processes. Stop a worker with `brigadier stop <id>`; run a server or test app as `brigadier preview <name> -- '<cmd>'` and end it with `--stop`; else kill the pid you saved as you started it (`<cmd> & echo $!`)."
    ))
}

/// Whether what one of `command`'s statements lists reaches a stop: in the same statement, or by a
/// variable set from it (`$p = Get-Process node; kill $p.Id`).
fn feeds(command: &str, listed: super::Found, stops: super::Found) -> bool {
    let runs = |s: &str, found| super::started(s, found, 0, cfg!(windows)).is_some();
    let mut from: Vec<String> = vec![];
    statements(&command.to_lowercase()).iter().any(|s| {
        // Each variable it names, and whether it sets it.
        let named: Vec<(&str, bool)> = (s.split('$').skip(1))
            .map(|v| {
                let end = v.find(|c: char| !c.is_alphanumeric() && c != '_');
                let (name, rest) = v.split_at(end.unwrap_or(v.len()));
                let rest = rest.trim_start();
                (name, rest.starts_with('=') || rest.starts_with("+="))
            })
            .collect();
        let has = runs(s, listed) || named.iter().any(|(n, _)| from.iter().any(|f| f == n));
        if has {
            from.extend(named.iter().filter(|v| v.1).map(|v| v.0.to_string()));
        }
        has && runs(s, stops)
    })
}

/// A PowerShell line's statements, cut at `;`, `&&`, `||` and new lines outside brackets. Quotes are
/// passed over, as the whole line can be one's text (`powershell -Command "…"`).
fn statements(line: &str) -> Vec<&str> {
    let (mut all, mut from, mut depth) = (vec![], 0, 0usize);
    for (at, ch) in line.char_indices() {
        let (before, after) = (line[from..at].trim_end(), &line[at + ch.len_utf8()..]);
        let ends = match ch {
            '(' | '{' => {
                depth += 1;
                false
            }
            ')' | '}' => {
                depth = depth.saturating_sub(1);
                false
            }
            ';' => true,
            '&' | '|' => after.starts_with(ch),
            // Not where the next line goes on with this one.
            '\n' => {
                !before.ends_with(['|', '`', '=', ','])
                    && !after.trim_start().starts_with(['|', '{'])
            }
            _ => false,
        };
        if ends && depth == 0 {
            all.push(before);
            from = at + 1;
        }
    }
    all.push(line[from..].trim_end_matches(['"', '\'']));
    all
}
