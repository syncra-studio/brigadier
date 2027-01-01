//! A chat's Simulators tab as its agents open and close it.

use super::{read::read, run};
use serde_json::Value;
use std::io;
use std::path::Path;

/// `chat`'s Simulators tab opens behind the one in front, the agent's unless it's open already.
pub(crate) fn open_agents(data: &Path, chat: &str) -> io::Result<Value> {
    let tab = format!("t-{}", crate::control::new_cid());
    let args = ["tabs", chat, "open", &tab, "device", "--behind", "--agent"];
    run(data, &args.map(String::from))
}

/// `chat`'s Simulators tab, if an agent opened it, closes. Whether it did.
pub(crate) fn close_agents(data: &Path, chat: &str) -> bool {
    let tabs = read(data, chat).tabs;
    (tabs.iter().find(|t| t.kind == "device" && t.agent))
        .is_some_and(|t| run(data, &["tabs", chat, "close", &t.id].map(String::from)).is_ok())
}
