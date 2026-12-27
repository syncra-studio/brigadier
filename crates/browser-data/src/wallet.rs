//! Saved addresses and payment cards: Chromium's `Web Data`, Firefox's `autofill-profiles.json`, and
//! the card list of a Safari export.
//!
//! Every field goes by its web autocomplete name (`postal-code`, `cc-exp-month`), whichever browser
//! it came from, which is also how a form asks for it.

use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use aes_gcm::aead::Aead;
use aes_gcm::{Aes128Gcm, KeyInit, Nonce};
use base64::Engine;
use rusqlite::Connection;
use rusqlite::types::ValueRef;
use serde_json::Value;

use crate::chromium::{Opened, both, open_sealed};
use crate::sqlite::{columns, each_row, io_error, open_copy, text};
use crate::{ChromiumKeys, Error, Family, LeftOut, Profile, Readout, webkit};

/// What a saved address or card says beside a card's number, by web autocomplete name.
pub type Details = BTreeMap<String, String>;

/// One payment card with its full number. Its `Debug` shows nothing of it.
#[derive(Clone, PartialEq, Eq)]
pub struct SavedCard {
    /// Digits only.
    pub number: String,
    /// `cc-name`, `cc-exp-month` (`04`), `cc-exp-year` (`2030`) and `cc-csc`: those it has.
    pub details: Details,
}

impl std::fmt::Debug for SavedCard {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SavedCard(<redacted>)")
    }
}

impl SavedCard {
    /// `None` when `number` isn't a whole card number.
    fn new(number: &str, name: &str, month: &str, year: &str, code: &str) -> Option<Self> {
        let number: String = (number.chars())
            .filter(|c| !matches!(c, ' ' | '-'))
            .collect();
        if !(12..=19).contains(&number.len()) || !number.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let month = (month.trim().parse::<u32>().ok())
            .filter(|m| (1..=12).contains(m))
            .map_or(String::new(), |m| format!("{m:02}"));
        let year = match year.trim().parse::<u32>() {
            Ok(y @ 1..100) => (2000 + y).to_string(),
            Ok(y @ 2000..10_000) => y.to_string(),
            _ => String::new(),
        };
        Some(Self {
            number,
            details: details([
                ("cc-name", name),
                ("cc-exp-month", &month),
                ("cc-exp-year", &year),
                ("cc-csc", code),
            ]),
        })
    }
}

/// The fields that say something.
fn details<'a>(fields: impl IntoIterator<Item = (&'a str, &'a str)>) -> Details {
    (fields.into_iter())
        .map(|(name, value)| (name.to_owned(), value.trim().to_owned()))
        .filter(|(_, value)| !value.is_empty())
        .collect()
}

/// Adds an address, unless it says nothing but its country, as a browser's own guess does.
fn add_address(out: &mut Readout<Details>, address: Details) {
    if address.keys().any(|key| key != "country") {
        out.items.push(address);
    } else {
        out.left.add("empty", 1);
    }
}

fn join<T>(all: &mut Readout<T>, more: Readout<T>) {
    all.items.extend(more.items);
    all.left.merge(&more.left);
}

/// Reads a profile's saved addresses. No browser locks them with a key.
pub fn read_addresses(profile: &Profile) -> Result<Readout<Details>, Error> {
    match profile.family {
        Family::Chromium => stores(&profile.dir, chromium_addresses),
        Family::Firefox if webkit::is(profile) => Err(Error::NotReadable("its addresses")),
        Family::Firefox => firefox_addresses(&profile.dir),
        Family::Safari => Err(Error::NotReadable("Safari's addresses")),
    }
}

/// Reads a profile's saved cards. `keys` is asked for only when there is a number to open, since
/// that can put a question to the user.
pub fn read_cards(
    profile: &Profile,
    keys: impl Fn() -> Result<ChromiumKeys, Error>,
) -> Result<Readout<SavedCard>, Error> {
    match profile.family {
        Family::Chromium => {
            let mut out = stores(&profile.dir, |conn| chromium_cards(conn, &keys))?;
            // One store's account can list a card the other has whole.
            let account = stores(&profile.dir, account_cards)?;
            for last in &account.items {
                if last.is_empty() || !out.items.iter().any(|c| c.number.ends_with(last)) {
                    out.left.add("server_only", 1);
                }
            }
            out.left.merge(&account.left);
            Ok(out)
        }
        Family::Firefox if webkit::is(profile) => Err(Error::NotReadable("its cards")),
        Family::Firefox => firefox_cards(&profile.dir, &keys),
        Family::Safari => Err(Error::NotReadable("Safari's cards")),
    }
}

/// What this device's store and the signed-in account's hold together.
fn stores<T>(
    dir: &Path,
    read: impl Fn(&Connection) -> Result<Readout<T>, Error>,
) -> Result<Readout<T>, Error> {
    let of = |name| read(&open_copy(&dir.join(name))?);
    let (mut out, error) = both(of("Web Data"), of("Account Web Data"), join)?;
    out.error = error;
    Ok(out)
}

/// Chromium's address tables, newest first, each with the one its values are in.
const ADDRESS_TABLES: [(&str, &str); 3] = [
    ("addresses", "address_type_tokens"),
    ("contact_info", "contact_info_type_tokens"),
    ("local_addresses", "local_addresses_type_tokens"),
];

fn chromium_addresses(conn: &Connection) -> Result<Readout<Details>, Error> {
    let mut out = Readout::default();
    // An update that moved addresses to a newer table can leave them in the older one too.
    let mut seen = HashSet::new();
    for (table, tokens) in ADDRESS_TABLES {
        if !columns(conn, table)?.contains("guid") || !columns(conn, tokens)?.contains("type") {
            continue;
        }
        // One value by its number in Chromium's `field_types.h`.
        let of = |kind: u32| {
            format!(
                "COALESCE((SELECT value FROM {tokens} t WHERE t.guid = a.guid AND type = {kind}), '')"
            )
        };
        let wanted = [7, 3, 4, 5, 60, 77, 30, 31, 33, 34, 35, 36, 14, 9].map(of);
        let sql = format!("SELECT guid, {} FROM {table} a", wanted.join(", "));
        address_rows(conn, &sql, &mut seen, &mut out)?;
    }
    let old = columns(conn, "autofill_profiles")?;
    if old.contains("guid") {
        let pick = |name: &str| {
            if old.contains(name) {
                name.to_owned()
            } else {
                "''".to_owned()
            }
        };
        let mut beside = Vec::new();
        for (table, column) in [
            ("autofill_profile_names", "full_name"),
            ("autofill_profile_names", "first_name"),
            ("autofill_profile_names", "middle_name"),
            ("autofill_profile_names", "last_name"),
            ("autofill_profile_phones", "number"),
            ("autofill_profile_emails", "email"),
        ] {
            beside.push(if columns(conn, table)?.contains(column) {
                format!("(SELECT {column} FROM {table} t WHERE t.guid = a.guid LIMIT 1)")
            } else {
                "''".to_owned()
            });
        }
        let sql = format!(
            "SELECT guid, {}, {}, {}, {}, {} FROM autofill_profiles a",
            beside[..4].join(", "),
            [
                "company_name",
                "street_address",
                "address_line_1",
                "address_line_2"
            ]
            .map(pick)
            .join(", "),
            ["city", "state", "zipcode", "country_code"]
                .map(pick)
                .join(", "),
            beside[4],
            beside[5],
        );
        address_rows(conn, &sql, &mut seen, &mut out)?;
    }
    Ok(out)
}

/// Rows of guid, full, first, middle and last name, company, street, its first and second line, city,
/// state, postal code, country, phone and email.
fn address_rows(
    conn: &Connection,
    sql: &str,
    seen: &mut HashSet<String>,
    out: &mut Readout<Details>,
) -> Result<(), Error> {
    let mut left = LeftOut::default();
    each_row(conn, sql, &mut left, |row, _| {
        if !seen.insert(text(row, 0)?) {
            return Ok(());
        }
        let mut at = Vec::with_capacity(15);
        for index in 0..15 {
            at.push(text(row, index)?);
        }
        let or_parts = |whole: &str, parts: &[String], with: &str| {
            if !whole.is_empty() {
                return whole.to_owned();
            }
            let parts: Vec<&str> = (parts.iter())
                .map(String::as_str)
                .filter(|part| !part.is_empty())
                .collect();
            parts.join(with)
        };
        add_address(
            out,
            details([
                ("name", or_parts(&at[1], &at[2..5], " ").as_str()),
                ("organization", &at[5]),
                ("street-address", &or_parts(&at[6], &at[7..9], "\n")),
                ("address-level2", &at[9]),
                ("address-level1", &at[10]),
                ("postal-code", &at[11]),
                ("country", &at[12]),
                ("tel", &at[13]),
                ("email", &at[14]),
            ]),
        );
        Ok(())
    })?;
    out.left.merge(&left);
    Ok(())
}

/// A sealed value, which Chromium keeps in a blob or, in older stores, a text column.
fn sealed(row: &rusqlite::Row<'_>, index: usize) -> rusqlite::Result<Vec<u8>> {
    Ok(match row.get_ref(index)? {
        ValueRef::Null => Vec::new(),
        value => value.as_bytes()?.to_vec(),
    })
}

fn chromium_cards(
    conn: &Connection,
    keys: &dyn Fn() -> Result<ChromiumKeys, Error>,
) -> Result<Readout<SavedCard>, Error> {
    let mut out: Readout<SavedCard> = Readout::default();
    let cols = columns(conn, "credit_cards")?;
    let any = cols.contains("card_number_encrypted")
        && conn.query_row("SELECT EXISTS (SELECT 1 FROM credit_cards)", [], |row| {
            row.get(0)
        })?;
    if any {
        let keys = keys()?;
        let open = |bytes: &[u8]| open_sealed(bytes, &keys, &|b| String::from_utf8(b).ok());
        let code = if columns(conn, "local_stored_cvc")?.contains("value_encrypted") {
            "(SELECT value_encrypted FROM local_stored_cvc c WHERE c.guid = credit_cards.guid)"
        } else {
            "NULL"
        };
        let sql = format!(
            "SELECT card_number_encrypted, name_on_card, CAST(expiration_month AS TEXT),
                    CAST(expiration_year AS TEXT), {code} FROM credit_cards"
        );
        let mut left = LeftOut::default();
        each_row(conn, &sql, &mut left, |row, left| {
            let number = match open(&sealed(row, 0)?) {
                Opened::Value(number) => number,
                Opened::Locked => {
                    left.add("locked_to_browser", 1);
                    return Ok(());
                }
                Opened::Unreadable => {
                    left.add("unreadable", 1);
                    return Ok(());
                }
            };
            let code = match open(&sealed(row, 4)?) {
                Opened::Value(code) => code,
                _ => String::new(),
            };
            let (name, month, year) = (text(row, 1)?, text(row, 2)?, text(row, 3)?);
            match SavedCard::new(&number, &name, &month, &year, &code) {
                Some(card) => out.items.push(card),
                None => left.add("unreadable", 1),
            }
            Ok(())
        })?;
        out.left.merge(&left);
    }
    Ok(out)
}

/// The last four digits of each card kept with the account, all this computer has of it.
fn account_cards(conn: &Connection) -> Result<Readout<String>, Error> {
    let mut out = Readout::default();
    if columns(conn, "masked_credit_cards")?.contains("last_four") {
        let sql = "SELECT last_four FROM masked_credit_cards";
        each_row(conn, sql, &mut out.left, |row, _| {
            out.items.push(text(row, 0)?);
            Ok(())
        })?;
    }
    Ok(out)
}

/// One list of Firefox's `autofill-profiles.json`, without the marks deleted records leave.
fn firefox_list(dir: &Path, list: &str) -> Result<Vec<Value>, Error> {
    let path = dir.join("autofill-profiles.json");
    let bytes = std::fs::read(&path).map_err(|err| io_error(&path, err))?;
    // Not the parser's own words: they could quote the file.
    let mut json: Value = serde_json::from_slice(&bytes)
        .map_err(|_| Error::Format("autofill-profiles.json isn't JSON".to_owned()))?;
    let records = match json.get_mut(list).map(Value::take) {
        Some(Value::Array(records)) => records,
        _ => Vec::new(),
    };
    Ok((records.into_iter())
        .filter(|record| record.get("deleted").and_then(Value::as_bool) != Some(true))
        .collect())
}

/// A record's field as text; a number as its digits.
fn field(record: &Value, name: &str) -> String {
    match record.get(name) {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        _ => String::new(),
    }
}

fn firefox_addresses(dir: &Path) -> Result<Readout<Details>, Error> {
    let mut out = Readout::default();
    for record in firefox_list(dir, "addresses")? {
        // These are Firefox's own names too.
        let mut address = details(
            [
                "name",
                "organization",
                "street-address",
                "address-level2",
                "address-level1",
                "postal-code",
                "country",
                "tel",
                "email",
            ]
            .map(|name| (name, field(&record, name)))
            .iter()
            .map(|(name, value)| (*name, value.as_str())),
        );
        if !address.contains_key("name") {
            let parts = ["given-name", "additional-name", "family-name"].map(|n| field(&record, n));
            let parts: Vec<&str> = (parts.iter().map(String::as_str))
                .filter(|part| !part.is_empty())
                .collect();
            address.extend(details([("name", parts.join(" ").as_str())]));
        }
        add_address(&mut out, address);
    }
    Ok(out)
}

fn firefox_cards(
    dir: &Path,
    keys: &dyn Fn() -> Result<ChromiumKeys, Error>,
) -> Result<Readout<SavedCard>, Error> {
    let mut out = Readout::default();
    let records = firefox_list(dir, "creditCards")?;
    if records.is_empty() {
        return Ok(out);
    }
    let key = keys()?.firefox;
    for record in &records {
        let card = key
            .and_then(|key| open_firefox(&key, &field(record, "cc-number-encrypted")))
            .and_then(|number| {
                let of = |name| field(record, name);
                let (name, month, year) = (of("cc-name"), of("cc-exp-month"), of("cc-exp-year"));
                SavedCard::new(&number, &name, &month, &year, "")
            });
        match card {
            Some(card) => out.items.push(card),
            None => out.left.add("unreadable", 1),
        }
    }
    Ok(out)
}

/// Opens a number sealed by Firefox's `OSKeyStore`: base64 of a 12-byte nonce, then AES-128-GCM.
fn open_firefox(key: &[u8; 16], encoded: &str) -> Option<String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()?;
    let (nonce, sealed) = bytes.split_at_checked(12)?;
    let plain = Aes128Gcm::new(key.into())
        .decrypt(&Nonce::try_from(nonce).ok()?, sealed)
        .ok()?;
    String::from_utf8(plain).ok()
}

/// The cards of a Safari export's `payment_cards` list. Apple leaves out their security codes.
pub(crate) fn safari_cards(list: &[Value]) -> Readout<SavedCard> {
    let mut out = Readout::default();
    for record in list {
        let of = |name| field(record, name);
        match SavedCard::new(
            &of("card_number"),
            &of("cardholder_name"),
            &of("card_expiration_month"),
            &of("card_expiration_year"),
            "",
        ) {
            Some(card) => out.items.push(card),
            None => out.left.add("unreadable", 1),
        }
    }
    out
}
