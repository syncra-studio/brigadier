//! Chromium's open tabs, from the newest whole `Sessions/Session_*` file, and the speed dials Vivaldi
//! and Opera keep among their bookmarks.
//!
//! A session file is a list of small records the browser adds to as it runs, each changing one thing
//! about one tab or window. Playing them in order gives what is open.

use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap};
use std::path::Path;

use serde_json::Value;

use super::{add, window};
use crate::sqlite::io_error;
use crate::{Error, OpenTab, Profile, Readout};

/// The one version of session file that isn't encrypted and says when it is whole.
const PLAIN: i32 = 3;
/// The first id each browser gives a meaning of its own.
const OWN_IDS: u8 = 21;

#[derive(Default)]
struct Tab {
    window: i32,
    index: i32,
    /// Address and title of each page in its back and forward list.
    pages: BTreeMap<i32, (String, String)>,
    selected: i32,
    pinned: bool,
    group: Option<[u8; 16]>,
}

#[derive(Default)]
struct Session {
    tabs: HashMap<i32, Tab>,
    /// Every window in the order it came, with the name the user gave it.
    windows: Vec<(i32, String)>,
    groups: HashMap<[u8; 16], String>,
    /// Opera's workspace of a tab.
    spaces: HashMap<i32, f64>,
    /// What Vivaldi keeps about a tab.
    notes: HashMap<i32, Value>,
}

pub(super) fn read(profile: &Profile) -> Result<Readout<OpenTab>, Error> {
    let mut out = open_tabs(profile)?;
    match speed_dials(&profile.dir, &mut out) {
        Err(Error::NotFound(_)) | Ok(()) => {}
        Err(err) => {
            tracing::warn!("speed dials couldn't be read: {err}");
            out.error.get_or_insert_with(|| "unreadable".to_owned());
        }
    }
    Ok(out)
}

fn open_tabs(profile: &Profile) -> Result<Readout<OpenTab>, Error> {
    let mut out = Readout::default();
    let vivaldi = profile.id.starts_with("vivaldi");
    let mut locked = !session_files(&profile.dir.join("Sessions_Encrypted"))?.is_empty();
    let mut broken = false;
    // The newest has no mark yet while the browser is still writing what it starts with.
    for (_, path) in session_files(&profile.dir.join("Sessions"))? {
        let data = match std::fs::read(&path) {
            Ok(data) => data,
            // The browser drops old ones as it goes.
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => return Err(io_error(&path, err)),
        };
        let version = data.strip_prefix(b"SNSS").and_then(|rest| int(rest, 0));
        if version.is_some_and(|version| version > PLAIN) {
            locked = true;
        } else if let Some(session) = version.and_then(|_| replay(&data[8..], vivaldi)) {
            collect(&session, &workspaces(&profile.dir), &mut out);
            return Ok(out);
        } else {
            broken = true;
        }
    }
    out.error = if locked {
        Some("locked_to_browser".to_owned())
    } else {
        broken.then(|| "unreadable".to_owned())
    };
    Ok(out)
}

/// The session files in `dir`, newest first by the time in their name; none when there is no folder.
fn session_files(dir: &Path) -> Result<Vec<(Reverse<i64>, std::path::PathBuf)>, Error> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(io_error(dir, err)),
    };
    let mut files: Vec<_> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let at = name.strip_prefix("Session_")?.parse().ok()?;
            Some((Reverse(at), entry.path()))
        })
        .collect();
    files.sort();
    Ok(files)
}

/// Plays a file's records, or `None` when it never got to the mark that says it holds everything
/// that was open.
fn replay(mut rest: &[u8], vivaldi: bool) -> Option<Session> {
    let mut session = Session::default();
    let mut whole = false;
    // A last record still being written is cut short: what came before it stands.
    while let Some((size, after)) = rest.split_first_chunk::<2>()
        && let Some((record, next)) = after.split_at_checked(u16::from_le_bytes(*size).into())
        && let Some((&id, data)) = record.split_first()
    {
        rest = next;
        // Opera has moved the mark, and uses its old id for something else.
        if data.is_empty() && matches!(id, 252 | 255) {
            whole = true;
            continue;
        }
        // Vivaldi put two of its own in before the ones Chromium added later.
        let applied = match id {
            21 | 22 if vivaldi => session.note(data),
            23..=250 if vivaldi => session.apply(id - 2, data),
            _ => session.apply(id, data),
        };
        if applied.is_none() && id < OWN_IDS {
            tracing::debug!("a session record of kind {id} is too short");
        }
    }
    whole.then_some(session)
}

impl Session {
    fn tab(&mut self, id: i32) -> &mut Tab {
        self.tabs.entry(id).or_default()
    }

    fn window(&mut self, id: i32) -> &mut String {
        let at = self.windows.iter().position(|(it, _)| *it == id);
        let at = at.unwrap_or_else(|| {
            self.windows.push((id, String::new()));
            self.windows.len() - 1
        });
        &mut self.windows[at].1
    }

    /// Plays one record; `None` when it is shorter than its kind should be.
    fn apply(&mut self, id: u8, data: &[u8]) -> Option<()> {
        let first = int(data, 0)?;
        match id {
            0 => {
                self.window(first);
                self.tab(int(data, 4)?).window = first;
            }
            2 => self.tab(first).index = int(data, 4)?,
            5 => {
                let end = int(data, 4)?;
                self.tab(first).pages.retain(|at, _| *at < end);
            }
            6 => {
                let mut fields = Fields::new(data)?;
                let (tab, index) = (fields.int()?, fields.int()?);
                let page = (fields.text()?, fields.wide_text().unwrap_or_default());
                self.tab(tab).pages.insert(index, page);
            }
            7 => self.tab(first).selected = int(data, 4)?,
            9 => {
                self.window(first);
            }
            11 => self.tab(first).drop_pages(0, int(data, 4)?),
            12 => self.tab(first).pinned = *data.get(4)? != 0,
            16 => {
                self.tabs.remove(&first);
            }
            17 => {
                self.tabs.retain(|_, tab| tab.window != first);
                self.windows.retain(|(window, _)| *window != first);
            }
            24 => self.tab(first).drop_pages(int(data, 4)?, int(data, 8)?),
            25 => {
                let token = data.get(8..24)?.try_into().ok()?;
                self.tab(first).group = (*data.get(24)? != 0).then_some(token);
            }
            27 => {
                let mut fields = Fields::new(data)?;
                let token = fields.take(16)?.try_into().ok()?;
                self.groups.insert(token, fields.wide_text()?);
            }
            31 => {
                let mut fields = Fields::new(data)?;
                let window = fields.int()?;
                let name = fields.text()?;
                // Some keep an id of their own here, which is no name.
                let id =
                    name.len() == 36 && name.bytes().all(|it| it == b'-' || it.is_ascii_hexdigit());
                *self.window(window) = if id { String::new() } else { name };
            }
            33 | 255 => {
                let mut fields = Fields::new(data)?;
                let (tab, name) = (fields.int()?, fields.text()?);
                if name == "workspaces_state"
                    && let Ok(space) = fields.text()?.parse()
                {
                    self.spaces.insert(tab, space);
                }
            }
            _ => {}
        }
        Some(())
    }

    fn note(&mut self, data: &[u8]) -> Option<()> {
        let mut fields = Fields::new(data)?;
        let (id, note) = (fields.int()?, fields.text()?);
        self.notes.insert(id, serde_json::from_str(&note).ok()?);
        Some(())
    }
}

impl Tab {
    /// Takes `count` pages out from `start` on, and closes the gap.
    fn drop_pages(&mut self, start: i32, count: i32) {
        let end = start.saturating_add(count.max(0));
        let moved = |at: i32| at.saturating_sub(end - start);
        self.pages = std::mem::take(&mut self.pages)
            .into_iter()
            .filter(|(at, _)| !(start..end).contains(at))
            .map(|(at, page)| (if at >= end { moved(at) } else { at }, page))
            .collect();
        if self.selected >= end {
            self.selected = moved(self.selected);
        } else if self.selected >= start {
            self.selected = start - 1;
        }
    }

    /// The page it shows, or the nearest one kept.
    fn page(&self) -> Option<&(String, String)> {
        let mut from = self.pages.range(self.selected..);
        from.next()
            .or_else(|| self.pages.last_key_value())
            .map(|(_, page)| page)
    }
}

fn collect(session: &Session, workspaces: &[(f64, String)], out: &mut Readout<OpenTab>) {
    let mut tabs: Vec<(usize, i32, i32, &Tab)> = session
        .tabs
        .iter()
        .filter_map(|(id, tab)| {
            let window = session
                .windows
                .iter()
                .position(|(it, _)| *it == tab.window)?;
            Some((window, tab.index, *id, tab))
        })
        .collect();
    tabs.sort_by_key(|(window, index, id, _)| (*window, *index, *id));
    let note = |id: &i32, key: &str| session.notes.get(id).and_then(|note| note.get(key));
    // A stack's name can be on only some of its tabs.
    let mut stacks = HashMap::new();
    for id in session.notes.keys() {
        if let (Some(stack), Some(name)) = (note(id, "group"), note(id, "fixedGroupTitle"))
            && let (Some(stack), Some(name)) = (stack.as_str(), name.as_str())
        {
            stacks.insert(stack, name);
        }
    }
    let count = session.windows.len();
    for (at, _, id, tab) in tabs {
        // A tab with no page yet, and Vivaldi's web panels, aren't tabs the user sees.
        let Some((url, title)) = tab.page() else {
            continue;
        };
        if note(&id, "panelId").is_some_and(|panel| !panel.is_null()) {
            continue;
        }
        let space = note(&id, "workspaceId").and_then(Value::as_f64);
        let space = space.or_else(|| session.spaces.get(&id).copied());
        let place = workspaces
            .iter()
            .find(|(id, name)| Some(*id) == space && !name.is_empty())
            .map(|(_, name)| name.clone())
            .or_else(|| Some(session.windows[at].1.clone()).filter(|name| !name.is_empty()))
            .unwrap_or_else(|| window(at, count));
        let stack = note(&id, "group").and_then(Value::as_str);
        let group = stack
            .and_then(|stack| stacks.get(stack).copied())
            .or_else(|| Some(session.groups.get(&tab.group?)?.as_str()))
            .unwrap_or_default();
        add(out, title, url, &[&place, group], tab.pinned);
    }
}

/// The names of Vivaldi's and Opera's workspaces by id; without them their tabs just come unnamed.
fn workspaces(dir: &Path) -> Vec<(f64, String)> {
    let prefs: Value = std::fs::read(dir.join("Preferences"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let name = |value: &Value| value.as_str().unwrap_or_default().to_owned();
    if let Some(list) = prefs["vivaldi"]["workspaces"]["list"].as_array() {
        let each = |space: &Value| Some((space["id"].as_f64()?, name(&space["name"])));
        return list.iter().filter_map(each).collect();
    }
    let config = &prefs["ui"]["workspaces"]["config"];
    match &config["names"] {
        Value::Array(names) => (0u32..)
            .zip(names)
            .map(|(at, it)| {
                let id = config["id"].get(at as usize).and_then(Value::as_f64);
                (id.unwrap_or(at.into()), name(it))
            })
            .collect(),
        Value::Object(names) => names
            .iter()
            .filter_map(|(id, it)| Some((id.parse().ok()?, name(it))))
            .collect(),
        _ => Vec::new(),
    }
}

/// Adds the sites on Vivaldi's and Opera's start page as pinned ones.
fn speed_dials(dir: &Path, out: &mut Readout<OpenTab>) -> Result<(), Error> {
    let path = dir.join("Bookmarks");
    let bytes = std::fs::read(&path).map_err(|err| io_error(&path, err))?;
    let json: Value = serde_json::from_slice(&bytes)
        .map_err(|err| Error::Format(format!("Bookmarks JSON: {err}")))?;
    let roots = &json["roots"];
    dials_in(&roots["custom_root"]["speedDial"], true, out);
    for (_, root) in roots
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(key, _)| *key != "trash")
    {
        dials_in(root, false, out);
    }
    Ok(())
}

fn dials_in(folder: &Value, dial: bool, out: &mut Readout<OpenTab>) {
    let meta = &folder["meta_info"];
    let dial = dial || meta["Speeddial"] == "true";
    for node in folder["children"].as_array().into_iter().flatten() {
        let meta = &node["meta_info"];
        // The browser's own adverts, which the user never chose.
        let advert = !meta["Partner"].is_null() || !meta["partner_id"].is_null();
        if node["children"].is_array() {
            dials_in(node, dial, out);
        } else if dial && !advert {
            let text = |key: &str| node[key].as_str().unwrap_or_default();
            add(out, text("name"), text("url"), &[], true);
        }
    }
}

fn int(data: &[u8], at: usize) -> Option<i32> {
    Some(i32::from_le_bytes(data.get(at..at + 4)?.try_into().ok()?))
}

/// The fields of a record that holds text, each padded to four bytes.
struct Fields<'a>(&'a [u8]);

impl<'a> Fields<'a> {
    fn new(data: &'a [u8]) -> Option<Self> {
        data.get(4..).map(Self)
    }

    fn take(&mut self, len: usize) -> Option<&'a [u8]> {
        let taken = self.0.get(..len)?;
        self.0 = self.0.get(len.next_multiple_of(4)..).unwrap_or_default();
        Some(taken)
    }

    fn int(&mut self) -> Option<i32> {
        int(self.take(4)?, 0)
    }

    fn text(&mut self) -> Option<String> {
        let len = usize::try_from(self.int()?).ok()?;
        Some(String::from_utf8_lossy(self.take(len)?).into_owned())
    }

    fn wide_text(&mut self) -> Option<String> {
        let len = usize::try_from(self.int()?).ok()?.checked_mul(2)?;
        let units: Vec<u16> = self
            .take(len)?
            .as_chunks()
            .0
            .iter()
            .map(|unit| u16::from_le_bytes(*unit))
            .collect();
        Some(String::from_utf16_lossy(&units))
    }
}
