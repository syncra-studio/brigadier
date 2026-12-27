use std::path::PathBuf;

use serde::{Deserialize, Serialize};

/// The engine family a browser belongs to; it decides the file formats a profile uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Family {
    /// Chrome, Edge, Brave, Arc, Dia, Vivaldi, Opera and other Chromium builds.
    Chromium,
    /// Safari.
    Safari,
    /// Firefox and Gecko-based profiles, and Orion and DuckDuckGo: all are read straight from their
    /// folder, without a key.
    Firefox,
}

/// One browser profile found on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Profile {
    /// Stable id, `<browser key>/<profile dir name>`, e.g. `dia/Default` or `safari/default`, so
    /// the app can remember which profile a user picked across launches.
    pub id: String,
    /// The browser's display name, e.g. "Google Chrome".
    pub browser: String,
    /// The profile's display name, e.g. "Person 1" or "default-release".
    pub name: String,
    /// The engine family, which decides how the files are read.
    pub family: Family,
    /// The profile directory.
    pub dir: PathBuf,
    /// The browser's app (a bundle on macOS, an executable or launcher elsewhere) when known;
    /// [`crate::running`] uses it to tell whether it is open.
    pub app_path: Option<PathBuf>,
    /// Chromium on macOS only: the Keychain service holding the cookie encryption password.
    pub keychain_service: Option<String>,
    /// Chromium on macOS only: the Keychain account of that password.
    pub keychain_account: Option<String>,
    /// Chromium only: the browser's `Local State`, which on Windows holds its sealed master key.
    pub local_state: Option<PathBuf>,
    /// Chromium on Linux only: the `application` attribute of its keyring password.
    pub linux_secret_application: Option<String>,
    /// Whether the profile has a cookie store.
    pub has_cookies: bool,
    /// Whether the profile has a history database.
    pub has_history: bool,
    /// Whether the profile has a bookmarks store.
    #[serde(default)]
    pub has_bookmarks: bool,
    /// Whether the profile has a saved passwords store.
    #[serde(default)]
    pub has_passwords: bool,
    /// False when the cookie or history files exist but can't be opened, which for Safari means
    /// Brigadier lacks Full Disk Access.
    pub readable: bool,
    /// The profile the browser itself opens by default, so the app can preselect it.
    pub is_default: bool,
    /// When the profile was last active (Unix milliseconds), if known.
    #[serde(default)]
    pub last_used_ms: Option<i64>,
}

/// Rows or values left out, counted by a short snake_case reason the UI has the words for. It
/// serializes as the `[{why, count}]` an import reports.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct LeftOut(pub Vec<Left>);

/// How many were left out for one reason.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Left {
    pub why: String,
    pub count: usize,
}

impl LeftOut {
    /// Counts `count` more left out because of `why`; none adds no reason.
    pub fn add(&mut self, why: &str, count: usize) {
        if count == 0 {
            return;
        }
        match self.0.iter_mut().find(|left| left.why == why) {
            Some(left) => left.count += count,
            None => self.0.push(Left {
                why: why.to_owned(),
                count,
            }),
        }
    }

    /// Adds every count of `other`.
    pub fn merge(&mut self, other: &Self) {
        for left in &other.0 {
            self.add(&left.why, left.count);
        }
    }

    pub fn total(&self) -> usize {
        self.0.iter().map(|left| left.count).sum()
    }
}

/// What was read of one kind from one profile or file, and what was left out. It reads as a slice of
/// its items. `error` is why one of the profile's stores couldn't be read at all while another
/// could, so how many it holds isn't known.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Readout<T> {
    pub items: Vec<T>,
    pub left: LeftOut,
    pub error: Option<String>,
}

impl<T> Default for Readout<T> {
    fn default() -> Self {
        Self::from(Vec::new())
    }
}

impl<T> From<Vec<T>> for Readout<T> {
    fn from(items: Vec<T>) -> Self {
        Self {
            items,
            left: LeftOut::default(),
            error: None,
        }
    }
}

impl<T> std::ops::Deref for Readout<T> {
    type Target = [T];

    fn deref(&self) -> &[T] {
        &self.items
    }
}

/// What came of copying a profile's site storage, counted in databases: one for every site's Local
/// Storage together, and one per site's IndexedDB.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SiteStorage {
    pub copied: usize,
    pub left: LeftOut,
}

/// One browsing history entry read from a browser profile or Safari export.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub url: String,
    pub title: String,
    pub visit_count: u32,
    /// How many of those visits were typed into the address bar; 0 where the source doesn't say.
    #[serde(default)]
    pub typed_count: u32,
    pub last_visit_ms: i64,
}

/// One bookmark read from a browser profile or Safari export.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    pub title: String,
    pub url: String,
    pub folder: String,
    pub added_ms: Option<i64>,
}

/// One tab a browser has open, or a site pinned in it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OpenTab {
    /// Empty where the browser didn't keep one.
    pub title: String,
    pub url: String,
    /// Its window, workspace, group and folders by name, joined like a bookmark's; empty when none
    /// has one.
    pub folder: String,
    /// A pinned tab, a favourite or a speed dial.
    pub pinned: bool,
}

/// What a site asks to use.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SiteDevice {
    Camera,
    Microphone,
    Location,
}

/// One lasting answer the user gave a site.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SitePermission {
    /// The exact sites it is for: one, or a host and its `www.` where the browser answers both alike.
    pub origins: Vec<String>,
    pub device: SiteDevice,
    /// Else it is blocked.
    pub allow: bool,
}

/// Where a search goes in a [`SearchEngine`]'s address.
pub const SEARCH_TERMS: &str = "{searchTerms}";

/// A site the address bar can search.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchEngine {
    pub name: String,
    /// With one or more [`SEARCH_TERMS`]; empty for one the browser came with and keeps only the name of.
    pub url: String,
    /// The words that, typed first, search with it.
    pub shortcuts: Vec<String>,
    /// The browser came with it.
    pub built_in: bool,
    /// The browser searches with it.
    pub chosen: bool,
}

/// One saved website login decrypted from a browser or parsed from an export.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedLogin {
    /// The page or site it belongs to, with its port when it isn't the scheme's own.
    pub origin: String,
    pub action_url: String,
    pub username: String,
    pub password: String,
    /// Free-text notes from a password manager export; empty when none.
    #[serde(default)]
    pub notes: String,
    /// A TOTP secret: an `otpauth://totp/...` URI or a bare base32 key; empty when none.
    #[serde(default)]
    pub otpauth: String,
    /// When the password was last changed (Unix milliseconds), if known.
    #[serde(default)]
    pub changed_ms: Option<i64>,
}

impl std::fmt::Debug for SavedLogin {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SavedLogin")
            .field("origin", &self.origin)
            .field("username", &self.username)
            .field("password", &"<redacted>")
            .finish()
    }
}

/// Passwords read from one profile, and what was left out.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Passwords {
    pub logins: Vec<SavedLogin>,
    pub left: LeftOut,
    /// Why one of the profile's password stores couldn't be read at all while another could, so
    /// how many it holds isn't known.
    pub error: Option<String>,
}

/// Browsing data parsed from a Safari `Export Browsing Data to File…` ZIP archive.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SafariArchive {
    pub history: Readout<HistoryEntry>,
    pub bookmarks: Readout<Bookmark>,
    pub logins: Readout<SavedLogin>,
    pub cards: Readout<crate::SavedCard>,
}

/// A cookie as a browser stored it, in the shape WebKit needs to set it again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cookie {
    /// The cookie's name.
    pub name: String,
    /// The cookie's value, decrypted.
    pub value: String,
    /// `.example.com` for a domain cookie, `example.com` for a host-only one.
    pub domain: String,
    /// True when the cookie is sent only to the exact host that set it.
    pub host_only: bool,
    /// The cookie's path.
    pub path: String,
    /// Expiry in Unix seconds; `None` for a session cookie.
    pub expires_unix: Option<i64>,
    /// Sent only over HTTPS.
    pub secure: bool,
    /// Hidden from page scripts.
    pub http_only: bool,
    /// The SameSite attribute; `None` when the browser recorded it as unspecified.
    pub same_site: Option<SameSite>,
    /// The browser recorded that plain http set it, which a store binding cookies to their scheme
    /// has to know; false when it recorded https or nothing.
    #[serde(default)]
    pub source_insecure: bool,
}

/// A cookie's SameSite attribute.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum SameSite {
    /// Sent on cross-site requests too.
    None,
    /// Sent on top-level cross-site navigations only.
    Lax,
    /// Never sent cross-site.
    Strict,
}

/// The cookies read from one profile, plus counts of the ones left out and why, so the app
/// can tell the user what didn't come across.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cookies {
    /// The cookies to import.
    pub cookies: Vec<Cookie>,
    /// Skipped because they had already expired.
    pub expired: usize,
    /// Skipped because they were partitioned (per top-level site) in a form no target can keep.
    /// Chromium's are in `partitioned_cookies` instead, and never counted here.
    pub partitioned: usize,
    /// Skipped because they could not be decrypted, failed their integrity check or were
    /// malformed.
    pub unreadable: usize,
    /// Chromium's partitioned cookies that could be opened, which a Chromium target can keep as
    /// they were. No other count here includes them.
    pub partitioned_cookies: Vec<PartitionedCookie>,
    /// Skipped for a reason without a count of its own above.
    #[serde(default)]
    pub left: LeftOut,
}

impl Cookies {
    /// Everything skipped, by reason. With `cookies` and `partitioned_cookies` it adds up to every
    /// cookie the profile has.
    pub fn left_out(&self) -> LeftOut {
        let mut left = self.left.clone();
        left.add("expired", self.expired);
        left.add("partitioned", self.partitioned);
        left.add("unreadable", self.unreadable);
        left
    }
}

/// A cookie kept per top-level site (CHIPS), with what makes up its partition in Chromium.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PartitionedCookie {
    pub cookie: Cookie,
    /// The top-level site it belongs to.
    pub top_frame_site_key: String,
    /// The other half of Chromium's partition key.
    pub has_cross_site_ancestor: bool,
}

/// Why a browser's cookie key couldn't be fetched, on any OS.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SecretError {
    /// The store holding the key is locked, and the user can unlock it and try again (Linux).
    Locked,
    /// The store refused: the user declined (macOS), or the key is sealed for another user
    /// (Windows).
    Denied,
    /// The store has no key for this browser.
    NotFound,
    /// This machine has no store to ask (Linux with no keyring or no session bus).
    NoStore,
    /// Any other failure, with its message.
    Other(String),
}

impl std::fmt::Display for SecretError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Locked => f.write_str("the store holding it is locked"),
            Self::Denied => f.write_str("access denied"),
            Self::NotFound => f.write_str("key not found"),
            Self::NoStore => f.write_str("no key store on this machine"),
            Self::Other(message) => f.write_str(message),
        }
    }
}

impl From<KeychainError> for SecretError {
    fn from(err: KeychainError) -> Self {
        match err {
            KeychainError::Denied => Self::Denied,
            KeychainError::NotFound => Self::NotFound,
            KeychainError::Other(message) => Self::Other(message),
        }
    }
}

/// Why the Keychain refused to hand over a browser's password.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KeychainError {
    /// The user declined the prompt, or access is not allowed right now.
    Denied,
    /// No such Keychain item.
    NotFound,
    /// Any other Keychain failure, with its message.
    Other(String),
}

impl std::fmt::Display for KeychainError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Denied => f.write_str("access denied"),
            Self::NotFound => f.write_str("item not found"),
            Self::Other(message) => f.write_str(message),
        }
    }
}

/// What can go wrong reading a profile.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// The file is missing.
    #[error("not found: {}", .0.display())]
    NotFound(PathBuf),
    /// The OS refused to open the file (EPERM/EACCES); for Safari on macOS this means Brigadier
    /// needs Full Disk Access.
    #[error("permission denied: {}", .0.display())]
    PermissionDenied(PathBuf),
    /// The file is busy or locked, usually because the browser is still running (on Windows,
    /// Chromium holds its files shut to others while it runs).
    #[error("database is locked: {}", .0.display())]
    Locked(PathBuf),
    /// Any other SQLite failure.
    #[error("sqlite: {0}")]
    Sqlite(#[from] rusqlite::Error),
    /// Any other I/O failure.
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    /// [`crate::chromium_password`] only: the Keychain refused or had no such password.
    #[error("keychain: {0}")]
    Keychain(KeychainError),
    /// [`crate::chromium_keys`] on any OS: the browser's cookie key couldn't be fetched.
    #[error("cookie key: {0}")]
    Secret(SecretError),
    /// Not one cookie with a value could be decrypted, though the profile has some that needed it.
    /// Carries what was counted; its [`Cookies::left_out`] says `locked_to_browser` for the ones no
    /// other app can open (Windows `v20`).
    #[error("none of its cookies could be decrypted")]
    Undecryptable(Box<Cookies>),
    /// Firefox's saved passwords are locked with a primary password the user set.
    #[error("the saved passwords are locked with a primary password")]
    PrimaryPassword,
    /// The file is not in the shape this crate understands.
    #[error("unexpected format: {0}")]
    Format(String),
    /// This browser keeps this data where no other app can read it (Safari's passwords).
    #[error("not readable by other apps: {0}")]
    NotReadable(&'static str),
    /// A folder isn't one a Chromium target can use as a profile.
    #[error("not a usable profile folder: {}", .0.display())]
    BadTarget(PathBuf),
}
