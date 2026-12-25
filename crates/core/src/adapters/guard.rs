//! The agent CLIs' guard [D175]: an agent's shell command that starts an agent CLI itself is refused,
//! in every agent. Run that way it is unseen by Brigadier, outside its launch and on the user's own
//! account; another agent's skill runs through `brigadier skill run`, other work through a worker.
//! Brigadier's own launches (hosts, `skill run`, workers) start no shell command, so pass by.

pub mod asked;
pub mod browser;
pub mod device;
pub mod line;
pub mod steer;
pub mod worker;

/// Its refusal, naming the CLI.
pub fn refusal(cli: &str) -> String {
    format!(
        "Refused: `{cli}` is an agent's CLI, and an agent here never starts one itself: it would run unseen, on the user's account. Another agent's skill runs with `brigadier skill run <name>` (`brigadier skill` lists them); other work goes to a worker, `brigadier start`."
    )
}

/// A heredoc body's mark, as the first character of its word.
const BODY: char = '\0';

/// A shell's options that take a value.
const SHELL_VALUES: [&str; 6] = ["-o", "+o", "-O", "+O", "--rcfile", "--init-file"];

/// Shells, whose `-c` script is read too.
pub(crate) const SHELLS: [&str; 5] = ["sh", "bash", "zsh", "dash", "fish"];

/// Windows' shells, whose script is every word after `-Command` (`-c`), or cmd's `/c` (`/k`).
const WINDOWS_SHELLS: [&str; 3] = ["powershell", "pwsh", "cmd"];

/// Words that run the next word as the program, each with its options that take a value.
// Long options too: GNU's take their value as the next word as well as after `=`.
#[rustfmt::skip]
const BEFORE: [(&str, &[&str]); 20] = [
    ("env", &["-u", "-C", "-P", "-S", "--unset", "--chdir", "--split-string"]),
    ("exec", &["-a"]),
    ("nohup", &[]),
    ("setsid", &[]),
    ("time", &["-f", "-o", "--format", "--output"]),
    ("sudo", &["-u", "-g", "-C", "-D", "-h", "-p", "-R", "-T", "-U", "-r", "-t", "--user", "--group",
        "--close-from", "--chdir", "--host", "--prompt", "--chroot", "--command-timeout", "--other-user",
        "--role", "--type"]),
    ("nice", &["-n", "--adjustment"]),
    ("caffeinate", &["-t", "-w"]),
    ("xargs", &["-I", "-L", "-n", "-P", "-s", "-d", "-E", "-a", "--max-args", "--max-procs", "--max-chars",
        "--delimiter", "--arg-file"]),
    ("timeout", &["-s", "-k", "--signal", "--kill-after"]),
    ("gtimeout", &["-s", "-k", "--signal", "--kill-after"]),
    ("stdbuf", &["-i", "-o", "-e", "--input", "--output", "--error"]),
    ("if", &[]),
    ("elif", &[]),
    ("while", &[]),
    ("until", &[]),
    ("then", &[]),
    ("else", &[]),
    ("do", &[]),
    ("!", &[]),
];

/// The agent CLI `command` starts as a program of its own, by an adapter's name, its program's name
/// or the file the user chose for it in Settings, if any. Each part between `;`, `&&`, `|`, `(`, a
/// backtick or a new line outside quotes, and each `$(…)` in double quotes, is read, past `NAME=value`s
/// redirections and wrappers (`command` too, but not its `-v` look-up); `sh -c`'s, `env -S`'s and
/// `eval`'s script too, and a heredoc a shell reads; a comment, or a heredoc another program reads, isn't.
// shortcut: a program an interpreter starts (python's subprocess, node's spawn) isn't read, nor a `$(…)` in an
// unquoted heredoc's body, nor a heredoc piped into a shell; a PATH shim would catch them. A `case`
// pattern (`claude|codex)`) reads as a command and is refused; upgrade if a real script hits it.
pub fn starts_agent(command: &str) -> Option<String> {
    let names: Vec<String> = (super::all().into_iter())
        .filter(|a| a.name() != "fake")
        .flat_map(|a| {
            let chosen = super::setup::chosen(a.name())
                .and_then(|p| p.file_name().map(|f| f.to_string_lossy().into_owned()));
            [
                Some(a.name().to_string()),
                Some(a.bin().0.to_string()),
                chosen,
            ]
        })
        .flatten()
        .filter(|n| !n.is_empty())
        .collect();
    started(
        command,
        &|file, words| {
            if !names.contains(&file.to_string()) {
                return None;
            }
            let rest: Vec<String> = words.collect();
            let info_only = !rest.is_empty()
                && rest
                    .iter()
                    .all(|w| matches!(w.as_str(), "--version" | "-V" | "--help" | "-h"));
            (!info_only).then(|| file.into())
        },
        0,
        false,
    )
}

/// What of `command` can run: all of it, as written, but a lone brief to Brigadier (a worker's brief,
/// a message, a note) is words, which may name what the reader mustn't run [D28]. Beside anything
/// else (a pipe, another command, a heredoc, an expansion) it's read whole, as its output or an
/// expansion can become a command.
pub fn said(command: &str) -> String {
    lone(command, 0).unwrap_or_else(|| command.to_string())
}

/// `command` less its briefs, if nothing beside them runs but what only sets the shell up: a `cd`,
/// or Claude Code's wrapper round each command (its snapshot, its options, `eval`, then `pwd`),
/// whose own words are still read. Nothing that can run Brigadier's reply or a file: no `$(…)`,
/// backtick or `<(…)`.
fn lone(command: &str, depth: u8) -> Option<String> {
    const PROSE: [&str; 4] = ["start", "send", "keep", "mockup"];
    const OPTIONS: [&str; 4] = ["setopt", "shopt", "unalias", "unset"];
    let c: Vec<char> = command.chars().collect();
    // A backtick escaped by an odd run of backslashes is a character, not a substitution.
    let tick = |at: usize| c[..at].iter().rev().take_while(|&&b| b == '\\').count() % 2 == 0;
    let runs = (c.windows(2)).any(|w| matches!(w, ['$' | '<' | '>', '(']))
        || (0..c.len()).any(|at| c[at] == '`' && tick(at));
    if runs || command.contains("<<") || depth > 2 {
        return None;
    }
    let mut kept = vec![];
    for (at, part) in parts(command, false).into_iter().enumerate() {
        let mut words = (part.iter()).skip_while(|w| {
            redirection(w).is_some() || w.find('=').is_some_and(|at| !w[..at].contains('/'))
        });
        let next = |words: &mut dyn Iterator<Item = &String>, ok: &dyn Fn(&str) -> bool| {
            words.next().is_some_and(|w| ok(w))
        };
        match words.next().map(|p| p.rsplit('/').next().unwrap_or(p)) {
            // Assignments and redirections alone: kept, as a later `eval "$X"` runs them.
            None => kept.push(part.join(" ")),
            Some("eval") => kept.push(lone(
                &words.cloned().collect::<Vec<_>>().join(" "),
                depth + 1,
            )?),
            Some("brigadier")
                if next(&mut words, &|s| PROSE.contains(&s))
                    && part.iter().all(|w| !w.contains('$')) => {}
            // A shell's `-c` script alone, as Codex gives each command (`bash -lc '…'`).
            Some(sh) if SHELLS.contains(&sh) => {
                let rest: Vec<&String> = words.collect();
                let [options @ .., script] = rest.as_slice() else {
                    return None;
                };
                let short = |o: &&String| o.starts_with('-') && !o.starts_with("--");
                if !(options.iter().all(short) && options.iter().any(|o| o.contains('c'))) {
                    return None;
                }
                kept.push(lone(script, depth + 1)?);
            }
            // Output read by the agent, as `brigadier keep "…" 2>&1 | tail -1` reads Brigadier's
            // answer; their words are still read.
            Some("cd" | "true" | "pwd" | "tail" | "head" | "echo") => kept.push(part.join(" ")),
            // Read-only filters on that output, as `| cut -c1-240` is.
            Some("cut" | "tr" | "wc" | "sort" | "uniq") => kept.push(part.join(" ")),
            Some("builtin") if next(&mut words, &|s| OPTIONS.contains(&s)) => {
                kept.push(part.join(" "))
            }
            // Only first, as the wrapper does: no brief has written anything yet.
            Some("source")
                if at == 0
                    && depth == 0
                    && next(&mut words, &|s| s.contains("/shell-snapshots/snapshot-")) =>
            {
                kept.push(part.join(" "))
            }
            Some(_) => return None,
        }
    }
    Some(kept.join(" ; "))
}

/// What a program `command` starts, with its words, gives `found`, as `starts_agent` reads it.
pub(crate) type Found<'a> = &'a dyn Fn(&str, std::vec::IntoIter<String>) -> Option<String>;

pub(crate) fn started(
    command: &str,
    found: Found,
    depth: u8,
    windows_paths: bool,
) -> Option<String> {
    scan(command, found, None, depth, windows_paths)
}

/// `started`, giving `writes` too each part's words whole, a nested shell's or `eval`'s script's as
/// well: its redirections, a lone or leading one too, before `found` drops them.
pub(crate) fn scan(
    command: &str,
    found: Found,
    writes: Option<Found>,
    depth: u8,
    windows_paths: bool,
) -> Option<String> {
    let unwrapped = windows_paths.then(|| line::one_quote(command));
    let command = unwrapped.as_deref().unwrap_or(command);
    parts(command, windows_paths).into_iter().find_map(|words| {
        if let Some(why) = writes.and_then(|w| w("", words.clone().into_iter())) {
            return Some(why);
        }
        let (mut words, mut takes): (_, &[&str]) = (words.into_iter(), &[]);
        while let Some(word) = words.next() {
            if let Some(apart) = redirection(&word) {
                if apart {
                    words.next();
                }
                continue;
            }
            // `env -S`'s string is more of env's own words: its options, then the command line.
            if let Some(line) = (takes == BEFORE[0].1)
                .then(|| {
                    (word.strip_prefix("-S"))
                        .or(word.strip_prefix("--split-string="))
                        .or((word == "--split-string").then_some(""))
                })
                .flatten()
            {
                // Its string is the next word when not attached (`-S 'claude -p x'`).
                let line = match line {
                    "" => words.next().unwrap_or_default(),
                    l => l.to_string(),
                };
                let mut more = line::split_string(&line);
                more.extend(words);
                words = more.into_iter();
                continue;
            }
            let file = line::program(&word, windows_paths);
            let assigns = word.find('=').is_some_and(|at| !word[..at].contains('/'));
            let length = word
                .trim_end_matches(['s', 'm', 'h', 'd'])
                .parse::<f64>()
                .is_ok();
            if takes.contains(&word.as_str()) {
                words.next(); // the option's value
                continue;
            }
            // Windows' shell round a script, as Codex wraps each command there
            // (`powershell.exe -Command "<script>"`), read as a command of its own.
            if windows_paths && WINDOWS_SHELLS.contains(&file.as_str()) {
                let runs = |w: &String| {
                    let w = w.to_lowercase();
                    let flag = w.strip_prefix(['-', '/']).unwrap_or_default();
                    matches!(w.as_str(), "/c" | "/k" | "/r")
                        || !flag.is_empty() && "command".starts_with(flag)
                };
                let script: Vec<String> = words.skip_while(|w| !runs(w)).skip(1).collect();
                if script.is_empty() {
                    return found(&file, vec![].into_iter());
                }
                // cmd runs the rest of its line as it stands, quotes kept; PowerShell joins its words.
                if file == "cmd" && script.len() > 1 {
                    words = script.into_iter();
                    continue;
                }
                return (depth < 4)
                    .then(|| scan(&script.join(" "), found, writes, depth + 1, windows_paths))
                    .flatten();
            }
            if file == "eval" || SHELLS.contains(&file.as_str()) {
                // Its script (`-c`'s, a heredoc's it reads, or eval's words), read as a command of its own.
                let script = match file.as_str() {
                    "eval" => words
                        .filter(|w| !w.starts_with(BODY))
                        .collect::<Vec<_>>()
                        .join(" "),
                    _ => {
                        // Past its options, and the values `-o pipefail`'s kind take.
                        let mut script = None;
                        while let Some(w) = words.next() {
                            if redirection(&w) == Some(true) || SHELL_VALUES.contains(&w.as_str()) {
                                words.next();
                            } else if !w.starts_with(['-', '+']) && redirection(&w).is_none() {
                                script = Some(w);
                                break;
                            }
                        }
                        // None: it runs what's piped in, for `found` to judge.
                        let Some(script) = script else {
                            return found(&file, vec![].into_iter());
                        };
                        script.replacen(BODY, "", 1)
                    }
                };
                return (depth < 4)
                    .then(|| scan(&script, found, writes, depth + 1, windows_paths))
                    .flatten();
            }
            // `command -v claude` only looks it up; `command claude` runs it.
            if file == "command" && words.clone().next().is_some_and(|w| w == "-v" || w == "-V") {
                return None;
            }
            if let Some((_, options)) = BEFORE.iter().find(|(w, _)| *w == file) {
                takes = options;
                continue;
            }
            if assigns || word.starts_with('-') || length || file == "command" {
                continue;
            }
            return found(&file, words);
        }
        None
    })
}

/// A redirection word (`2>/dev/null`, `>`): whether its target is the next word.
fn redirection(word: &str) -> Option<bool> {
    let op = word.trim_start_matches(|c: char| c.is_ascii_digit());
    // `&>f`, `&>>f`: both outputs to one file.
    let op = op
        .strip_prefix('&')
        .filter(|o| o.starts_with('>'))
        .unwrap_or(op);
    op.starts_with(['<', '>'])
        .then(|| op.chars().all(|c| "<>&|".contains(c)))
}

/// Its parts, each its words, read as the shell reads them: quotes and backslashes taken off, a
/// separator inside quotes a word's, but a `$(…)` or backtick inside double quotes a part of its
/// own, its outer words kept; comments dropped; a heredoc's body a last word of the part that opens
/// it, marked `BODY`.
fn parts(command: &str, windows_paths: bool) -> Vec<Vec<String>> {
    let c: Vec<char> = command.chars().chain([';']).collect();
    let (mut all, mut words, mut word, mut quote) = (vec![], vec![], String::new(), None);
    // Each substitution opened inside double quotes: the quote, closer, words and word to go back to.
    let mut inside: Vec<(Option<char>, char, Vec<String>, String)> = vec![];
    // Heredocs opened on this line, by their end words and parts: their bodies start on the next.
    let mut ends: Vec<(String, bool, usize)> = vec![];
    let cut = |words: &mut Vec<String>, word: &mut String, all: &mut Vec<Vec<String>>| {
        if !word.is_empty() {
            words.push(std::mem::take(word));
        }
        if !words.is_empty() {
            all.push(std::mem::take(words));
        }
    };
    let mut i = 0;
    while let Some(&ch) = c.get(i) {
        i += 1;
        match (quote, ch) {
            (Some('\''), '\'') => quote = None,
            (Some('\''), ch) => word.push(ch),
            // Windows paths reach the guards from cmd and PowerShell, where a backslash escapes nothing.
            (Some('"') | None, '\\') if windows_paths => word.push(ch),
            (Some('"') | None, '\\') => {
                // A newline after it joins the lines; in double quotes only `$`, a backtick, `"`
                // and `\` are escaped.
                match c.get(i) {
                    Some('\n') => {}
                    Some(&n) if quote.is_some() && !"$`\"\\".contains(n) => word.extend(['\\', n]),
                    Some(&n) => word.push(n),
                    None => {}
                }
                i += 1;
            }
            (Some('"'), '$' | '`') if ch == '`' || c.get(i) == Some(&'(') => {
                i += usize::from(ch == '$');
                let end = if ch == '$' { ')' } else { '`' };
                inside.push((
                    quote.take(),
                    end,
                    std::mem::take(&mut words),
                    std::mem::take(&mut word),
                ));
            }
            (None, ch) if inside.last().is_some_and(|(_, end, ..)| *end == ch) => {
                cut(&mut words, &mut word, &mut all);
                (quote, _, words, word) = inside.pop().expect("checked");
            }
            (Some(q), ch) if ch == q => quote = None,
            (Some(_), ch) => word.push(ch),
            (None, '\'' | '"') => quote = Some(ch),
            // `${HOME}`: a parameter, inside its word, not a group's braces; a `$(…)` or backtick
            // in it (`${X:-$(…)}`) read as parts of their own.
            (None, '$') if c.get(i) == Some(&'{') => {
                let from = i - 1;
                while let Some(&n) = c.get(i - 1) {
                    i += 1;
                    if n == '}' {
                        break;
                    }
                }
                let expansion: String = c[from..(i - 1).min(c.len())].iter().collect();
                if let Some(at) = expansion
                    .find("$(")
                    .map(|at| at + 2)
                    .or_else(|| expansion.find('`').map(|at| at + 1))
                {
                    all.extend(parts(&expansion[at..], windows_paths));
                }
                word.push_str(&expansion);
            }
            // `claude>out`, `claude</dev/null`: the redirection starts a word of its own.
            (None, '<' | '>')
                if !word.is_empty()
                    && !word.ends_with(['<', '>'])
                    && !word.chars().all(|c| c.is_ascii_digit())
                    && word != "&"
                    && !(ch == '<' && c.get(i) == Some(&'<')) =>
            {
                words.push(std::mem::take(&mut word));
                word.push(ch);
            }
            // PowerShell's `$r = brigadier …`, spaced or not, runs it; `$r = "…"` only keeps the text.
            (None, '=')
                if windows_paths
                    && words.len() + usize::from(!word.is_empty()) == 1
                    && words.first().unwrap_or(&word).starts_with('$')
                    && !matches!(c[i..].iter().find(|n| **n != ' '), Some('"' | '\'')) =>
            {
                words.clear();
                word.clear();
            }
            // `>&2`, `2<&0`: a redirection's, not a separator.
            (None, '&') if word.ends_with(['<', '>']) => word.push(ch),
            // `&>f`, `&>>f`: a redirection of both outputs, not a separator.
            (None, '&') if c.get(i) == Some(&'>') => {
                if !word.is_empty() {
                    words.push(std::mem::take(&mut word));
                }
                word.push(ch);
            }
            (None, '#') if word.is_empty() => {
                while c.get(i).is_some_and(|n| *n != '\n') {
                    i += 1;
                }
            }
            (None, '<') if c.get(i) == Some(&'<') => {
                if c.get(i + 1) == Some(&'<') {
                    i += 2; // a here-string: its word is on its line
                    continue;
                }
                i += 1;
                let tabs = c.get(i) == Some(&'-');
                i += usize::from(tabs);
                while c.get(i).is_some_and(|n| *n == ' ' || *n == '\t') {
                    i += 1;
                }
                let mut end = String::new();
                while let Some(&n) = c
                    .get(i)
                    .filter(|n| !n.is_whitespace() && !";|&<>()".contains(**n))
                {
                    if !"'\"\\".contains(n) {
                        end.push(n);
                    }
                    i += 1;
                }
                // The part that opens it is the next cut: its words so far, or a cut before it.
                ends.extend((!end.is_empty()).then_some((end, tabs, all.len())));
            }
            (None, '\n') if !ends.is_empty() => {
                cut(&mut words, &mut word, &mut all);
                for (end, tabs, at) in std::mem::take(&mut ends) {
                    let mut body = String::from(BODY);
                    while i < c.len() {
                        let from = i;
                        while c.get(i).is_some_and(|n| *n != '\n') {
                            i += 1;
                        }
                        let line: String = c[from..i].iter().collect();
                        i += 1;
                        // `<<-` takes off leading tabs only; `<<` ends at the word alone.
                        if (if tabs {
                            line.trim_start_matches('\t')
                        } else {
                            &line
                        }) == end
                        {
                            break;
                        }
                        body.extend([line.as_str(), "\n"]);
                    }
                    if let Some(part) = all.get_mut(at) {
                        part.push(body);
                    }
                }
            }
            (None, ' ' | '\t') => {
                if !word.is_empty() {
                    words.push(std::mem::take(&mut word));
                }
            }
            // `>|`, a redirection that overwrites, not a pipe.
            (None, '|') if i >= 2 && c[i - 2] == '>' && (i < 3 || c[i - 3] != '\\') => {
                word.push('|')
            }
            (None, ch) if ch.is_whitespace() || ";|&()`{}".contains(ch) => {
                cut(&mut words, &mut word, &mut all)
            }
            (None, ch) => word.push(ch),
        }
    }
    cut(&mut words, &mut word, &mut all);
    all
}
