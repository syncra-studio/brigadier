//! Addresses and payment cards in the vault. A card's number is its item's secret; every other field
//! goes by its web autocomplete name in `details`, which never enters a summary: agents read those.

use super::{CredentialItem, blank, mutate, now_ms};
use crate::browser::imports::Tally;
use brigadier_browser_data::{Details, SavedCard};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io;
use std::path::Path;

const ADDRESS: [&str; 9] = [
    "name",
    "organization",
    "street-address",
    "address-level2",
    "address-level1",
    "postal-code",
    "country",
    "tel",
    "email",
];
const CARD: [&str; 4] = ["cc-name", "cc-exp-month", "cc-exp-year", CODE];
/// A card's security code: shown and filled as its number is.
const CODE: &str = "cc-csc";

fn names(kind: &str) -> &'static [&'static str] {
    match kind {
        "address" => &ADDRESS,
        "card" => &CARD,
        _ => &[],
    }
}

/// The digits of a whole card number typed with spaces or dashes; anything else stays as it is.
fn digits(number: &str) -> Option<String> {
    let bare: String = (number.trim().chars())
        .filter(|c| !matches!(c, ' ' | '-'))
        .collect();
    ((12..=19).contains(&bare.len()) && bare.bytes().all(|b| b.is_ascii_digit())).then_some(bare)
}

/// Sets the details `body` names on `item`, an empty one taking its field away, and tidies its number.
pub(super) fn take(item: &mut CredentialItem, body: &Value) {
    let names = names(&item.kind);
    for (name, value) in body["details"].as_object().into_iter().flatten() {
        match value.as_str().map(str::trim) {
            Some("") => drop(item.details.remove(name)),
            Some(value) => drop(item.details.insert(name.clone(), value.to_owned())),
            None => {}
        }
    }
    item.details
        .retain(|name, _| names.contains(&name.as_str()));
    if item.kind == "card"
        && let Some(number) = digits(&item.secret)
    {
        item.secret = number;
    }
}

fn brand(number: &str) -> &'static str {
    let first = |n: usize| number.get(..n).and_then(|s| s.parse().ok()).unwrap_or(0u32);
    match (first(1), first(2), first(3), first(4)) {
        (4, ..) => "Visa",
        (_, 51..=55, ..) | (.., 2221..=2720) => "Mastercard",
        (_, 34 | 37, ..) => "American Express",
        (_, 65, ..) | (_, _, 644..=649, _) | (.., 6011) => "Discover",
        (_, 35, ..) => "JCB",
        (_, 62, ..) => "UnionPay",
        (_, 30 | 36 | 38, ..) => "Diners Club",
        _ => "Card",
    }
}

/// The last four digits of a whole card number.
fn last4(item: &CredentialItem) -> Option<String> {
    let number = digits(&item.secret).filter(|_| item.kind == "card")?;
    Some(number[number.len() - 4..].to_owned())
}

/// The name an address or card gets by itself. Agents see it, so an address's has no street.
pub(super) fn label(item: &CredentialItem) -> Option<String> {
    if item.kind == "card" {
        let end = last4(item)?;
        return Some(format!("{} •••• {end}", brand(&item.secret)));
    }
    let of = |name| item.details.get(name).map(String::as_str);
    let who = of("name").or(of("organization"));
    let town = of("address-level2").or(of("postal-code"));
    let parts: Vec<&str> = [who, town].into_iter().flatten().collect();
    (item.kind == "address").then(|| match parts.is_empty() {
        true => "Address".to_owned(),
        false => parts.join(", "),
    })
}

/// What the user's own window lists beside a summary, before anything is revealed.
pub(super) fn listed(item: &CredentialItem, mut summary: Value) -> Value {
    if !names(&item.kind).is_empty() {
        let mut details = item.details.clone();
        summary["hasCode"] = json!(details.remove(CODE).is_some());
        summary["details"] = json!(details);
        summary["last4"] = json!(last4(item));
    }
    summary
}

/// An export's notes: the item's own, then its details a line each, for a format without room for them.
pub(super) fn notes(item: &CredentialItem) -> String {
    let own = Some(item.notes.clone()).filter(|notes| !notes.is_empty());
    let lines = (item.details.iter()).map(|(name, value)| format!("{name}: {value}"));
    own.into_iter().chain(lines).collect::<Vec<_>>().join("\n")
}

fn new_item(kind: &str, source: &str, secret: &str, details: &Details) -> CredentialItem {
    let mut item = CredentialItem {
        secret: secret.to_owned(),
        details: details.clone(),
        ..blank(kind, source)
    };
    item.label = label(&item).unwrap_or_default();
    item
}

/// Adds what `from` says and `item` doesn't.
fn fill_in(item: &mut CredentialItem, from: &Details) {
    for (name, value) in from {
        if !item.details.contains_key(name) {
            item.details.insert(name.clone(), value.clone());
            item.updated_at_ms = now_ms();
        }
    }
}

/// Adds cards from another browser or its export. One with the same number is already here: it gains
/// what it lacked, and the later expiry of the two.
pub(crate) fn import_cards(data: &Path, source: &str, cards: &[SavedCard]) -> io::Result<Tally> {
    let mut tally = Tally::default();
    if cards.is_empty() {
        return Ok(tally);
    }
    mutate(data, |vault| {
        let had = vault.items.len();
        let mut known: HashMap<String, usize> = (vault.items.iter().enumerate())
            .filter(|(_, item)| item.kind == "card")
            .filter_map(|(at, item)| Some((digits(&item.secret)?, at)))
            .collect();
        for card in cards {
            let Some(&at) = known.get(&card.number) else {
                known.insert(card.number.clone(), vault.items.len());
                (vault.items).push(new_item("card", source, &card.number, &card.details));
                tally.added += 1;
                continue;
            };
            let item = &mut vault.items[at];
            let expiry = |of: &Details| {
                Some((
                    of.get("cc-exp-year")?.clone(),
                    of.get("cc-exp-month")?.clone(),
                ))
            };
            if let (Some(theirs), Some(ours)) = (expiry(&card.details), expiry(&item.details))
                && theirs > ours
            {
                // A renewed card: its old code is no good either.
                for name in ["cc-exp-year", "cc-exp-month", CODE] {
                    item.details.remove(name);
                }
            }
            fill_in(item, &card.details);
            match at < had {
                true => tally.already += 1,
                false => tally.left.add("duplicate", 1),
            }
        }
        tally
    })
}

/// A value as two spellings of it match: its letters and digits.
fn bare(value: &str) -> String {
    let kept = value.chars().filter(|c| c.is_alphanumeric());
    kept.flat_map(char::to_lowercase).collect()
}

/// What makes an address the same one: who it's for and where, or all it says when it has no street.
fn place_of(details: &Details) -> Vec<String> {
    let of = |name: &str| details.get(name).map_or(String::new(), |value| bare(value));
    match details.contains_key("street-address") {
        true => ["name", "organization", "street-address", "postal-code"]
            .map(of)
            .into(),
        false => ADDRESS.map(of).into(),
    }
}

/// Adds addresses from another browser. One for the same person and place is already here and gains
/// what it lacked; one that says otherwise is left as the user has it.
pub(crate) fn import_addresses(
    data: &Path,
    source: &str,
    addresses: &[Details],
) -> io::Result<Tally> {
    let mut tally = Tally::default();
    if addresses.is_empty() {
        return Ok(tally);
    }
    mutate(data, |vault| {
        let had = vault.items.len();
        let mut known: HashMap<Vec<String>, Vec<usize>> = HashMap::new();
        for (at, item) in vault.items.iter().enumerate() {
            if item.kind == "address" {
                known.entry(place_of(&item.details)).or_default().push(at);
            }
        }
        for address in addresses {
            let same = known.entry(place_of(address)).or_default();
            let agrees = |at: &&usize| {
                let ours = &vault.items[**at].details;
                (address.iter())
                    .all(|(name, value)| ours.get(name).is_none_or(|own| bare(own) == bare(value)))
            };
            if let Some(&at) = same.iter().find(agrees) {
                fill_in(&mut vault.items[at], address);
                match at < had {
                    true => tally.already += 1,
                    false => tally.left.add("duplicate", 1),
                }
            } else if same.iter().any(|&at| at < had) {
                tally.left.add("kept_yours", 1);
            } else {
                same.push(vault.items.len());
                vault.items.push(new_item("address", source, "", address));
                tally.added += 1;
            }
        }
        tally
    })
}
