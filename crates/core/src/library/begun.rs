//! What the user's plugins say as a conversation starts, for an agent that doesn't run them itself.

use super::{hidden, plugin_key, reaches, scope};
use crate::{Run, Spec, adapters};

/// Whether a plugin's commands may run for this chat: none in a project the user doesn't trust, or
/// with their plugins off.
fn open(spec: &Spec) -> bool {
    reaches(spec) && adapters::user_hooks() && !crate::projects::held(&crate::data_of(spec), spec)
}

/// The plugins whose start commands another agent's copy runs for `spec`'s chat, though its own
/// agent may have the plugin too.
pub fn lent(spec: &Spec) -> Vec<String> {
    let Some(me) = adapters::get(&spec.backend).filter(|me| me.yields_begins() && open(spec))
    else {
        return vec![];
    };
    let run = Run::own_login(spec);
    (adapters::all().into_iter())
        .filter(|a| a.name() != me.name())
        .flat_map(|a| {
            a.plugins(&run)
                .into_iter()
                .filter(|(_, root, _)| a.has_begins(root))
        })
        .map(|(id, root, _)| plugin_key(&id, &root))
        .collect()
}

/// What each plugin another agent has, on here and not run by `spec`'s agent itself, prints as a
/// conversation starts.
pub(super) fn begun(spec: &Spec) -> String {
    let data = crate::data_of(spec);
    let Some(me) = adapters::get(&spec.backend).filter(|_| open(spec)) else {
        return String::new();
    };
    let run = Run::own_login(spec);
    let lent = lent(spec);
    let mut had: Vec<String> = (me.plugins(&run).iter())
        .map(|(id, root, _)| plugin_key(id, root))
        .filter(|key| !lent.contains(key))
        .collect();
    let hidden = hidden(&data, scope(spec));
    let mut text = String::new();
    for a in adapters::all() {
        for (id, root, _) in a.plugins(&run) {
            let key = plugin_key(&id, &root);
            if had.contains(&key) || hidden.plugin(&id, &root) {
                continue;
            }
            for said in a.begins(&run, &id, &root) {
                text += &format!("\n\n{said}");
                had.push(key.clone());
            }
        }
    }
    text
}
