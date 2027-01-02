//! What the user's plugins say as a conversation starts, for an agent that hasn't the plugin.

use super::{hidden, plugin_key, reaches, scope};
use crate::{Run, Spec, adapters};

/// What each plugin another agent has, on here and not `spec`'s agent's own too, prints as a
/// conversation starts. None in a project the user doesn't trust, or with their plugins off.
pub(super) fn begun(spec: &Spec) -> String {
    let data = crate::data_of(spec);
    let Some(me) = adapters::get(&spec.backend) else {
        return String::new();
    };
    if !reaches(spec) || !adapters::user_hooks() || crate::projects::held(&data, spec) {
        return String::new();
    }
    let run = Run::own_login(spec);
    let mut had: Vec<String> = (me.plugins(&run).iter())
        .map(|(id, root, _)| plugin_key(id, root))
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
