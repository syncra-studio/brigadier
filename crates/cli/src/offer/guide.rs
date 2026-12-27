//! The catalog in words, for an agent.

use super::go::Job;
use super::log::Card;
use super::{missing, off, setup, starts};
use brigadier_core::offer::{FEATURES, Feature};
use serde_json::json;
use std::path::Path;
use std::sync::OnceLock;

/// The catalog as `brigadier help features` lists it: what each is for, how to offer it, and
/// whether it's ready here.
pub(crate) fn features(data: &Path, me: &str) -> String {
    let one = |f: &'static Feature, target: &str| {
        let call = format!(
            "- {}: `{}`",
            f.when,
            format!("offer {} {target}", f.id).trim_end()
        );
        if let Some(why) = (f.cannot)(target) {
            return format!("{call} (can't run here: {why})");
        }
        if !f.setup || target.starts_with('<') {
            return call;
        }
        let card = Card::new(data, me, "");
        let job = Job::of(&card, f, &json!({"offer": {"target": target}}), starts(f));
        let is = if missing(&job).is_empty() {
            "ready"
        } else {
            "needs the user"
        };
        format!("{call} ({is})")
    };
    let rows: Vec<String> = std::thread::scope(|s| {
        let all: Vec<_> = (FEATURES.iter())
            .filter(|f| !off(data, f.id))
            .flat_map(|f| {
                let targets = if f.id == "sim" {
                    &["ios", "android"][..]
                } else {
                    std::slice::from_ref(&f.target)
                };
                targets.iter().map(move |t| (f, *t))
            })
            .map(|(f, t)| s.spawn(move || one(f, t)))
            .collect();
        all.into_iter().filter_map(|t| t.join().ok()).collect()
    });
    let (extensions, servers) = setup::named(data);
    format!(
        "What Brigadier can do for a real need, as `brigadier offer …`. One marked ready is used at once, with no card.\n{}\nExtensions to add: {}.\nServers that need a sign-in: {}.\n\n{}",
        rows.join("\n"),
        extensions.join(", "),
        if servers.is_empty() {
            "none".into()
        } else {
            servers.join(", ")
        },
        help()
    )
}

/// `brigadier offer --help`.
pub(crate) fn help() -> &'static str {
    static HELP: OnceLock<String> = OnceLock::new();
    HELP.get_or_init(|| {
        let fields = |f: &&Feature| {
            let all: Vec<String> = (f.fields.iter().filter(|x| x.kind != "secret"))
                .map(|x| {
                    let choices: Vec<&str> = x.options.iter().map(|o| o.0).collect();
                    match choices.is_empty() {
                        true => x.key.into(),
                        false => format!("{} ({})", x.key, choices.join("|")),
                    }
                })
                .collect();
            format!("  {}: {}", f.id, all.join(", "))
        };
        let with: Vec<String> = FEATURES
            .iter()
            .filter(|f| !f.fields.is_empty())
            .map(|f| fields(&f))
            .collect();
        format!("{}{}", include_str!("help.txt"), with.join("\n"))
    })
}
