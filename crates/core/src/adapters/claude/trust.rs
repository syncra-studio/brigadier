//! Claude Code's folder trust: `projects["<root>"].hasTrustDialogAccepted` in `~/.claude.json`,
//! or `.claude.json` in `$CLAUDE_CONFIG_DIR` (the Agent SDK's `scripts/trust_workspace.py`).
//! It writes that file holding the folder `.claude.json.lock` (seen with 2.1.319), so Brigadier
//! takes it too. It has no "untrusted" value: a missing one asks.

use crate::trust::Trust;

pub const TRUST: Trust = Trust {
    default: ".claude.json",
    file: ".claude.json",
    toml: false,
    table: "projects",
    key: "hasTrustDialogAccepted",
    trusted: "true",
    untrusted: None,
    lock: Some(".lock"),
};

/// The rule files Claude doesn't load itself [D11]: the account's CLAUDE.md, as
/// `--setting-sources project,local` leaves user memory out, and a link it can't reach from where
/// the agent runs. Each folder's CLAUDE.md, else AGENTS.md, it loads, with the links inside the
/// repo, and outside it once the user approved that folder's external includes.
pub fn rules(spec: &crate::Spec) -> String {
    use crate::standing::rules;
    let cwd = std::path::Path::new(&spec.cwd);
    let on = crate::writer::switch;
    let home = super::super::setup::cli_home(spec, ".claude", "CLAUDE.md");
    let mut picks: Vec<_> = (on("global_rules").then_some((home, false)))
        .into_iter()
        .collect();
    if on("project_rules") {
        let (folder, native) = rules::home(spec);
        let own = rules::project(&folder, &["CLAUDE.md", "AGENTS.md"]);
        picks.extend(own.into_iter().map(|p| (p, native)));
    }
    let file = match &spec.account {
        Some((_, home)) => home.join(TRUST.file),
        None => super::super::own_file(".claude", TRUST.default, TRUST.file),
    };
    let saved = std::fs::read(file).unwrap_or_default();
    let saved: serde_json::Value = serde_json::from_slice(&saved).unwrap_or_default();
    let real = cwd.canonicalize().unwrap_or_else(|_| cwd.into());
    let approved = [cwd, &real].iter().any(|k| {
        saved["projects"][k.display().to_string()]["hasClaudeMdExternalIncludesApproved"] == true
    });
    let root = rules::root(cwd);
    rules::text(&rules::gather(&picks, &|p| {
        approved || p.starts_with(&root)
    }))
}

/// With "Project rules" off, the project's rule files Claude would load itself: everything under
/// its repo root, and the main checkout's in a worktree (w10), and each folder's above them [D26].
pub fn excludes(spec: &crate::Spec) -> Option<serde_json::Value> {
    if crate::writer::switch("project_rules") {
        return None;
    }
    let root = crate::standing::rules::root(std::path::Path::new(&spec.cwd));
    let main = crate::projects::root(&root).filter(|m| *m != root);
    let roots: Vec<_> = [Some(root), main].into_iter().flatten().collect();
    let under = roots.iter().map(|r| format!("{}/**", r.display()));
    let above = (roots.iter().flat_map(|r| r.ancestors().skip(1)))
        .map(|d| format!("{}/*.md", d.display().to_string().trim_end_matches('/')));
    let globs: Vec<String> = under.chain(above).collect();
    Some(globs.into())
}
