//! First-run card copy from each provider's adapter: its plain name for newcomers, its requirement
//! line under the card title, and an optional note shown beneath the cards once connected; and its
//! pages on the web.

#[derive(Default)]
pub struct Onboarding {
    pub plain_label: Option<&'static str>,
    /// What its installer puts on the computer, after its label: "a small free program from …".
    /// Its card adds what `plain_label` gains by it.
    pub about: Option<&'static str>,
    pub requirement: Option<&'static str>,
    /// Works on an account that pays nothing, or without one.
    pub works_free: bool,
    /// Why an account on the plan its CLI calls "free" can't use it, where it can't.
    pub no_free_plan: Option<&'static str>,
    /// Its `sign_in` prints a one-time code, good for this many minutes, to enter on any device: on
    /// this computer its `accounts().sign_in`, which opens the browser itself, is run first.
    pub code_minutes: Option<u32>,
    /// Its sign-in page always ends in a code to paste back: the browser never hands the sign-in back.
    pub code_only: bool,
    pub connected_note: Option<&'static str>,
    /// Its docs, linked from its card [D616].
    pub docs: Option<&'static str>,
    /// Its release notes, the update menu's "What's new".
    pub changelog: Option<&'static str>,
}
