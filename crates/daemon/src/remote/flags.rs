//! The flags after an allowlist row's positional words, as every row parses them.

use super::allow::{Fail, REFUSED};

/// The flags after a command's positional words: each allowed one at most once, its value checked.
pub(super) struct Flags<'a> {
    found: Vec<(&'a str, Option<&'a str>)>,
}

impl<'a> Flags<'a> {
    /// `spec` is each allowed flag and whether it takes a value.
    pub(super) fn parse(rest: &'a [String], spec: &[(&str, bool)]) -> Result<Self, Fail> {
        let mut found = vec![];
        let mut at = 0;
        while at < rest.len() {
            let name = rest[at].as_str();
            let &(_, takes) = spec.iter().find(|(f, _)| *f == name).ok_or(REFUSED)?;
            if found.iter().any(|(f, _)| *f == name) {
                return Err(REFUSED);
            }
            let value = if takes {
                at += 1;
                Some(rest.get(at).ok_or(REFUSED)?.as_str())
            } else {
                None
            };
            found.push((name, value));
            at += 1;
        }
        Ok(Self { found })
    }

    pub(super) fn found_len(&self) -> usize {
        self.found.len()
    }

    pub(super) fn has(&self, name: &str) -> bool {
        self.found.iter().any(|(f, _)| *f == name)
    }

    pub(super) fn get(&self, name: &str) -> Option<&'a str> {
        self.found
            .iter()
            .find(|(f, _)| *f == name)
            .and_then(|(_, v)| *v)
    }
}
