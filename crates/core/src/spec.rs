//! What a session is, as its folder keeps it.

use crate::{data_of, standing};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Spec {
    pub id: String,
    pub backend: String,
    /// "pty" for a setup or sign-in run; a conversation always launches on pipes [D293, D295].
    pub mode: String,
    pub cwd: String,
    /// The project it was started in [D165]; None before 1a, or when started with only a folder.
    pub project: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    pub opts: BTreeMap<String, String>,
    pub created: u64,
    /// Its permission level, `ask` | `auto` | `full`; None: the agent's most restrictive. Read
    /// again at each turn start [D129, D170].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub level: Option<String>,
    /// The app's op id of the last level picked, which the row carries back to settle it [D30].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub level_op: Option<String>,
    /// Its model's reasoning effort; None: the CLI's own default [D129].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// On its model's fast tier, where the model has one; its adapter runs it so.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub fast: bool,
    /// The session it was forked from, which its row nests under [D48, D1063].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fork_of: Option<String>,
    /// The added account it started on, picked with Use; None: the computer's login. Its log's
    /// switches move it from there [D2082].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub starts_on: Option<String>,
    /// A chosen initial login is checked again before the first delivery, with "" for the computer's login.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_account: Option<String>,
    /// Not a lead: a worker or Brigadier helper [D59, D2049, D131]. Every launch is naked [D58, D62].
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub naked: bool,
    /// `HEAD` commit in `cwd` when the session was created, if it stood in a git repository.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_commit: Option<String>,
    #[serde(skip)]
    pub dir: PathBuf,
}

/// A session with what the user's settings give its next launch, before its login is picked. It
/// can't launch: `as_run` makes the `Run` that does.
#[derive(Clone)]
pub struct Ready {
    spec: Spec,
    /// By agent, the model a lead's own look-up subagents run on, set at launch, never kept.
    pub lookups: BTreeMap<String, String>,
    /// Settings › Routing's one check, set by the CLI, which every launch runs on what it starts [D376].
    pub rules: Option<Check>,
    /// Settings › Routing's Adversarial review, as it is when a turn starts. Never kept.
    pub review: bool,
    /// What the user's settings give its standing text, set at launch. Never kept.
    pub told: standing::Told,
}

/// One launch of a session, on a login someone named: `as_run` picks it, or `own_login` says it's
/// the computer's. Nothing else makes one, so a saved session never runs on that by mistake.
#[derive(Clone)]
pub struct Run {
    ready: Ready,
    /// The account it runs on now, as (the CLI's home variable, that home), from its log; None is
    /// the computer's own login [D51].
    pub account: Option<(String, PathBuf)>,
    /// The session's grants from its log, for a child started anew [D193].
    pub grants: Vec<Value>,
    /// The command id of the input being built, for an agent whose reply names it [D222].
    pub cid: Option<String>,
    /// The images the input being built carries, each in its session's `attachments/` [D2008].
    pub images: Vec<PathBuf>,
    /// The agent's own commands its chips name, as the agent listed them [D164, D2009].
    pub commands: Vec<Value>,
    /// The entry in its CLI's record to resume at, after a rewind that cut there [D384].
    pub resume_at: Option<String>,
    /// What that check made of this launch, for its CLI's own subagents [D376].
    pub ruled: Ruled,
}

impl From<&Spec> for Ready {
    fn from(spec: &Spec) -> Ready {
        Ready {
            spec: spec.clone(),
            lookups: BTreeMap::new(),
            rules: None,
            review: false,
            told: standing::Told::default(),
        }
    }
}

impl From<&Ready> for Ready {
    fn from(ready: &Ready) -> Ready {
        ready.clone()
    }
}

impl Deref for Ready {
    type Target = Spec;
    fn deref(&self) -> &Spec {
        &self.spec
    }
}

impl DerefMut for Ready {
    fn deref_mut(&mut self) -> &mut Spec {
        &mut self.spec
    }
}

impl Deref for Run {
    type Target = Ready;
    fn deref(&self) -> &Ready {
        &self.ready
    }
}

impl DerefMut for Run {
    fn deref_mut(&mut self) -> &mut Ready {
        &mut self.ready
    }
}

/// A run whose folder others use at the same time, as a session's writers do: the files its launch
/// makes for itself alone go in one of its own (`opts["own_dir"]`), gone when this is.
pub(crate) struct Apart {
    pub run: Run,
    dir: PathBuf,
}

impl Apart {
    pub fn new(run: &Run) -> std::io::Result<Apart> {
        let id = brigadier_frames::system::uuid();
        let (mut run, dir) = (run.clone(), run.dir.join(format!("launch-{id}")));
        std::fs::create_dir_all(&dir)?;
        (run.opts).insert("own_dir".into(), dir.display().to_string());
        Ok(Apart { run, dir })
    }
}

impl Drop for Apart {
    fn drop(&mut self) {
        let _ = crate::os::remove_tree(&self.dir);
    }
}

/// The check: `agent`'s `model` (None: its default) at `effort` (None: the model's default), run in
/// the folder `cwd`; the rule's words refusing it, else what the rules make of it.
pub type Check = fn(&Path, &str, &str, Option<&str>, Option<&str>) -> Result<Ruled, String>;

/// What the rules make of one launch [D376].
#[derive(Clone, Default)]
pub struct Ruled {
    /// The effort a rule's cap runs it at, where the one asked is above it [D338].
    pub effort: Option<String>,
    /// A rule names its agent, so its CLI's own subagents start on its model and effort.
    pub touched: bool,
    /// The models its agent lists that no rule bars, where a rule bars one.
    pub models: Option<Vec<String>>,
}

impl Run {
    /// On the computer's own login: whoever calls this chose it.
    pub fn own_login(spec: impl Into<Ready>) -> Run {
        Run {
            ready: spec.into(),
            account: None,
            grants: vec![],
            cid: None,
            images: vec![],
            commands: vec![],
            resume_at: None,
            ruled: Ruled::default(),
        }
    }

    /// The check run on starting this on `agent`; why not, else this at the capped effort and with
    /// what its subagents keep. No check set: as it is.
    pub fn ruled(&self, agent: &str) -> Result<Run, String> {
        let mut run = self.clone();
        let Some(check) = self.rules else {
            return Ok(run);
        };
        let (data, effort) = (data_of(self), self.effort.as_deref());
        run.ruled = check(&data, &self.cwd, agent, self.model.as_deref(), effort)?;
        if let Some(effort) = run.ruled.effort.clone() {
            run.effort = Some(effort);
        }
        Ok(run)
    }
}
