//! The browser guard: while Settings › Browser has agents browse in Brigadier's browser, a shell
//! command that opens a page in another browser is refused for `brigadier browser`, so the user
//! sees the page and their own browsers stay theirs. Test runs (`playwright test`, `vitest`,
//! `cypress run`) and plain requests (`curl`, `wget`) stay the agent's.

/// Browsers by their program's or app's name, lowercased.
const BROWSERS: [&str; 20] = [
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

/// Whether agents browse in Brigadier's browser: so unless the user set it to their default one.
pub fn ours() -> bool {
    crate::writer::git_setting("agent_browser").as_deref() != Some("system")
}

/// Why `command` is refused: it opens a page in another browser while agents browse in Brigadier's.
pub fn opens(command: &str) -> Option<String> {
    let what = super::started(command, &program, 0, cfg!(windows)).filter(|_| ours())?;
    Some(format!(
        "Refused: `{what}` opens a page outside Brigadier's browser, which Settings › Browser has agents use. Use `brigadier browser` (`brigadier help browser`); test runs and curl stay yours. If the user asked for another browser, ask them to set Agents browse in to their default browser."
    ))
}

fn browser(name: &str) -> bool {
    let name = name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(name)
        .to_lowercase();
    let name = name.trim_end_matches(".app").trim_end_matches(".exe");
    BROWSERS.contains(&name)
}

fn url(word: &str) -> bool {
    word.starts_with("http://") || word.starts_with("https://")
}

fn program(file: &str, words: std::vec::IntoIter<String>) -> Option<String> {
    let mut words = words.filter(|w| super::redirection(w).is_none());
    let file = file.to_lowercase();
    match file.trim_end_matches(".exe") {
        "open" | "xdg-open" | "gio" | "sensible-browser" | "x-www-browser" => {
            let mut opens = false;
            while let Some(w) = words.next() {
                let app = matches!(w.as_str(), "-a" | "-b")
                    .then(|| words.next())
                    .flatten();
                opens |= url(&w) || app.is_some_and(|a| browser(&a) || a.contains("browser"));
            }
            opens.then(|| format!("{file} <a browser or URL>"))
        }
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
        // Arc's, Dia's and Zen's names are other programs' too: their apps go through `open -a`.
        f if browser(f) && !matches!(f, "arc" | "dia" | "zen") => Some(f.to_string()),
        _ => None,
    }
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
