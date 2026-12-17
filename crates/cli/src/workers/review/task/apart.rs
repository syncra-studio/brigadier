//! A review's own agent or model, never its author's company.

use super::*;

/// A review's own `--agent` or `--model`, taken only on another agent and of another company than
/// every author's, as the Review job's entries are [D385, bugfix-1112 D399]: a company that can't
/// be told is never taken for another one.
pub(super) fn apart(
    data: &Path,
    me: &str,
    authors: &[Value],
    flags: &dyn Fn(&str) -> Option<String>,
) -> Result<(), Value> {
    let (agent, model) = (flags("--agent"), flags("--model"));
    if agent.is_none() && model.is_none() {
        return Ok(());
    }
    // A model alone runs on your own agent, as any start's does.
    let agent = match agent {
        Some(a) => a,
        None => {
            let spec = core::load(data, me).map_err(|e| refuse(&e.to_string()))?;
            let f = core::fold(&spec.dir, true).map_err(|e| refuse(&e.to_string()))?;
            crate::models::next_agent(&spec, &f.fold).to_string()
        }
    };
    let model = model.unwrap_or_default();
    let maker = |a: &str, m: &str| core::adapters::get(a).and_then(|x| x.maker(m));
    let named = match model.as_str() {
        "" => agent.clone(),
        m => format!("{m} on {agent}"),
    };
    let Some(made) = maker(&agent, &model) else {
        return Err(refuse(&format!(
            "{named}'s company can't be told, so it can't review: name another agent, or its --model too."
        )));
    };
    let author = |a: &Value| {
        let (aa, am) = (
            a["agent"].as_str().unwrap_or(""),
            a["model"].as_str().unwrap_or(""),
        );
        aa == agent || maker(aa, am).is_none_or(|x| x == made)
    };
    match authors.iter().any(author) {
        true => Err(refuse(&format!(
            "{named} is on its author's agent or of its company: a review runs on another agent and company than the author's."
        ))),
        false => Ok(()),
    }
}
