//! The browser guard: while Settings › Browser has agents browse in Brigadier's browser, a shell
//! command that opens a page in another browser is refused for `brigadier browser`, so the user
//! sees the page and their own browsers stay theirs. Test runs (`playwright test`, `vitest`,
//! `cypress run`) and plain requests (`curl`, `wget`) stay the agent's.

/// Each browser's own program or app, by its whole name, lowercased.
pub const PROGRAMS: [&str; 20] = [
    "safari",
    "google chrome",
    "google-chrome",
    "google-chrome-stable",
    "chrome",
    "chromium",
    "chromium-browser",
    "firefox",
    "brave",
    "brave browser",
    "brave-browser",
    "microsoft edge",
    "microsoft-edge",
    "msedge",
    "arc",
    "dia",
    "zen",
    "zen browser",
    "opera",
    "vivaldi",
];

/// A word of each browser's name, lowercased.
const BROWSERS: [&str; 13] = [
    "chrome", "chromium", "safari", "firefox", "edge", "msedge", "brave", "arc", "dia", "opera",
    "vivaldi", "helium", "zen",
];

fn words(name: &str) -> impl Iterator<Item = String> {
    let words = name.split(|c: char| !c.is_alphanumeric());
    words.filter(|w| !w.is_empty()).map(str::to_lowercase)
}

/// Whether `app`, an app's name, path or bundle id, is a browser's.
// shortcut: browsers by name; upgrade if one it doesn't know matters.
pub fn named(app: &str) -> bool {
    let app = app.trim_end_matches('/').rsplit(['/', '\\']).next();
    words(app.unwrap_or("")).any(|w| BROWSERS.contains(&w.as_str()))
}

/// Whether `file` is a browser's own program (`google-chrome-stable`), not one named after it
/// (`chrome-launcher`). Some names are other programs' too: their apps go through `open -a`.
fn is_program(file: &str) -> bool {
    let rest = ["google", "microsoft", "browser", "stable"];
    named(file)
        && words(file).all(|w| [&BROWSERS[..], &rest].concat().contains(&w.as_str()))
        && !matches!(file, "arc" | "dia" | "zen" | "edge" | "helium")
}

/// Whether agents browse in Brigadier's browser: so unless the user set it to their default one.
pub fn ours() -> bool {
    crate::writer::git_setting("agent_browser").as_deref() != Some("system")
}

/// Why `command` is refused: it opens a page in another browser while agents browse in Brigadier's.
pub fn opens(command: &str) -> Option<String> {
    let what = super::started(command, &program, 0, cfg!(windows)).filter(|_| ours())?;
    Some(format!(
        "Refused: `{what}` opens a page outside Brigadier's browser, which Settings › Browser has agents use. Use `brigadier browser` (`brigadier help browser`); test runs and curl stay yours."
    ))
}

fn url(word: &str) -> bool {
    word.starts_with("http://") || word.starts_with("https://")
}

fn program(file: &str, mut words: std::vec::IntoIter<String>) -> Option<String> {
    let file = file.to_lowercase();
    match file.trim_end_matches(".exe") {
        "open" | "xdg-open" | "gio" | "sensible-browser" | "x-www-browser" => {
            let mut opens = false;
            while let Some(w) = words.next() {
                let app = matches!(w.as_str(), "-a" | "-b")
                    .then(|| words.next())
                    .flatten();
                opens |= url(&w) || app.is_some_and(|a| named(&a) || a.contains("browser"));
            }
            opens.then(|| format!("{file} <a browser or URL>"))
        }
        // PowerShell's `open`, of an address or a browser's own program; what it hands that isn't.
        "start-process" => started(words)
            .filter(|w| url(w) || is_program(&super::line::program(w, true)))
            .map(|_| "Start-Process <a browser or URL>".into()),
        // A runner's package, as `npx playwright open` names it.
        "npx" | "bunx" | "pnpx" | "pnpm" | "yarn" | "bun" => {
            let mut rest = words
                .skip_while(|w| w.starts_with('-') || matches!(w.as_str(), "exec" | "dlx" | "x"));
            let next = rest.next()?;
            program(&next, rest.collect::<Vec<_>>().into_iter())
        }
        f if f == "playwright" || f.starts_with("playwright@") || f.starts_with("@playwright/") => {
            let verb = words.find(|w| !w.starts_with('-'))?;
            let ad_hoc = ["open", "screenshot", "codegen", "pdf", "cr", "ff", "wk"];
            ad_hoc
                .contains(&verb.as_str())
                .then(|| format!("playwright {verb}"))
        }
        f if is_program(f) && words.as_slice() != ["--version"] => Some(f.to_string()),
        _ => None,
    }
}

/// What `Start-Process` (cmd's `start` too) starts: `-FilePath`'s value, else its first word that is
/// no option or an option's value.
fn started(mut words: std::vec::IntoIter<String>) -> Option<String> {
    const SWITCHES: [&str; 5] = [
        "-wait",
        "-passthru",
        "-nonewwindow",
        "-usenewenvironment",
        "-loaduserprofile",
    ];
    let mut first = None;
    while let Some(word) = words.next() {
        let w = word.to_lowercase();
        let is = |p: &str| w.len() > 1 && p.starts_with(&w);
        if is("-filepath") {
            return words.next();
        } else if w == "/d" || w.starts_with('-') && !SWITCHES.iter().any(|s| is(s)) {
            // Its value, a list's every word (`'a', 'b'`).
            while words.next().is_some_and(|v| v.ends_with(',')) {}
        } else if !w.starts_with(['-', '/']) {
            first.get_or_insert(word);
        }
    }
    first
}

/// A library MCP server's refusal while agents browse in Brigadier's and it drives a browser of
/// its own, by its name, command, arguments or address.
pub fn competes(server: &serde_json::Value) -> Option<String> {
    const SERVERS: [&str; 5] = [
        "playwright",
        "puppeteer",
        "chrome-devtools",
        "browser-use",
        "browsermcp",
    ];
    let said = [
        &server["name"],
        &server["command"],
        &server["args"],
        &server["url"],
    ]
    .map(|v| v.to_string().to_lowercase())
    .join(" ");
    (ours() && SERVERS.iter().any(|s| said.contains(s))).then(|| format!("Refused: {} drives its own browser, and Settings › Browser has agents browse in Brigadier's. Use `brigadier browser`. If the user asked for it, ask them to set Agents browse in to their default browser.", server["name"].as_str().unwrap_or("this server")))
}
