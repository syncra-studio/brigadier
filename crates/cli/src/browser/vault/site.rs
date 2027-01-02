//! Which page a saved login belongs on: the one place that says so, for agents and the user alike.

use super::CredentialItem;
use brigadier_core as core;
use std::net::IpAddr;

/// Normalizes a URL or host string to its lowercase host for matching.
pub(crate) fn site_of(origin: &str) -> String {
    let trimmed = origin.trim();
    let rest = trimmed
        .split_once("://")
        .map_or(trimmed, |(_, after)| after);
    let host = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    let host = host.rsplit_once('@').map_or(host, |(_, h)| h);
    let host = if let Some(after) = host.strip_prefix('[') {
        after.split_once(']').map_or(host, |(ip, _)| ip)
    } else {
        host.split(':').next().unwrap_or(host)
    };
    host.trim_start_matches("www.").to_ascii_lowercase()
}

/// A URL's or host's scheme and port: a bare host is https, or http for a local one, and a port left
/// out is its scheme's default.
pub(super) fn scheme_port(origin: &str) -> Option<(String, u16)> {
    let trimmed = origin.trim();
    let (scheme, rest) = trimmed.split_once("://").map_or_else(
        || match core::agent::local_address(&format!("http://{trimmed}")) {
            true => ("http".to_owned(), trimmed),
            false => ("https".to_owned(), trimmed),
        },
        |(s, r)| (s.to_ascii_lowercase(), r),
    );
    let host = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    let host = host.rsplit_once('@').map_or(host, |(_, h)| h);
    let port = match host.strip_prefix('[') {
        Some(after) => after.split_once("]:").map(|(_, p)| p),
        None => host.split_once(':').map(|(_, p)| p),
    };
    let port = match (port, scheme.as_str()) {
        (Some(p), _) => p.parse().ok()?,
        (None, "http") => 80,
        (None, "https") => 443,
        (None, _) => return None,
    };
    Some((scheme, port))
}

/// Whether a login saved for `saved` belongs on `page`: the same scheme and port, and `same_host`.
pub(super) fn same_site(saved: &str, page: &str) -> bool {
    let at = scheme_port(saved);
    at.is_some() && at == scheme_port(page) && same_host(&site_of(saved), &site_of(page))
}

/// Whether a login saved for host `host` belongs on host `want`: the same host or one under it.
/// Never a parent's, and never under an IP, `localhost` or a public suffix.
pub(crate) fn same_host(host: &str, want: &str) -> bool {
    // `psl` finds no registrable domain in a public suffix or a bare name like `localhost`.
    !host.is_empty()
        && (host == want
            || want.ends_with(&format!(".{host}"))
                && host.parse::<IpAddr>().is_err()
                && psl::domain_str(host).is_some())
}

/// The page's `origins` that `item` may be filled in, its main frame's first: Rust's one say, which
/// main then holds each frame to. An address, a card or a login with no site goes by the page's own.
pub(crate) fn fills(item: &CredentialItem, origins: &[&str]) -> Result<Vec<String>, String> {
    let page = origins.first().copied().unwrap_or("");
    let own = !item.origin.is_empty() && !matches!(item.kind.as_str(), "address" | "card");
    let saved = if own { &item.origin } else { page };
    let web = |o: &str| o.starts_with("https://") || o.starts_with("http://");
    let fits = |o: &str| web(o) && same_site(saved, o);
    if !fits(page) {
        let (saved, page) = (saved.trim(), if web(page) { page } else { "this page" });
        return Err(if own {
            format!("This was saved for {saved}, so it isn't filled on {page}.")
        } else {
            "The tab shows no web page to fill now.".into()
        });
    }
    Ok((origins.iter().filter(|o| fits(o)).map(|o| o.to_string())).collect())
}
