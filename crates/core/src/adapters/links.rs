//! First-run card copy from each provider's adapter: its plain name for newcomers, its requirement
//! line under the card title, and an optional note shown beneath the cards once connected; and its
//! pages on the web.

#[derive(Default)]
pub struct Onboarding {
    pub plain_label: Option<&'static str>,
    pub requirement: Option<&'static str>,
    pub connected_note: Option<&'static str>,
    /// Its docs, linked from its card [D616].
    pub docs: Option<&'static str>,
    /// Its release notes, the update menu's "What's new".
    pub changelog: Option<&'static str>,
}
