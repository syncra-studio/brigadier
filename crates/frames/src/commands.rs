//! Which programs a shell command line runs, through its wrappers, scripts and `brigadier check`.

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

/// One program of a command line, its output redirects to files taken out as what it writes.
#[derive(Default)]
pub struct Part {
    pub text: String,
    /// Behind a `|`: it filters what came before.
    pub piped: bool,
    pub writes: Vec<String>,
}

/// A command line's programs, split at `|`, `&&`, `||`, `;`, `&` and newlines outside quotes and
/// parentheses; comments and a heredoc's body are left out, but a shell's, its script.
pub fn parts(command: &str) -> Vec<Part> {
    let mut out = vec![Part::default()];
    let mut heredoc: Option<String> = None;
    let mut depth = 0u32;
    let mut chars = command.chars().peekable();
    // A word as written, up to a blank or an operator, its quotes kept.
    let word = |chars: &mut std::iter::Peekable<std::str::Chars>| {
        while chars.next_if(|c| *c == ' ' || *c == '\t').is_some() {}
        let mut w = String::new();
        while let Some(c) = chars.next_if(|c| !c.is_whitespace() && !"|&;<>()".contains(*c)) {
            w.push(c);
            // A quoted one (`>"status log"`) runs to its closing quote.
            if matches!(c, '\'' | '"') {
                for n in chars.by_ref() {
                    w.push(n);
                    if n == c {
                        break;
                    }
                }
            }
        }
        w
    };
    while let Some(c) = chars.next() {
        let part = out.last_mut().expect("one part at least");
        match c {
            // A comment runs to its line's end; its `'` opens no quote.
            '#' if part.text.is_empty() || part.text.ends_with([' ', '\t']) => {
                while chars.next_if(|n| *n != '\n').is_some() {}
            }
            '\'' | '"' => {
                part.text.push(c);
                while let Some(n) = chars.next() {
                    part.text.push(n);
                    if n == '\\' && c == '"' {
                        part.text.extend(chars.next());
                    } else if n == c {
                        break;
                    }
                }
            }
            // A line continued (`&& \` at its end) goes on as one.
            '\\' if chars.next_if_eq(&'\n').is_some() => {}
            '\\' => {
                part.text.push(c);
                part.text.extend(chars.next());
            }
            '(' => {
                depth += 1;
                part.text.push(c);
            }
            ')' => {
                depth = depth.saturating_sub(1);
                part.text.push(c);
            }
            _ if depth > 0 => part.text.push(c),
            '>' | '&' if c == '>' || chars.peek() == Some(&'>') => {
                if c == '&' {
                    chars.next();
                }
                // `2>`: its descriptor goes with it.
                let digits = part.text.len()
                    - part
                        .text
                        .trim_end_matches(|d: char| d.is_ascii_digit())
                        .len();
                if digits > 0 && part.text[..part.text.len() - digits].ends_with([' ', '\t']) {
                    part.text.truncate(part.text.len() - digits);
                }
                chars.next_if(|n| *n == '>' || *n == '|');
                while chars.next_if(|c| *c == ' ' || *c == '\t').is_some() {}
                if chars.next_if(|n| *n == '&').is_some() {
                    word(&mut chars);
                    continue;
                }
                let file = words(&word(&mut chars))
                    .into_iter()
                    .next()
                    .unwrap_or_default();
                if !file.is_empty() && !file.starts_with("/dev/") {
                    part.writes.push(file);
                }
            }
            '<' => {
                if chars.next_if(|n| *n == '<').is_some() {
                    // A here-string's word; a heredoc's body from the next line to its delimiter.
                    if chars.next_if(|n| *n == '<').is_some() {
                        word(&mut chars);
                        continue;
                    }
                    chars.next_if(|n| *n == '-');
                    heredoc = words(&word(&mut chars)).into_iter().next();
                } else {
                    chars.next_if(|n| *n == '(');
                    word(&mut chars);
                }
            }
            '\n' if heredoc.is_some() => {
                let end = heredoc.take().unwrap_or_default();
                let mut body = String::new();
                loop {
                    let line: String = chars.by_ref().take_while(|c| *c != '\n').collect();
                    if line.trim() == end || chars.peek().is_none() {
                        break;
                    }
                    body.extend([&line, "\n"]);
                }
                // A shell's (`bash <<'EOF'`) is its script; anyone else's is data.
                let words = words(&part.text);
                if (words.first()).is_some_and(|w| matches!(basename(w), "sh" | "bash" | "zsh")) {
                    out.extend(parts(&body));
                }
                out.push(Part::default());
            }
            '|' | '&' | ';' | '\n' => {
                let piped = c == '|' && chars.next_if(|n| *n == '|').is_none();
                if c == '&' {
                    chars.next_if(|n| *n == '&');
                }
                chars.next_if(|n| piped && *n == '&');
                out.push(Part {
                    piped,
                    ..Part::default()
                });
            }
            c => part.text.push(c),
        }
    }
    out
}

/// A call through the relay, `brigadier mcp call <server> <tool> ['<json>']` (or `tools`), as its server, tool
/// and arguments, so a worker's plugin call reads as the lead's own does [D567, D768]. Its output's
/// redirects and pipes (`2>&1 | head`) are left out; a line that runs anything else isn't one.
pub fn relay_call(command: &str) -> Option<(String, String, String)> {
    let words = words(&unwrap_shell(command));
    let chained = |w: &String| matches!(w.as_str(), "&&" | "||" | ";" | "&") || w.ends_with(';');
    if command.contains('\n') || words.iter().any(chained) {
        return None;
    }
    let mut w = (words.iter().map(String::as_str)).take_while(|w| {
        let redirect = w
            .trim_start_matches(|c: char| c.is_ascii_digit())
            .starts_with('>');
        *w != "|" && !redirect
    });
    let head = [w.next()?, w.next()?, w.next()?];
    let tools = head[2] == "tools"; // its tools' list, a row of that server's too [D215]
    if basename(head[0]) != "brigadier" || head[1] != "mcp" || !tools && head[2] != "call" {
        return None;
    }
    let (server, tool) = (w.next()?, if tools { "tools" } else { w.next()? });
    let args = w.next().filter(|a| !a.starts_with('-')).unwrap_or("{}");
    Some((server.into(), tool.into(), args.into()))
}

/// `/bin/zsh -lc 'wc -l a.py'`, `powershell.exe -NoProfile -Command "wc -l a.py"` and
/// `cd /tmp/x && wc -l a.py` → `wc -l a.py`.
pub fn unwrap_shell(command: &str) -> String {
    past_cds(&unshelled(command))
}

fn unshelled(command: &str) -> String {
    let c = command.trim();
    if let Some((posix, body)) = script(c) {
        // A POSIX shell's script is its next word, its quotes undone as the shell would; PowerShell's
        // and cmd's is the rest, one pair of quotes around it undone.
        let body = body.trim();
        let quoted = (body.chars().next()).filter(|&q| body.len() > 1 && body.ends_with(q));
        return match (posix, quoted) {
            (true, _) => words(body).into_iter().next().unwrap_or_default(),
            (false, Some('\'')) => body[1..body.len() - 1].replace("''", "'"),
            (false, Some('"')) => body[1..body.len() - 1].replace("\\\"", "\""),
            (false, _) => body.to_string(),
        };
    }
    c.to_string()
}

fn past_cds(line: &str) -> String {
    let mut c = line.trim();
    while let Some(rest) = c.strip_prefix("cd ") {
        let rest = rest.trim_start();
        let arg_end = match rest.chars().next() {
            Some(q @ ('\'' | '"')) => rest[1..].find(q).map(|i| i + 2),
            _ => rest.find(char::is_whitespace),
        };
        // A folder that itself runs something is part of the command.
        let plain = arg_end.filter(|&i| {
            !rest[..i].contains([';', '|', '&', '<', '>', '`']) && !rest[..i].contains("$(")
        });
        match plain.and_then(|i| rest[i..].trim_start().strip_prefix("&&")) {
            Some(next) => c = next.trim_start(),
            None => break,
        }
    }
    c.to_string()
}

/// The line to ask about and to hold an allow to: the unwrapped command, or the whole line where
/// more follows a shell's script, which unwrapping drops.
pub fn asked_line(command: &str) -> String {
    past_cds(&typed_line(command))
}

/// The same with any `cd` it starts with kept.
pub fn typed_line(command: &str) -> String {
    match script(command.trim()) {
        Some((true, body)) if words(body).len() != 1 => command.trim().into(),
        _ => unshelled(command),
    }
}

/// The script a shell runs: (whether the shell is a POSIX one, what follows its `-c`, `-lc`,
/// `-Command` or `/c`), past plain flags before it: a path or an unknown flag there is a file it
/// runs instead. Its program may be a quoted Windows path.
fn script(command: &str) -> Option<(bool, &str)> {
    let (program, mut rest) = match command.strip_prefix('"') {
        Some(quoted) => quoted.split_once('"')?,
        None => command.split_once(char::is_whitespace)?,
    };
    let name = basename(program).to_ascii_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    let posix = matches!(name, "sh" | "bash" | "zsh");
    let (runs, plain): (&[&str], &[&str]) = match name {
        _ if posix => (&["-c", "-lc"], &["-l", "-i", "-e", "-u", "-x"]),
        "powershell" | "pwsh" => (
            &["-c", "-command"],
            &["-nologo", "-noprofile", "-noninteractive"],
        ),
        "cmd" => (&["/c"], &["/d", "/s", "/q"]),
        _ => return None,
    };
    loop {
        let (flag, after) = rest.trim_start().split_once(char::is_whitespace)?;
        // A POSIX shell's flags mean another thing in capitals.
        let flag = match posix {
            true => flag.to_string(),
            false => flag.to_ascii_lowercase(),
        };
        match flag.as_str() {
            f if runs.contains(&f) => return Some((posix, after)),
            f if plain.contains(&f) => rest = after,
            _ => return None,
        }
    }
}

/// A simple command's words, quotes and backslashes undone as the shell does; an unclosed quote
/// runs to the end.
pub fn words(command: &str) -> Vec<String> {
    let mut out = vec![];
    let mut chars = command.chars().peekable();
    loop {
        while chars.next_if(|c| c.is_whitespace()).is_some() {}
        if chars.peek().is_none() {
            return out;
        }
        let mut word = String::new();
        while let Some(c) = chars.next_if(|c| !c.is_whitespace()) {
            match c {
                '\'' => word.extend(chars.by_ref().take_while(|&c| c != '\'')),
                '"' => {
                    while let Some(c) = chars.next().filter(|&c| c != '"') {
                        match chars.next_if(|&n| c == '\\' && matches!(n, '"' | '\\' | '$' | '`')) {
                            Some(n) => word.push(n),
                            None => word.push(c),
                        }
                    }
                }
                '\\' => word.extend(chars.next()),
                c => word.push(c),
            }
        }
        out.push(word);
    }
}

pub fn basename(path: &str) -> &str {
    path.trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(path)
}
