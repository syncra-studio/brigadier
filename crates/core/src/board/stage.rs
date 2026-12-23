use super::Frame;
use serde::{Deserialize, Serialize};

/// A set while it's drawn.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct Stage {
    /// Since when (ms).
    pub at: u64,
    /// The designs to draw, where they're known before they're drawn.
    pub names: Vec<String>,
    /// Those that work already, for the user to try before the set is shown.
    pub drafts: Vec<Frame>,
}
