//! One small adapter per backend. Nothing outside this folder names a provider.

mod antigravity;
mod classify;
pub mod claude;
mod codex;
mod event;
mod fake;
mod files;
pub mod guard;
pub mod links;
mod model;
mod opencode;
pub mod overhead;
pub mod reach;
mod rewind;
pub mod setup;
mod shell;

pub use antigravity::hooks as agy;
pub use classify::{classify, temporary};
pub use event::{Done, Event, Tool};
pub use files::{
    SKIPPED, account_connectors, change, counts, denied, drop_lines, own_file, own_home, pages,
    question, repeat, share, stopped, under, up_to_repo, user_hooks, who,
};
pub use model::{
    Access, Check, Limit, ModelInfo, Rule, Say, Who, canonical_effort_rank, family, is_free_plan,
    map_effort, mark_superseded, sort_efforts,
};
pub use rewind::{Cut, Failed, Landing, Rewound};
pub use setup::{Can, Launch, Timing, base_env, cli_home, memory, probe, probe_as, setup, version};
pub use shell::{SHELL_TOOLS, shell_step};

use crate::Run;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

/// How a CLI keeps more than one account apart [D51]: one home folder per extra account, named by
/// its own variable, so each login stays in its own home and nothing is copied or shared.
pub struct Accounts {
    /// The variable that points the CLI at a home folder.
    pub var: &'static str,
    /// Its default home under HOME, the computer's own login.
    pub home: &'static str,
    /// Folders of the main setup linked into the home of each account added in Brigadier, its
    /// history first, so a conversation resumes on any account; made there when missing.
    pub links: &'static [&'static str],
    /// The user's instructions, settings, hooks and plugins there, linked where they have them;
    /// never a credential.
    pub shared: &'static [&'static str],
    /// The company whose terms the warning names.
    pub vendor: &'static str,
    /// The word its models' names start with, which alone names none of them.
    pub family: &'static str,
    /// Its own sign-in and sign-out, as arguments to its binary, run with `var` set.
    pub sign_in: &'static [&'static str],
    pub sign_out: &'static [&'static str],
    /// Sign-in kinds (`Check::how`) the home keeps apart; any other is refused [D51].
    pub kinds: &'static [&'static str],
    pub trust: Option<crate::trust::Trust>,
}

/// How a control message reaches the agent: the adapter owns the channel; the host owns the
/// delivery and its record. A server's HTTP channel is its adapter's helper, which reads these.
pub enum Delivery {
    Stdin(String),
}

/// A reply's error that is no failure: the agent takes the change with its next message only.
pub const LATER: &str = "later";

/// How a running child takes a new model, effort or level before a turn's message.
pub enum Retune {
    /// The message itself carries it.
    InMessage,
    /// Delivered to the child just before the message, in the same input.
    Send(Delivery),
    /// Delivered first on its own; the message follows only once the child replied to each of
    /// these request ids without an error, else the turn is refused [D222].
    Confirm(Delivery, Vec<String>),
    /// The child is started again on the same conversation.
    Restart,
}

/// An inbox agent's answer to a change of a row it took in first: that row is sent [D65 Q19].
pub const ALREADY_SENT: &str = "Already sent.";

pub trait Adapter: Sync {
    fn name(&self) -> &'static str;
    /// The name people know it by.
    fn label(&self) -> &'static str {
        self.name()
    }
    /// The short name a list of agents shows it by, as the old app's model picker did.
    fn short_label(&self) -> &'static str {
        self.label()
    }
    /// Safe byte ceiling for a single shell command's output (e.g. `brigadier now` page size).
    fn shell_output_bytes(&self) -> usize {
        24_000
    }
    /// Safe byte ceiling for one incoming prompt message (`None` = no CLI cap below window).
    fn prompt_bytes(&self) -> Option<usize> {
        None
    }
    /// How the user's sign-in pays for running `model`, from this adapter's check. Stated by each,
    /// `Access::of` where it fits: a wrong guess spends the user's money.
    fn access(&self, check: &Value, model: &Value) -> Access;
    /// Its binary, and the folders under HOME its own installer puts it in.
    fn bin(&self) -> (&'static str, &'static [&'static str]) {
        ("", &[])
    }
    /// The CLI the user chose in Settings › Providers first, else the one found [D2082].
    fn exe(&self) -> Option<PathBuf> {
        let (bin, folders) = self.bin();
        setup::chosen(self.name()).or_else(|| setup::find(bin, folders))
    }
    /// The vendor's own install command, a shell line run in a terminal [D45].
    fn install(&self) -> Option<&'static str> {
        None
    }
    /// Its own updater, as arguments to its binary; None: `install` runs again [D2082]. `exe`: the CLI
    /// it will run, which it may ask its version; None: the words shown, never probed [D272].
    fn update(&self, _exe: Option<&Path>) -> Option<&'static [&'static str]> {
        None
    }
    /// The newest version its own updater would install, looked up now; None where that can't be
    /// known (offline, its updates turned off), so no update is offered.
    fn latest(&self) -> Option<String> {
        None
    }
    /// Its own sign-in, as arguments to its binary run in a terminal, and the button's words.
    fn sign_in(&self) -> Option<(&'static str, &'static [&'static str])> {
        None
    }
    /// Whether the helper prints the browser sign-in page for Brigadier to open itself.
    fn browser_helper(&self) -> bool {
        false
    }
    /// Its mark, one SVG drawn on its card only to name it, as the old app had it [D118, D123]. None: a generic terminal is drawn.
    fn mark(&self) -> Option<&'static str> {
        None
    }
    /// First-run card copy: plain name for newcomers, requirement line, connected note; its pages.
    fn onboarding(&self) -> links::Onboarding {
        links::Onboarding::default()
    }
    /// Whether its sign-in prints a page that shows a code to paste back, for when the browser
    /// can't hand the sign-in back: the first `https` link it prints.
    fn code_page(&self) -> bool {
        false
    }
    /// Whether its sign-in asks in its own prompt (a picker, a key), so its output is shown open.
    fn sign_in_prompts(&self) -> bool {
        false
    }
    /// The one-time code its sign-in printed for the user to enter on its page, the first `https`
    /// link it prints (a device code: nothing is pasted back), found in what it printed so far.
    fn device_code(&self, _out: &str) -> Option<String> {
        None
    }
    /// Why its sign-in failed, in its own words, found in what it printed.
    fn sign_in_error(&self, _out: &str) -> Option<String> {
        None
    }
    /// A code pasted from that page, as its sign-in takes it, or why it isn't one.
    fn sign_in_code(&self, code: &str) -> Result<String, String> {
        Ok(code.trim().into())
    }
    /// Extra CLI arguments appended to `sign_in` for an account's `spec`.
    fn sign_in_args(&self, _spec: &Run) -> Vec<String> {
        vec![]
    }
    /// Environment for `sign_in` on `spec`; defaults to `base_env`.
    fn sign_in_env(&self, spec: &Run, exe: &Path) -> Vec<(String, String)> {
        base_env(spec, exe, &self.login_keys(spec))
    }
    /// The terminal's variables its CLI would sign in with in place of the account `spec` runs on:
    /// the only ones it never gets.
    fn login_keys(&self, _spec: &Run) -> Vec<&'static str> {
        vec![]
    }
    /// Why a worker on it runs without the guard that keeps it in its own worktree, for its start
    /// to say; None when it has the guard.
    fn unguarded(&self, _data: &Path) -> Option<String> {
        None
    }
    /// Its own status commands, run in `cwd` in the environment its sessions get; every probe
    /// is bounded, on the account `spec` names. Never reads a credential.
    fn check(&self, _spec: &Run, _exe: &Path, _cwd: &Path) -> Result<Check, String> {
        Err("This CLI has no status check.".into())
    }
    /// How it keeps accounts apart; None: one login only (proposed for OpenCode, D90).
    fn accounts(&self) -> Option<Accounts> {
        None
    }
    /// The company that made `model` as it runs here, so a review goes to another one; None where
    /// it can't be told [bugfix-1112 D399]. Its accounts' vendor where it has them.
    fn maker(&self, _model: &str) -> Option<&'static str> {
        self.accounts().map(|a| a.vendor)
    }
    /// Folders it worked in, from its own history, newest first.
    fn projects(&self) -> Vec<PathBuf> {
        vec![]
    }
    /// True when each turn is its own process; false when one child reads every message.
    fn per_turn(&self) -> bool {
        false
    }
    /// True when a turn can name its working folder: its agent opens before a new chat's worktree is
    /// made, and the first turn moves it there [D202].
    fn warms(&self) -> bool {
        false
    }
    /// True when its CLI keeps the strip's waiting messages in an inbox of its own, durable and
    /// cancellable: Enter hands each over at once, with `priority: "queue"`, and Edit, Delete and
    /// Send now go through that inbox until the CLI takes it in [D65 Q19].
    fn inbox(&self) -> bool {
        false
    }
    /// Its CLI's own key that queues a message while a turn runs, as an accelerator, two presses as
    /// "Ctrl+X Enter": there, Enter sends into the running work. None where its Enter waits.
    fn queue_key(&self, _spec: &Run) -> Option<&'static str> {
        None
    }
    /// Its CLI's own helper processes, by name: never work the agent left running [D105].
    fn helpers(&self) -> &[&str] {
        &[]
    }
    /// Those of `helpers` that hold nothing between turns, so a quiet agent may close with them up;
    /// what runs under one still counts.
    fn spare_helpers(&self) -> &[&str] {
        &[]
    }
    /// True when this command line is one of its CLI's own helpers that a name alone can't tell apart.
    fn owns(&self, _argv: &[String]) -> bool {
        false
    }
    /// True when a written input isn't applied until the agent's own reply names its command id
    /// (`Event::Reply`, from `spec.cid`); false when writing it is delivery [D222].
    fn acks(&self) -> bool {
        true
    }
    /// The same for a control message (a steer, an answer, a stop): some agents reply to only some.
    fn acks_control(&self, _msg: &Value) -> bool {
        self.acks()
    }
    /// True when its reply to a steer says the agent read it: till then the steer waits, unjoined.
    fn steer_waits_for_ack(&self) -> bool {
        false
    }
    /// Whether a line it wrote says it holds the message handed to it as `uuid` (`hook step`).
    fn holds(&self, _line: &str, _uuid: &str) -> bool {
        false
    }
    /// How long its reply to an input may take (proposed).
    fn confirm_ms(&self) -> u64 {
        10_000
    }
    /// A process the agent's launch runs through Brigadier's own binary (`brigadier helper <name>
    /// …`): for a CLI reached over a server, it holds the server and speaks lines on stdin/stdout.
    fn helper(&self, _args: &[String]) -> Result<(), String> {
        Err("This agent has no helper.".into())
    }
    /// Removes only Brigadier's own provider files when the app is uninstalled.
    fn uninstall(&self, _data: &Path) -> std::io::Result<()> {
        Ok(())
    }
    fn launch(&self, spec: &Run, resume: Option<&str>, text: Option<&str>) -> Launch;
    /// Bytes for a message to a child that is already running.
    fn encode(&self, spec: &Run, text: &str) -> String;
    /// The most an image may be for this agent, beyond the app's ceiling: its bytes and its pixels a side; None where nothing is known [D487, D492].
    fn image_limits(&self) -> (Option<u64>, Option<u32>) {
        (None, None)
    }
    fn parse(&self, line: &str) -> Vec<Event>;
    /// Parses one line with per-log stream state owned by `Norm`, so cloned or restored folds agree.
    fn parse_with(&self, line: &str, _state: &mut Value) -> Vec<Event> {
        self.parse(line)
    }
    /// Stated by each: a level its CLI doesn't keep to would run past the user's approvals.
    fn can(&self) -> Can;
    /// How an idle child running at `last` takes `next` before the next message.
    fn retune(&self, _last: &Run, _next: &Run) -> Retune {
        Retune::Restart
    }
    /// The same while its turn runs; one only a turn's start takes (`InMessage`) waits for it.
    fn retune_live(&self, last: &Run, next: &Run) -> Retune {
        self.retune(last, next)
    }
    /// A control message for the running agent [D159]: `{kind: "answer", request, decision,
    /// reason, answers, reply}` (the request as pending; `reply` is a plain message that answers a
    /// question), `{kind: "steer", text}` or `{kind: "interrupt"}`.
    fn control(&self, _spec: &Run, _msg: &Value) -> Result<Delivery, String> {
        Err("This agent takes no control messages yet.".into())
    }
    /// The `/` menu before it has listed its own: the old app's builtin commands, and for an agent
    /// whose list names no files, what its folders hold [D2098]. `run`: a session's spec as it runs
    /// now; None on Home's draft, whose trusted project is at `cwd`.
    fn fixed_commands(&self, _cwd: Option<&Path>, _run: Option<&Run>) -> Vec<Value> {
        vec![]
    }
    /// Its report-style commands another agent's chat offers, run here by `brigadier skill run`
    /// ("From <agent> · runs there"), each shown only where its list has it [D54, D60].
    fn relayed(&self) -> &'static [&'static str] {
        &[]
    }
    /// What of its list another agent's chat may show or run: its skills, plugins and the user's
    /// commands, never its own built-in commands, which stay in its own chats [D160]. A command
    /// with no file of the user's is its own.
    fn lent(&self, mut list: Vec<Value>) -> Vec<Value> {
        list.retain(|row| row["kind"] != "command" || row["path"].is_string());
        list
    }
    /// The user's own MCP servers its config holds for `folder`, read only, for the relay: each
    /// `{name, command, args, env, cwd}` or `{name, url, headers}` [D100].
    fn mcp_servers(&self, _spec: &Run, _folder: &Path) -> Vec<Value> {
        vec![]
    }
    /// The user's own rule in its settings for `tool` of the server `servers` are its entries for (a
    /// name alone where it has none), called with `args`: one that asks only where it would ask at
    /// the run's level.
    fn tool_rule(&self, _: &Run, _servers: &[Value], _tool: &str, _args: &Value) -> Option<Rule> {
        None
    }
    /// Every server of its own config its launch of `spec` may start, those only its CLI runs too:
    /// none of them is work left running [D105, D114].
    fn launched_servers(&self, spec: &Run) -> Vec<Value> {
        self.mcp_servers(spec, Path::new(&spec.cwd))
    }
    /// The library name of the server a prompt it lists as `name` comes from; None: not its way of naming one.
    fn prompt_server<'a>(&self, _name: &'a str) -> Option<&'a str> {
        None
    }
    /// Fills in the file of each listed skill or command its list didn't name [D146, D2098].
    fn locate(&self, _run: &Run, _list: &mut [Value]) {}
    /// What `${name}` stands for in the text of the skill at `skill`, where the word is this agent's
    /// own; `run`: the session it's read in.
    fn skill_word(&self, _run: &Run, _skill: &Path, _name: &str) -> Option<String> {
        None
    }
    fn timing(&self) -> Timing {
        Timing {
            silent_ms: 20_000,
            stall_ms: 120_000,
            no_start_ms: 30_000,
        }
    }
    /// Files and folders this backend wrote outside the session folder for this session only, by
    /// exact path. Delete removes them entirely.
    fn external(&self, _spec: &Run, _resume: &str) -> Vec<PathBuf> {
        vec![]
    }
    /// Those of them that are throwaway: an archive takes these too.
    fn scratch(&self, _spec: &Run, _resume: &str) -> Vec<PathBuf> {
        vec![]
    }
    /// Folders the backend shares with other sessions. Delete removes them only once empty.
    fn shared(&self, _spec: &Run) -> Vec<PathBuf> {
        vec![]
    }
    /// Removes what `external` can't name, through the backend's own tool. An error keeps the
    /// session folder, and with it the ids a later delete needs to try again [D35].
    fn forget(&self, _spec: &Run, _resume: &str) -> Result<(), String> {
        Ok(())
    }
    /// Whether the backend's own record names input `cid`, by id: proof it took it. False proves nothing: it may not have written it down yet.
    fn accepted(&self, _spec: &Run, _resume: &str, _cid: &str) -> bool {
        false
    }
    /// Whether its own record of conversation `resume` is gone, so resuming would go on empty.
    fn lost(&self, _spec: &Run, _resume: &str) -> bool {
        false
    }
    /// Assistant texts and tool calls counted from the backend's own transcript.
    fn transcript(&self, _spec: &Run, _resume: &str) -> Option<(u64, u64)> {
        None
    }
    /// Thread `resume`'s turn `turn` (from 0) from the backend's own record: each file edit in order, as (path, unified diff) per file. None when there's no such record or turn.
    fn diffs(&self, _resume: &str, _turn: u64) -> Option<Vec<Vec<(String, String)>>> {
        None
    }
    /// Whether this cut names a place in its record exactly; only those are offered [D384].
    fn can_cut(&self, _cut: &Cut) -> bool {
        false
    }
    /// Cuts the conversation `resume` at `cut`.
    fn rewind(&self, _spec: &Run, _resume: &str, _cut: &Cut) -> Result<Rewound, Failed> {
        Err(Failed::Refused("This agent can't rewind.".into()))
    }
    /// What the CLI's own record shows of a cut begun at `at` (ms) whose outcome wasn't heard.
    fn landed(&self, _spec: &Run, _resume: &str, _cut: &Cut, _at: u64) -> Landing {
        Landing::NotApplied
    }
    /// Its CLI's reach to MCP servers it holds a sign-in for [D27]; None: none.
    fn reach(&self) -> Option<&'static dyn reach::Reach> {
        None
    }
    /// The cheapest of `models`, its last check's list, for the message writer, by its own reading of them; `current` is
    /// the session's model. None: it can't tell, so the writer uses the session's model at its lowest effort (proposed, D1163) [D1029].
    fn cheap(&self, _current: Option<&str>, _models: &[ModelInfo]) -> Option<String> {
        None
    }
    /// The cheapest of `models` for a review's quick look, a one-shot whose launch with the
    /// `sealed` opt blocks every tool, its CLI's own too. None: it can't, so there is no quick
    /// look and the change gets a full review [beat-competitors D56]. `current` as for `cheap`.
    fn glance(&self, _current: Option<&str>, _models: &[ModelInfo]) -> Option<String> {
        None
    }
    /// Its entries in the default jobs, as (job id, model id or versionless family, effort, rank);
    /// routing keeps the ones its list names, ordered by rank [D392 P1].
    fn seeds(&self) -> &'static [Seed] {
        &[]
    }
    /// Whether it hands Brigadier a plan to approve, so the Adversarial review reviews its plans.
    fn plans(&self) -> bool {
        false
    }
    /// Whether image work goes to its models first [D337].
    fn draws_first(&self) -> bool {
        false
    }
    /// What its CLI adds to a fresh conversation by itself, at its least, in tokens: its own system
    /// prompt and tools, the first reading of a one-word input in a folder with no instruction
    /// files, as a live run read it [repo-merge D94; design rev 3 §2.6].
    fn overhead(&self) -> u64;
    /// The name of its CLI's own code review command, the user's `/review` [D47]; None: it has none.
    fn review(&self) -> Option<&'static str> {
        None
    }
    /// The shell guard's part for it, its `brigadier hook drive <agent>`: what its CLI needs to run
    /// a line of `brigadier` commands as one alone (archived-bench D68).
    fn drive(&self, _input: &Value) -> Option<Value> {
        None
    }
    /// Its CLI's commands that only print, so an agent may run them in its shell: each its words, what
    /// follows them passing too (`mcp get <name>`).
    fn looks(&self) -> &'static [&'static str] {
        &[]
    }
    /// How long workers' results that land together wait for each other before they go into its
    /// running turn (ms).
    fn gather_ms(&self) -> u64 {
        0
    }
    /// The user's global rule files its CLI reads, its account's home first, as this shell has it
    /// [D51, D58]. A project's go by the same names.
    fn user_rules(&self) -> Vec<PathBuf>;
    /// Its plugins on at `spec`'s home: id (`<plugin>@<marketplace>`), folder, manifest in it.
    fn plugins(&self, spec: &Run) -> Vec<(String, PathBuf, &'static str)>;
    /// The hook `begins` runs, by its name in a plugin.
    fn begins_on(&self) -> Option<&'static str> {
        None
    }
    /// Whether a plugin's copy has commands `begins` runs.
    fn has_begins(&self, _root: &Path) -> bool {
        false
    }
    /// Whether its CLI may hold back a plugin's start commands unsaid, so another agent's copy of
    /// them speaks here in their place.
    fn yields_begins(&self) -> bool {
        false
    }
    /// What a plugin's own commands print as a conversation starts, for one on another agent; none
    /// where its CLI's format has no such command.
    fn begins(&self, _spec: &Run, _id: &str, _root: &Path) -> Vec<String> {
        vec![]
    }
    /// Whether its CLI keeps notes of its own between chats that the `memory` setting turns on and off.
    fn keeps_memory(&self) -> bool {
        true
    }
    /// Where a setting for every agent does less here: (setting, the words Settings adds to its line).
    fn setting_notes(&self) -> &'static [(&'static str, &'static str)] {
        &[]
    }
    /// Whether its CLI's words for a `limit` say its server is busy, not that the account ran out.
    fn throttled(&self, _limit: &str) -> bool {
        false
    }
    /// Starts removing, in the background and until `stop`, what older builds left in its CLI's own folders.
    fn tidy(&self, _data: &Path, _stop: &'static AtomicBool) {}
    /// `host:port` of its API, whose reaching it again ends a wait to resume a turn the network cut [D339]; None: it waits its backoff alone.
    fn api_host(&self) -> Option<String> {
        None
    }
}

/// A default job's entry: (job id, model id or family, effort, rank where lower goes first).
pub type Seed = (&'static str, &'static str, Option<&'static str>, u8);
pub fn all() -> [&'static dyn Adapter; 5] {
    [
        &fake::Fake,
        &claude::Claude,
        &codex::Codex,
        &opencode::OpenCode,
        &antigravity::Antigravity,
    ]
}
pub fn get(name: &str) -> Option<&'static dyn Adapter> {
    all().into_iter().find(|a| a.name() == name)
}
