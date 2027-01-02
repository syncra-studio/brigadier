//! An agent CLI's own reach to the connectors its account holds by itself, which `brigadier mcp`
//! asks of each in turn [D37, D60]: their names, and a call, direct or as a cheap helper's turn.

use crate::Run;
use serde_json::Value;
use std::time::Instant;

/// The connectors an account of a CLI holds by itself.
#[derive(Clone, Default)]
pub struct Connectors {
    pub names: Vec<String>,
    /// Why some may be missing and what to do, one line for the agent that asked.
    pub note: Option<String>,
    /// Not read yet, or its last read failed: `names` may be old or empty.
    pub unread: bool,
}

pub trait Reach: Sync {
    /// The cheap model a helper turn runs on for a call; None: its calls are direct.
    fn helper(&self) -> Option<&'static str> {
        None
    }
    /// A direct call, no model turn, by `until`: `tool` None lists its tools as lines; a tool with
    /// `args` None gives what it takes, without running it.
    fn call(
        &self,
        _spec: &Run,
        _name: &str,
        _tool: Option<&str>,
        _args: Option<&Value>,
        _until: Instant,
    ) -> Result<String, String> {
        Err("It has no direct call.".into())
    }
    /// The account's connectors its CLI holds by itself, by name [D60].
    fn connectors(&self, _spec: Option<&Run>) -> Connectors {
        Connectors::default()
    }
}
