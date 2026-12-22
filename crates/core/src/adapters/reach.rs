//! An agent CLI's own reach to MCP servers it holds a sign-in for, which `brigadier mcp` asks of
//! each in turn [D27, D37]: whether its CLI holds one for a library server on an account, its own
//! sign-in step, and its call, direct or as a cheap helper's turn. Read through the CLI's own
//! status commands, never its stored secrets.

use crate::Spec;
use serde_json::Value;
use std::time::Instant;

/// What one account of a CLI holds for a server.
pub enum Hold {
    /// Signed in, under this name in its CLI.
    Signed(String),
    /// Not signed in, or the CLI has no such server there.
    Not,
    /// Its check didn't answer by the deadline, or failed: why.
    Unknown(String),
}

/// The connectors an account of a CLI holds by itself.
#[derive(Clone, Default)]
pub struct Connectors {
    pub names: Vec<String>,
    /// Why some may be missing and what to do, one line for the agent that asked.
    pub note: Option<String>,
    /// Not read yet, or its last read failed: `names` may be old or empty.
    pub unread: bool,
}

/// How its CLI signs in to a server [D72].
pub enum SignIn {
    /// Its CLI with these arguments, run in a terminal: it opens the browser and waits there.
    Run(Vec<String>),
    /// This page, opened in the browser: the user approves there.
    Open(String),
}

/// The agents whose CLI can hold a server's sign-in for Brigadier, by name.
pub(super) fn of(agent: &str) -> Option<&'static dyn Reach> {
    match agent {
        "claude" => Some(&super::claude::Claude),
        "codex" => Some(&super::codex::Codex),
        _ => None,
    }
}

pub trait Reach: Sync {
    /// Whether `spec`'s account of its CLI (None: the computer's login) holds a sign-in for
    /// library `server`, checked by `until` [D25].
    fn holds(&self, spec: &Spec, server: &Value, until: Instant) -> Hold;
    /// Its CLI's own step to sign in to server `label`, in its words; None: its CLI can't [D38].
    fn step(&self, _label: &str) -> Option<String> {
        None
    }
    /// Its CLI's own sign-in to library `server` on `spec`'s account, after installing what it
    /// needs there first, by `until` [D72].
    fn sign_in(&self, _spec: &Spec, _server: &Value, _until: Instant) -> Result<SignIn, String> {
        Err("Its CLI can't sign in to it.".into())
    }
    /// The cheap model a helper turn runs on for a call; None: its calls are direct.
    fn helper(&self) -> Option<&'static str> {
        None
    }
    /// A direct call, no model turn, by `until`: `tool` None lists its tools as lines; a tool with
    /// `args` None gives what it takes, without running it.
    fn call(
        &self,
        _spec: &Spec,
        _name: &str,
        _tool: Option<&str>,
        _args: Option<&Value>,
        _until: Instant,
    ) -> Result<String, String> {
        Err("It has no direct call.".into())
    }
    /// The account's connectors its CLI holds by itself, by name [D60].
    fn connectors(&self, _spec: Option<&Spec>) -> Connectors {
        Connectors::default()
    }
}
