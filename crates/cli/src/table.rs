//! Every app command once: its name, which of its words are session ids, whether the app may run it,
//! the threads it runs on, what it stirs in the daemon, and its function. A rule on a second word
//! stays as code where it's read.

use App::*;
use Ids::*;
use Lane::*;
use serde_json::Value;
use std::io;
use std::path::Path;

use crate::{
    accounts, arg, attach, attach_file, browser, chips, command, commands, computer, control,
    draft, draw, feedback, fork, git, has, host, index, labels, mark, mcp, message, models, mods,
    offer, out, overnight, owner_of, panel, peers, pins, plugins, queued, quit, recover, relay,
    rename, rewind, routing, schedules, seen, sessions, settings, setup, side, sim, spaces, star,
    start, start_chat, status, stop, storage, tabs, transcript, unknown, up, usage, voice, workers,
};

/// Which words of a command are session ids, checked before any path is built from one [D706].
#[derive(Clone, Copy, PartialEq)]
pub enum Ids {
    Zero,
    First,
    Second,
    All,
    /// Its first, or Home's `@home`.
    Home,
    /// Its first, or Home's `@home`, or `@home:<id>`.
    Homes,
}

/// Whether the app may run it, through the daemon.
#[derive(Clone, Copy, PartialEq)]
pub enum App {
    /// It prints to stdout or never returns, or only the CLI asks for it.
    Never,
    Yes,
    /// The CLI asks the daemon too: what it works on lives in that process.
    Daemon,
}

/// The daemon's threads it runs on.
#[derive(Clone, Copy, PartialEq)]
pub enum Lane {
    Other,
    /// What the user waits on in a chat: never behind a search, a git read or a delete.
    /// `workers`: a worker's Stop, Pause, Land or Retry, which the user waits on as a session's own.
    Urgent,
    /// What reaches or starts an agent, which can take seconds: never ahead of a Stop or an answer.
    Agent,
}

pub type Run = fn(&Path, &[String]) -> io::Result<Value>;

pub struct Row {
    pub name: &'static str,
    pub ids: Ids,
    pub app: App,
    pub lane: Lane,
    /// Its rows settle at once after it, without waiting for the index's own look.
    pub wakes: bool,
    /// The lists of projects, spaces and folders go out before its reply.
    pub publishes: bool,
    pub run: Run,
}

/// `cmd`'s row, or None: no such command.
pub fn row(cmd: &str) -> Option<&'static Row> {
    TABLE.iter().find(|r| r.name == cmd)
}

#[rustfmt::skip]
const fn new(name: &'static str, ids: Ids, app: App, lane: Lane, wakes: bool, publishes: bool, run: Run) -> Row {
    Row { name, ids, app, lane, wakes, publishes, run }
}

#[rustfmt::skip]
static TABLE: &[Row] = &[
    //  name          ids     app     lane    wakes  publishes  run
    new("start",      First,  Yes,    Agent,  true,  false,     start_chat),
    new("warm",       First,  Yes,    Other,  false, false,     start::warm),
    new("send",       First,  Yes,    Agent,  true,  false,     message),
    new("seen",       First,  Yes,    Urgent, true,  false,     seen),
    new("rename",     First,  Yes,    Urgent, true,  false,     mark),
    new("pin",        First,  Yes,    Urgent, true,  false,     mark),
    new("place",      First,  Yes,    Urgent, true,  false,     mark),
    new("join",       First,  Yes,    Urgent, true,  false,     mark),
    new("snooze",     First,  Yes,    Urgent, true,  false,     mark),
    new("label",      First,  Yes,    Urgent, true,  false,     labels::run),
    new("draft",      Homes,  Yes,    Urgent, false, false,     draft),
    new("attach",     Home,   Yes,    Other,  false, false,     attach_file),
    new("note",       Home,   Yes,    Urgent, false, false,     |d, a| attach::run(d, a, None)),
    new("command",    First,  Yes,    Urgent, false, false,     command::run),
    new("commands",   Home,   Yes,    Other,  false, false,     commands::run),
    new("status",     All,    Never,  Other,  false, false,     status),
    new("quit",       Zero,   Never,  Other,  false, false,     quit),
    new("stop",       First,  Yes,    Urgent, true,  false,     stop),
    new("workers",    First,  Yes,    Urgent, true,  false,     workers::run),
    new("peers",      First,  Yes,    Other,  false, false,     peers::run),
    new("rewind",     First,  Yes,    Other,  true,  false,     rewind::run),
    new("fork",       First,  Yes,    Other,  true,  false,     fork::run),
    new("side",       First,  Yes,    Urgent, false, false,     side::run),
    new("tabs",       Homes,  Yes,    Urgent, false, false,     tabs::run),
    new("terminal",   Zero,   Yes,    Other,  false, false,     tabs::run),
    new("shell",      First,  Yes,    Other,  true,  false,     tabs::run),
    new("browser",    Zero,   Yes,    Other,  false, false,     browser::run),
    new("computer",   Zero,   Daemon, Other,  false, false,     computer::run),
    new("sim",        Zero,   Yes,    Other,  false, false,     sim::run),
    new("voice",      Zero,   Daemon, Other,  false, false,     voice::run),
    new("mods",       Zero,   Daemon, Other,  false, false,     mods::run),
    new("offer",      First,  Daemon, Urgent, true,  false,     offer::app),
    new("chips",      First,  Yes,    Urgent, false, false,     chips::run),
    new("queue",      First,  Yes,    Urgent, true,  false,     queued),
    new("recover",    First,  Yes,    Agent,  true,  false,     recover),
    new("archive",    All,    Yes,    Other,  true,  false,     sessions::run),
    new("restore",    First,  Yes,    Other,  true,  false,     sessions::run),
    new("delete",     First,  Yes,    Other,  true,  false,     sessions::run),
    new("jobs",       First,  Yes,    Other,  true,  false,     sessions::run),
    new("audit",      First,  Never,  Other,  false, false,     sessions::run),
    new("feedback",   Zero,   Yes,    Other,  false, false,     feedback::run),
    new("star",       First,  Yes,    Other,  false, false,     star::run),
    new("title",      Zero,   Yes,    Other,  false, false,     rename::title),
    new("level",      First,  Yes,    Urgent, true,  false,     control::level),
    new("overnight",  First,  Yes,    Other,  true,  false,     overnight::run),
    new("answer",     First,  Yes,    Urgent, true,  false,     control::answer),
    new("app",        Second, Yes,    Other,  false, false,     mcp::app::run),
    new("draw",       Second, Yes,    Urgent, false, false,     draw::app),
    new("up",         All,    Never,  Other,  false, false,     up),
    new("mockup",     First,  Yes,    Other,  true,  false,     relay::mockup::app),
    new("owner",      First,  Never,  Other,  false, false,     owner_of),
    new("read",       First,  Never,  Other,  false, false,     |d, a| out::read(d, arg(a, 1)?, a)),
    new("thread",     First,  Never,  Other,  false, false,     |d, a| out::thread(d, arg(a, 1)?)), // (proposed) A diagnostic: the thread the app draws, from the same fold [D64, D65].
    new("index",      Zero,   Never,  Other,  false, false,     |d, a| index::rebuild(d, has(a, "--cold"))),
    new("git",        Zero,   Never,  Other,  false, false,     git::run),
    new("source",     Zero,   Yes,    Other,  false, false,     git::source),
    new("panel",      Zero,   Yes,    Urgent, false, false,     panel::run),
    new("host",       First,  Yes,    Other,  false, false,     host::run),
    new("agents",     Zero,   Yes,    Other,  false, false,     setup::run),
    new("setup",      Zero,   Yes,    Other,  false, false,     setup::run),
    new("profile",    Zero,   Yes,    Other,  false, false,     setup::run),
    new("projects",   Zero,   Yes,    Other,  false, true,      setup::run),
    new("forges",     Zero,   Yes,    Other,  false, false,     setup::run),
    new("settings",   Zero,   Yes,    Other,  false, false,     settings::run),
    new("routing",    Zero,   Yes,    Other,  false, false,     routing::run),
    new("plugins",    Zero,   Yes,    Other,  false, false,     plugins::run),
    new("pins",       Zero,   Yes,    Other,  false, false,     pins::run),
    new("space",      Zero,   Yes,    Other,  false, true,      spaces::run),
    new("folder",     Zero,   Yes,    Other,  false, true,      spaces::run),
    new("split",      Zero,   Yes,    Other,  false, true,      spaces::splits::run),
    new("schedule",   Zero,   Yes,    Other,  false, false,     schedules::run),
    new("models",     Zero,   Yes,    Other,  false, false,     models::run),
    new("set",        First,  Yes,    Other,  true,  false,     models::run),
    new("pick",       Zero,   Yes,    Urgent, false, true,      models::pick),
    new("accounts",   Zero,   Yes,    Other,  false, false,     accounts::run),
    new("switching",  Zero,   Yes,    Other,  false, false,     accounts::run),
    new("switch",     First,  Yes,    Other,  false, false,     accounts::run),
    new("rebirth",    First,  Yes,    Other,  false, false,     accounts::run),
    new("reconnect",  First,  Yes,    Other,  false, false,     accounts::run),
    new("reset",      First,  Never,  Other,  false, false,     accounts::run),
    new("awake",      Zero,   Yes,    Other,  false, false,     settings::awake),
    new("storage",    Zero,   Yes,    Other,  false, false,     storage::run),
    new("transcript", First,  Never,  Other,  false, false,     transcript),
    new("remote",     First,  Daemon, Urgent, false, false,     unknown),
    new("help",       First,  Never,  Other,  false, false,     usage),
    new("--help",     First,  Never,  Other,  false, false,     usage),
    new("-h",         First,  Never,  Other,  false, false,     usage),
];
