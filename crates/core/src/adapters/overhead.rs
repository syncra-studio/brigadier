//! What an agent's CLI adds to a fresh conversation by itself (`Adapter::overhead`).

/// The floor for `backend`'s CLI, in tokens; a guess for one no longer known.
pub fn floor(backend: &str) -> u64 {
    super::get(backend).map_or(20_000, |a| a.overhead())
}
