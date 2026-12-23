//! What the live folders' background looks need of `Pr::search`: what one costs, when it waits, and
//! as many pages again as are shown.

use super::super::query::parse;
use super::super::sources::{SourceKind, searched};
use super::super::{Pr, cache};
use super::{coord, kept_key, kept_search};
use serde_json::Value;
use std::collections::HashSet;
use std::io;
use std::path::Path;

/// Whether `query` costs each host it reads about one request, so it can be asked often; the others
/// are searched a repository at a time.
pub fn search_cheap(data: &Path, query: &str, account: Option<&str>) -> bool {
    (searched(data, account, &parse(query).repos).iter())
        .all(|src| matches!(src.kind, SourceKind::GitHub { .. }))
}

/// Whether a background search waits: a host it reads is in `limited`, asked for a pause, or has
/// only the user's share of its quota left.
pub fn search_waits(
    data: &Path,
    query: &str,
    account: Option<&str>,
    limited: &HashSet<String>,
) -> bool {
    (searched(data, account, &parse(query).repos).iter()).any(|src| {
        limited.contains(&src.host.to_ascii_lowercase())
            || cache::waits(&src.home(), Some(&src.login))
    })
}

/// How many pages `read`, a kept search or a fetched one, holds.
pub(super) fn pages_in(read: &Value) -> u64 {
    read["pages"].as_u64().unwrap_or(1)
}

impl Pr {
    /// `query` searched again from its start, with as many pages as Load more has read of it, so
    /// none shown goes [D613].
    pub fn search_again(&self, query: &str) -> io::Result<Vec<Value>> {
        let kept = kept_key(query, self.account.as_deref());
        self.search_page(&[query], None, |batch, only| {
            let (mut data, mut partial) = self.search_accounts(batch, None, only)?;
            let mut pages = 1;
            while partial.is_none() && pages < pages_in(&kept_search(&self.dir, &kept)) {
                let Some(next) = coord::next_cursor(&data["l0"]).map(String::from) else {
                    break;
                };
                let (mut more, why) = self.search_accounts(batch, Some(&next), only)?;
                let list = &mut data["l0"];
                if let (Some(rows), Some(page)) = (
                    list["nodes"].as_array_mut(),
                    more["l0"]["nodes"].as_array_mut(),
                ) {
                    rows.append(page);
                }
                list["pageInfo"] = more["l0"]["pageInfo"].take();
                (partial, pages) = (why, pages + 1);
            }
            data["pages"] = pages.into();
            Ok((data, partial))
        })
    }
}
