//! Which servers a chat reaches: the library's, its agents' own, and their accounts' connectors.

use super::{connectors, reach, str};
use brigadier_core::{self as core, adapters};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// The library's servers on for the caller's project, then those every agent's config holds for
/// its folder (else the caller's own), by name once, the first agent's; switched-off ones left
/// out, and an agent's own copy of a library one [D407]. Then the accounts' connectors, and what
/// `listed` says of them.
pub(super) fn servers(
    data: &Path,
    me: &str,
    on: connectors::On,
) -> (Vec<Value>, PathBuf, connectors::Listed) {
    let spec = core::load(data, me).ok();
    let agent = spec.as_ref().map(core::rebirth::agent);
    let id = spec
        .as_ref()
        .and_then(|s| core::library::scope(s).project.map(String::from));
    let at = core::library::Place {
        project: id.as_deref(),
        agent: agent.as_deref(),
    };
    let cwd = PathBuf::from(spec.as_ref().map(|s| s.cwd.clone()).unwrap_or_default());
    let folder = core::projects::config_folder(data, id.as_deref());
    let mut all: Vec<Value> = (core::library::on_for(data, at).into_iter())
        .filter(|i| i["kind"] == "server")
        .map(|mut i| {
            i["agent"] = "library".into();
            i
        })
        .collect();
    core::library::with_secrets(data, &mut all);
    let library = |x: &Value, s: &Value| x["key"].is_string() && core::library::same(s, x);
    let runs = connectors::runs(data, spec.as_ref(), on);
    for a in adapters::all() {
        let own = connectors::own(&runs, a, &folder);
        // One held off here stays out, as Add-ons says.
        let off = crate::plugins::off(data, at, a, &own);
        for mut s in own.into_iter().filter(|s| !off(s)) {
            s["agent"] = a.label().into();
            // One found on this machine runs as the agent has it, with its env [D721]; so does one
            // only each agent signs in to, added by hand too [wave4 D2045].
            let found =
                |x: &Value| (x["found"].is_array() || x["sign_in"] == "cli") && library(x, &s);
            if s["enabled"] != false
                && let Some(x) = all.iter_mut().find(|x| found(x))
            {
                // One that signs in keeps its library name and Brigadier's own sign-in [D27, D23],
                // unless the agent's entry brings its own key or token; one that isn't set doesn't
                // stand in for a sign-in that works.
                let works = || reach::filled(&s["headers"]).is_ok_and(|h| reach::has_key(&h));
                let signed = || crate::signin::signed_in(data, str(&x["key"]));
                if x["url"].is_string()
                    && !x["sign_in"].is_null()
                    && (!reach::has_key(&s["headers"]) || !works() && signed())
                {
                    x["type"] = s["type"].take();
                    continue;
                }
                *x = s;
                continue;
            }
            if s["enabled"] == false || all.iter().any(|x| x["name"] == s["name"] || library(x, &s))
            {
                continue;
            }
            all.push(s);
        }
    }
    let mut listed = connectors::listed(data, me, on);
    // A library one only an agent signs in to gives way to that account's own of its name.
    let ours = |s: &Value| s["agent"] == "library" && s["url"].is_string() && s["sign_in"] == "cli";
    all.retain(|s| !ours(s) || !listed.servers.iter().any(|c| c["name"] == s["name"]));
    (listed.servers).retain(|c| !all.iter().any(|s| s["name"] == c["name"]));
    all.append(&mut listed.servers);
    (all, cwd, listed)
}
