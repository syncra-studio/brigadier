//! An address and a title of the user's browser as an agent sees them, with no sign-in's secrets.

use regex::RegexSet;
use serde_json::Value;
use std::sync::LazyLock;

/// The most of one address and of one title, in characters.
const ADDRESS: usize = 500;
const TITLE: usize = 200;

/// The names whose values an address keeps to itself, as words joined by `_`: the app's own list
/// for a page an agent reads (browserShownUrl.ts).
static SENSITIVE: LazyLock<RegexSet> = LazyLock::new(|| {
    RegexSet::new([
        r"(^|_)(o?auth2?|authorization|jwt|t?otp|sid|passcode|passphrase|passkey)(_|$)",
        r"(token|password|passwd|pwd|secret)\d*(_|$)",
        r"^(state|relay_?state|saml_?response|session|(user_?)?pass)$",
        r"sess(ion)?_?(id|key|state)$",
        r"^code$|(^|_)(auth|authorization|access|device|user|login|email|sms|mfa|2fa|one_?time|verif(y|ication)|confirm(ation)?|reset|invite|recovery|backup|security)_?code$",
        r"^key$|(^|_)(api|access|private|secret|security|signing|encryption|license|reset|activation)_?key(_?id)?$",
        r"(^|_)(sig|signature|credential|ticket)(_|$)",
    ])
    .expect("fixed patterns")
});

fn sensitive(name: &str) -> bool {
    let name: Vec<char> = decoded(name).chars().collect();
    let mut words = String::new();
    for (i, &c) in name.iter().enumerate() {
        let before = i.checked_sub(1).map(|b| name[b]);
        let starts = c.is_ascii_uppercase()
            && before.is_some_and(|b| {
                b.is_ascii_lowercase()
                    || b.is_ascii_digit()
                    || b.is_ascii_uppercase()
                        && name.get(i + 1).is_some_and(char::is_ascii_lowercase)
            });
        if (starts || !c.is_ascii_alphanumeric()) && !words.ends_with('_') {
            words.push('_');
        }
        if c.is_ascii_alphanumeric() {
            words.push(c.to_ascii_lowercase());
        }
    }
    SENSITIVE.is_match(words.trim_matches('_'))
}

fn decoded(s: &str) -> String {
    let (bytes, mut out, mut i) = (s.as_bytes(), vec![], 0);
    while i < bytes.len() {
        let hex = (bytes[i] == b'%').then(|| s.get(i + 1..i + 3)).flatten();
        match hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
            Some(b) => {
                out.push(b);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A query and fragment with what their sensitive names hold left out, a whole address in a value
/// and a signed token under any name too.
fn bare(tail: &str) -> String {
    (tail.split_inclusive(['&', '#']))
        .map(|part| {
            let pair = part.trim_end_matches(['&', '#']);
            let end = &part[pair.len()..];
            let (before, value) = pair.split_once('=').unwrap_or(("", pair));
            let name = before.rsplit('?').next().unwrap_or(before);
            let plain = decoded(value);
            let secret = !value.is_empty()
                && (sensitive(name)
                    || plain.trim_start_matches('?').starts_with("eyJ")
                    || plain.len() < pair.len() && bare(&plain) != plain);
            match (secret, before) {
                (false, _) => part.to_string(),
                (true, "") => format!("(hidden){end}"),
                (true, _) => format!("{before}=(hidden){end}"),
            }
        })
        .collect()
}

fn host(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let host = rest.split(['/', '\\', '?', '#']).next().unwrap_or("");
    host.rsplit_once('@').map_or(host, |(_, host)| host)
}

/// `s` cut at `most` characters.
fn cut(s: String, most: usize) -> String {
    match s.char_indices().nth(most) {
        Some((end, _)) => format!("{}…", &s[..end]),
        None => s,
    }
}

/// An address as an agent sees it: no name or password, nor a sign-in's secrets.
pub fn address(url: &str) -> String {
    cut(link(url), ADDRESS)
}

/// `address`, whole, as the agent may have to open it again; one within its site too (`/a?b=c`).
pub fn link(url: &str) -> String {
    let (page, tail) = url.split_at(url.find(['?', '#']).unwrap_or(url.len()));
    let page = match page.split_once("://") {
        Some((scheme, rest)) => {
            let path = &rest[rest.find(['/', '\\']).unwrap_or(rest.len())..];
            format!("{scheme}://{}{path}", host(page))
        }
        None => page.to_string(),
    };
    page + &bare(tail)
}

/// A page's title as an agent sees it, on one line: a page with none is titled by its address,
/// which is told apart, and an address in one is as `address` gives it.
pub fn title(title: &str, url: &str) -> String {
    let untitled = (title.split_once("://").map_or(title, |(_, rest)| rest))
        .strip_prefix(host(url))
        .is_some_and(|rest| rest.starts_with(['/', '?', '#']));
    if untitled {
        return String::new();
    }
    cut(words(title), TITLE)
}

/// Words on one line, each address among them as `address` gives it.
pub fn words(text: &str) -> String {
    let words = text.split_whitespace().map(|w| match w.contains("://") {
        true => address(w),
        false => w.to_string(),
    });
    words.collect::<Vec<_>>().join(" ")
}

/// `text` as it stands, but each link a page's read gives in it (` -> /a?b=c`), and with `all` each
/// address, as `link` gives it.
pub fn text(text: &str, all: bool) -> String {
    let mut linked = false;
    (text.split_inclusive(char::is_whitespace))
        .map(|part| {
            let word = part.trim_end();
            let after = std::mem::replace(&mut linked, word == "->");
            match after || all && word.contains("://") {
                true => link(word) + &part[word.len()..],
                false => part.to_string(),
            }
        })
        .collect()
}

/// A page's address at `at` and its title, in the app's own record, as an agent sees them.
pub fn page(record: &mut Value, at: &str) {
    let Some(url) = record[at].as_str().map(String::from) else {
        return;
    };
    if let Some(t) = record["title"].as_str() {
        record["title"] = title(t, &url).into();
    }
    record[at] = address(&url).into();
}
