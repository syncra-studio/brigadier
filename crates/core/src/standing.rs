//! The standing text each agent gets at launch [D527, D529], its parts' bytes held by `scripts/limits`.

pub mod extensions;
pub mod rules;

use crate::Ready;
use crate::agent::LINE;

/// The standing text's parts, each one where its rule can't live in a tool, a check or the
/// renderer, their bytes held by `scripts/limits` [D527, D529]: the commit style [D1029], and a
/// session's lead prompt [D58]: how the work splits [D143], and questions through the question tool
/// [D36]. Its first paragraph opens the text, its second follows the commands.
pub const COMMITS: &str = include_str!("standing/commits.txt");
pub const LEAD: &str = include_str!("standing/lead.txt");
/// A worker's own text [D59], laid out as the lead's: its one task, its result, its questions to its
/// lead, diagrams [D53].
const WORKER: &str = include_str!("standing/worker.txt");
/// `brigadier help`: the start text's commands are its lines, so the two can't differ. A worker has
/// its own, of what it may run.
pub const HELP: &str = include_str!("standing/help.txt");
const WORKER_HELP: &str = include_str!("standing/help-worker.txt");
/// What `brigadier offer` calls the browser, in the line of what's off.
const BROWSER_OFF: &str = "browser (web pages; till then they open in the user's default one)";
/// How a lead's jobs work when the user picked a model for one. It stays direct: put softer, a lead
/// kept such a job for itself.
pub const PICKED: &str = "A job that says \"on <agent> · <model>\" has the model the user picked for it. Unless you run on that model yourself, start a worker on that job for every task and every phase that fits it, without being told, even when it changes no code. Compare each task and each phase with those lines before you start it. When the cause or the answer must first be found, that is its own phase, on the job for finding out; what it finds then goes to the job that fits the fix. Only quick questions, small look-ups and tiny changes stay yours.";
/// The lead's brief in its folder, given with its first `brigadier start --brief` [D72, D14].
pub const BRIEF: &str = "brief.md";

/// What the user's settings give a launch's standing text, set by the CLI at launch.
#[derive(Clone, Default)]
pub struct Told {
    /// Startable jobs, for a lead.
    pub jobs: Vec<Job>,
    /// Settings › Routing's rules in words, for a lead.
    pub rule_lines: Vec<String>,
    /// Agents browse in Brigadier's browser (Settings › Browser).
    pub browser: bool,
    /// The extensions installed and on, and what only this chat has (`{chat}`'s ids).
    pub on: Vec<String>,
    /// Drawings on (Settings › Behavior): off, an agent hears nothing of them.
    pub drawings: bool,
    /// It's a skill's own run, which starts none.
    pub skill_run: bool,
    /// For a worker, its own routing job's `(name, instructions)`, when non-empty.
    pub job: Option<(String, String)>,
}

/// A job a lead may start: its name, what it's for, and the `agent · model` the user picked, none
/// where Brigadier picks.
#[derive(Clone, Default)]
pub struct Job {
    pub name: String,
    pub what: String,
    pub picked: Option<String>,
}

impl Job {
    /// Its line in every list an agent reads.
    pub fn line(&self) -> String {
        let on = (self.picked.as_ref()).map_or(String::new(), |m| format!(" (on {m})"));
        let what = match self.what.is_empty() {
            true => String::new(),
            false => format!(": {}", self.what),
        };
        format!("{}{on}{what}", self.name)
    }
}

/// The standing text an adapter passes at launch: who the agent is, the commit style (as Settings ›
/// Git has it), the line, a folder chat's repos [D494], the commands its role may use, what the
/// adapter adds (the user's own rules from Settings › Behavior, then `rules`: the rule files its CLI doesn't load [D11] and its own words), the user's
/// jobs or its own job's, then how it works, last. Every launch is naked; the text is chosen by
/// role [D58].
pub fn standing(spec: &Ready, rules: &str) -> String {
    // A run with no tools (the message writer, the queue's judge) gets the commit style alone: the
    // rest is about tools it hasn't, and would only end it (proposed) [D771].
    // A connector's helper too: its call's answer is its tool's own output, and the lead's or a
    // worker's text only sends it to tools it hasn't (proposed).
    if spec.opts.contains_key("no_tools") || spec.opts.contains_key("connector") {
        return crate::writer::style(COMMITS);
    }
    // A summary turn keeps its session's text, so its conversation's prompt cache holds.
    let head = format!("{} {}", agent_style(), LINE.trim());
    let repos = crate::folder::standing(spec).map_or(String::new(), |r| format!("{r}\n\n"));
    // A scheduled chat's agent changes its schedule when the user asks.
    let repos = match spec.opts.get("schedule") {
        Some(id) => format!(
            "{repos}This chat runs on the user's schedule {id}: `brigadier schedule` shows its name and timing. Change it only when they ask (`brigadier schedule --help`).\n\n"
        ),
        None => repos,
    };
    // New schedule's chat: its agent sets the schedule up with the user.
    let repos = match spec.opts.contains_key("scheduling") {
        true => format!(
            "{repos}This chat sets up a scheduled task from the user's first message. Ask only for what it leaves out (when and how often it runs, anything unclear), with your question tool or in plain words. Then do the task once now, so the user sees a real result. Then put up its card, every detail filled in, as `brigadier schedule --help` shows: `brigadier offer schedule --why \"<one line>\" --fields '<json>'`. The user's Schedule on it saves it, and each run sends this chat's first message, in its place, model and effort. Never save it any other way, write a script or file for it, or ask for their yes in words (escape an apostrophe in single-quoted JSON as `\\u0027`).\n\n"
        ),
        false => repos,
    };
    let own = extensions::render(if spec.naked { WORKER } else { LEAD }, &spec.told.on);
    let mut own = own.trim_end().splitn(3, "\n\n");
    let mut part = || own.next().unwrap_or("");
    let (who, steps, how) = (part(), part(), part());
    let how = styled(how);
    let own_rules = own_rules().map_or(String::new(), |r| {
        format!("\n\nThe user's rules for every agent; follow them as if written here:\n\n{r}")
    });
    let list = (help(&spec.told, spec.naked).lines())
        .filter(|l| !spec.opts.contains_key("schedule") || !l.starts_with("  brigadier suggest "))
        .filter_map(|l| Some(format!("  {}\n", l.strip_prefix("  brigadier ")?)))
        .collect::<String>();
    // Startable routing jobs so leads discover custom and default jobs without running `models`.
    let jobs = if !spec.naked && !spec.told.jobs.is_empty() {
        let lines: Vec<String> = (spec.told.jobs.iter())
            .map(|j| {
                let what = extensions::shipped(&j.what, &spec.told.on);
                format!("  {}", Job { what, ..j.clone() }.line())
            })
            .collect();
        let picked = match spec.told.jobs.iter().any(|j| j.picked.is_some()) {
            true => format!(" {PICKED}"),
            false => String::new(),
        };
        format!(
            "\n\nJobs (`brigadier start --job \"<name>\" [--effort low|medium|high|max]`, effort by task difficulty; one the user pinned wins).{picked} A job that names no model is your own work, or a worker's for a part that runs beside yours:\n{}",
            lines.join("\n")
        )
    } else {
        String::new()
    };
    // The user's rules, the models and efforts among them also held by every launch's check.
    let ruled = if !spec.naked && !spec.told.rule_lines.is_empty() {
        format!(
            "\n\nThe user's rules from Settings › Routing. Follow each one:\n  {}",
            spec.told.rule_lines.join("\n  ")
        )
    } else {
        String::new()
    };
    let job_notes = match (&spec.told.job, spec.naked) {
        (Some((name, text)), true) if !text.trim().is_empty() => {
            let text = extensions::shipped(text.trim(), &spec.told.on);
            format!("\n\nJob instructions ({name}):\n{text}")
        }
        _ => String::new(),
    };
    format!(
        "{who}\n\n{head}\n\n{repos}Use `brigadier <command>` in your shell for every step one of these covers. Run `brigadier help <command>` before you first use one:\n{list}\n{steps}{own_rules}{rules}{jobs}{ruled}{job_notes}\n\n{how}"
    )
}

/// `text` without its line on how to write to the user while Settings › Behavior's reply style is
/// off: each agent then writes its own way.
pub fn styled(text: &str) -> String {
    let on = crate::writer::switch("reply_style");
    let lines = text.lines().filter(|l| on || !l.starts_with("- Style: "));
    lines.collect::<Vec<_>>().join("\n")
}

/// The rules the user wrote for every agent in Settings › Behavior, while "Your rules" is on.
pub fn own_rules() -> Option<String> {
    let text = crate::writer::git_setting("rules_text").filter(|t| !t.trim().is_empty())?;
    crate::writer::switch("global_rules").then(|| text.trim().into())
}

/// `brigadier help` for a lead or a worker, with only what the user's settings have on.
pub fn help(told: &Told, worker: bool) -> String {
    let text = extensions::render(if worker { WORKER_HELP } else { HELP }, &told.on);
    let browser = (!told.browser).then_some(BROWSER_OFF);
    let off: Vec<&str> = (browser.into_iter())
        .chain(extensions::off_words(&told.on, worker))
        .collect();
    let off = off.join(", ");
    (text.lines())
        .filter(|l| !worker || !lead_only(l))
        .filter(|l| told.drawings || !crate::answer::command(l))
        .filter(|l| told.browser || !l.starts_with("  brigadier browser "))
        .map(|l| match l.starts_with("  brigadier skill ") && told.skill_run {
            true => l.split("; skill run").next().unwrap_or(l),
            false => l,
        })
        .map(|l| match l.starts_with("  brigadier offer ") && !off.is_empty() {
            true => format!("{l}\n  brigadier offer <one of these> --why \"<why>\"  off now, so offer it, once, when the task needs it: {off}\n"),
            false => format!("{l}\n"),
        })
        .collect()
}

/// An extension's command only a lead may use: a worker's list leaves it out.
pub fn lead_only(line: &str) -> bool {
    line.starts_with("  brigadier mockup ")
}

/// The style an agent starts with: `writer::style`'s while "Commit and pull request rules" is on;
/// off, only the no-attribution sentence while co-author lines are left out [D26].
fn agent_style() -> String {
    use crate::writer::{NO_ATTRIBUTION, omit_coauthors, style, switch};
    match switch("commit_rules") {
        true => style(COMMITS),
        false => (if omit_coauthors() {
            NO_ATTRIBUTION.trim()
        } else {
            ""
        })
        .into(),
    }
}
