//! What a settled turn leaves under its answer: the files it made for the user, its code edits counted,
//! and where its facts came from, read off its rows and its reply. Whether a file is still there, or a
//! site still answers, is the reader's to check (`brigadier::made`): the fold reads only the log.

use super::{Open, Thread};
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;

/// Files made to be opened and read: one of these written in a turn is a result.
const MADE: &[&str] = &[
    "pdf", "doc", "docx", "odt", "rtf", "pages", "epub", "xls", "xlsx", "ods", "numbers", "csv",
    "tsv", "parquet", "ppt", "pptx", "odp", "keynote", "png", "jpg", "jpeg", "gif", "webp", "heic",
    "avif", "tiff", "bmp", "mp4", "mov", "webm", "mp3", "wav", "m4a", "ics", "zip",
];
/// Files a project is written in too: one is a result only when the reply names it.
const NAMED: &[&str] = &["html", "htm", "md", "markdown", "txt", "svg"];
/// The most a turn lists of either.
const MOST: usize = 60;
/// shortcut: a link's title is looked for in the newest rows only; an index if older ones must count.
const BACK: usize = 2000;

fn list(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().into_iter().flatten()
}

/// One of `types`, by its name's ending.
fn is(path: &str, types: &[&str]) -> bool {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    (name.rsplit_once('.')).is_some_and(|(stem, ext)| {
        !stem.is_empty() && types.contains(&ext.to_ascii_lowercase().as_str())
    })
}

/// `out/Q3%20plan.pdf:12` as the file it names.
fn file(word: &str) -> Option<String> {
    let word = word.trim().trim_start_matches("file://");
    let word = word.split_once('#').map_or(word, |(path, _)| path);
    let word = match word.rsplit_once(':') {
        Some((path, line)) if line.bytes().all(|b| b.is_ascii_digit()) => path,
        _ => word,
    };
    if word.contains("://") || !(is(word, MADE) || is(word, NAMED)) {
        return None;
    }
    let (mut out, mut rest) = (vec![], word.as_bytes());
    while let Some((&b, after)) = rest.split_first() {
        let hex = (after.get(..2).filter(|_| b == b'%'))
            .and_then(|h| u8::from_str_radix(std::str::from_utf8(h).ok()?, 16).ok());
        out.push(hex.unwrap_or(b));
        rest = if hex.is_some() { &after[2..] } else { after };
    }
    String::from_utf8(out).ok()
}

fn web(url: &str) -> bool {
    url.starts_with("http://") || url.starts_with("https://")
}

/// An address as one page, however it's written: no scheme, `www.`, place in it or last slash.
fn page(url: &str) -> &str {
    let url = url.split_once("://").map_or(url, |(_, rest)| rest);
    let url = url.strip_prefix("www.").unwrap_or(url);
    url.split('#').next().unwrap_or(url).trim_end_matches('/')
}

/// A server on this computer.
fn local(url: &str) -> bool {
    let host = page(url).split('/').next().unwrap_or("");
    let name = host.rsplit_once(':').map_or(host, |(name, _)| name);
    matches!(name, "localhost" | "127.0.0.1" | "0.0.0.0" | "[::1]") || name.ends_with(".localhost")
}

/// What a reply names, in its order: files, and links with their words.
#[derive(Default)]
struct Named {
    files: Vec<String>,
    /// Of those, the ones it draws in place: `![…](path)`.
    shown: Vec<String>,
    links: Vec<(String, String)>,
}

impl Named {
    fn add(&mut self, target: &str, words: &str) {
        if web(target) {
            self.links.push((target.into(), words.into()));
        } else if let Some(file) = file(target) {
            self.files.push(file);
        }
    }

    /// Plain words: a bare address, or a file's name.
    fn words(&mut self, text: &str) {
        let ends = |c: char| c.is_whitespace() || "<>()\"'`]|“”‘’".contains(c);
        for word in text.split(ends) {
            let word = word.trim_matches(|c| "[*_,;!".contains(c));
            let word = word.trim_end_matches(['.', ':', '?']);
            let at = word.find("https://").or_else(|| word.find("http://"));
            self.add(&word[at.unwrap_or(0)..], "");
        }
        self.spaced(text);
    }

    /// A whole path with spaces in it, up to the first of its words that ends as a file does.
    fn spaced(&mut self, text: &str) {
        for part in text.split(|c| "<>()\"'`]|“”‘’".contains(c)) {
            let starts = part.match_indices('/').map(|(at, _)| at).filter(|&at| {
                let before = part[..at].strip_suffix('~').unwrap_or(&part[..at]);
                before.is_empty() || before.ends_with(char::is_whitespace)
            });
            for at in starts {
                let path = &part[at - part[..at].ends_with('~') as usize..];
                let ends = path.match_indices(' ').map(|(end, _)| end);
                let found = ends.chain([path.len()]).find_map(|end| {
                    let path = path[..end].trim_end_matches(|c| "*_,;!.:?".contains(c));
                    Some((path, file(path)?))
                });
                if let Some((path, file)) = found
                    && path.contains(' ')
                {
                    self.files.push(file);
                }
            }
        }
    }

    fn line(&mut self, mut text: &str) {
        // Markdown's links first: a name or an address in one may hold spaces and brackets.
        while let Some(at) = text.find("](") {
            let (before, target) = (&text[..at], &text[at + 2..]);
            let mut depth = 0;
            let end = target.find(|c| {
                depth += (c == '(') as i32 - (c == ')') as i32;
                depth < 0
            });
            // Shown as code, it's an example of a link: passed over with the rest of its code.
            let code = (before.rfind('`')).filter(|_| before.matches('`').count() % 2 == 1);
            if let Some((open, close)) = code.zip(target.find('`')) {
                self.plain(&before[..open]);
                text = &target[close + 1..];
                continue;
            }
            let Some(end) = end else { break };
            let open = before.rfind('[').unwrap_or(at);
            let words = before.get(open + 1..).unwrap_or("").replace(['`', '*'], "");
            let link = target[..end].trim();
            let link = match link.strip_prefix('<').and_then(|t| t.split_once('>')) {
                Some((link, _)) => link,
                None => link.split(" \"").next().unwrap_or(link),
            };
            self.add(link, words.trim());
            if before[..open].ends_with('!') {
                self.shown.extend(file(link).filter(|_| !web(link)));
            }
            self.plain(&before[..open]);
            text = &target[end + 1..];
        }
        self.plain(text);
    }

    /// Words with no Markdown link; inline code names a file whole, never an address.
    fn plain(&mut self, text: &str) {
        for (i, part) in text.split('`').enumerate() {
            match i % 2 {
                0 => self.words(part),
                _ => self.files.extend(file(part)),
            }
        }
    }

    fn of(text: &str) -> Self {
        let (mut named, mut code) = (Self::default(), false);
        for line in text.lines() {
            let start = line.trim_start();
            if start.starts_with("```") || start.starts_with("~~~") {
                code = !code;
            } else if !code {
                named.line(line);
            }
        }
        named
    }
}

/// `path` as a reply may shorten it: whole, or its last parts.
fn names(path: &str, named: &str) -> bool {
    let named = named.trim_start_matches("./").trim_start_matches("~/");
    path == named || path.strip_suffix(named).is_some_and(|p| p.ends_with('/'))
}

/// Its edits that went through: its own and its subagents', each `{path, change, added, removed}`.
fn edits<'a>(rows: &[&'a Value]) -> Vec<&'a Value> {
    let steps = rows
        .iter()
        .flat_map(|&r| std::iter::once(r).chain(list(&r["log"])));
    steps
        .filter(|r| !matches!(r["progress"].as_str(), Some("failed" | "cancelled")))
        .flat_map(|r| list(&r["changes"]))
        .filter(|c| c["path"].as_str().is_some_and(|p| !p.is_empty()))
        .collect()
}

/// The files it made, and the site its reply gives: those a step wrote are `made`, one only named
/// may be older than the turn, which began at `since`.
fn results(edits: &[&Value], named: &Named, since: u64) -> Vec<Value> {
    let mut out: Vec<Value> = vec![];
    let mut seen = BTreeSet::new();
    for path in edits.iter().filter_map(|c| c["path"].as_str()) {
        let of = || edits.iter().filter(|c| c["path"] == path);
        let gone = of().next_back().is_some_and(|c| c["change"] == "deleted");
        if !seen.insert(path) || gone {
            continue;
        }
        let new = of().any(|c| c["change"] == "added");
        let said = named.files.iter().any(|f| names(path, f));
        if new && is(path, MADE) || said && (new && is(path, NAMED) || is(path, MADE)) {
            out.push(json!({"path": path, "made": true}));
        }
    }
    for path in &named.files {
        // One its steps edited was judged above.
        if !seen.iter().any(|s| names(s, path)) && !out.iter().any(|r| r["path"] == path.as_str()) {
            out.push(json!({"path": path, "since": since}));
        }
    }
    // One the reply draws is still a result, but isn't put under it a second time.
    for result in &mut out {
        let path = result["path"].as_str().unwrap_or("");
        if (named.shown.iter()).any(|s| names(path, s) || names(s, path)) {
            result["shown"] = true.into();
        }
    }
    if let Some((url, _)) = named.links.iter().find(|(url, _)| local(url)) {
        out.push(json!({"url": url}));
    }
    out.truncate(MOST);
    out
}

impl Thread {
    /// Its edits as one line, `scope` what Review opens on: none where the results say it all.
    fn changed(&self, o: &Open, edits: &[&Value], results: &[Value]) -> Option<Value> {
        let files: BTreeSet<&str> = edits.iter().filter_map(|c| c["path"].as_str()).collect();
        if (files.iter()).all(|f| results.iter().any(|r| r["path"] == *f)) {
            return None;
        }
        // No total where one edit's count is unknown.
        let sum = |k: &str| edits.iter().map(|c| c[k].as_u64()).sum::<Option<u64>>();
        let mut turns = (self.starts.iter())
            .filter(|(_, block, ..)| *block == o.id)
            .map(|(id, ..)| id);
        let first = turns.next().unwrap_or(&o.id);
        // One refused before it did anything has no place in the record Review reads.
        let ran = |id: &&String| self.fold.boundaries.iter().any(|b| b.cid == **id);
        let last = turns
            .rfind(ran)
            .map_or(String::new(), |id| format!("/{id}"));
        Some(
            json!({"files": files.len(), "added": sum("added"), "removed": sum("removed"),
            "scope": format!("turn:{first}{last}")}),
        )
    }

    /// The links its reply gives (`cited`), then the pages its steps opened. No CLI says which
    /// sentence a page backs, so none is claimed.
    fn drew_on(&self, rows: &[&Value], named: &Named) -> Vec<Value> {
        let steps = || {
            rows.iter()
                .flat_map(|&r| std::iter::once(r).chain(list(&r["log"])))
        };
        let looked = || steps().filter(|r| r["step"] == "web" && r["progress"] != "failed");
        let links = || (named.links.iter()).filter(|(url, _)| !local(url));
        let opened = looked().flat_map(|r| {
            let input = r["input"].as_str().filter(|url| web(url));
            let pages = list(&r["pages"]).filter(|p| p["opened"] == true);
            input
                .into_iter()
                .chain(pages.filter_map(|p| p["url"].as_str()))
        });
        let opened: Vec<&str> = opened.filter(|url| !local(url)).collect();
        if links().next().is_none() && opened.is_empty() {
            return vec![];
        }
        // What a search or a fetch said of each page; an earlier turn's counts for a link given again.
        let before = || {
            let rows = self.items.iter().rev().take(BACK);
            rows.flat_map(|r| std::iter::once(r).chain(list(&r["log"])))
        };
        let known: Vec<&Value> = before().flat_map(|r| list(&r["pages"])).collect();
        let fetched: BTreeSet<&str> = before()
            .filter(|r| r["step"] == "web" && r["progress"] != "failed")
            .filter_map(|r| r["input"].as_str().filter(|url| web(url)).map(page))
            .collect();
        let of = |url: &str| -> Vec<&Value> {
            let same = |p: &&&Value| p["url"].as_str().is_some_and(|u| page(u) == page(url));
            known.iter().filter(same).copied().collect()
        };
        let online = looked().next().is_some();
        let cited =
            links().filter(|(url, _)| online || fetched.contains(page(url)) || !of(url).is_empty());
        let all = cited
            .map(|(url, words)| (url.as_str(), words.as_str(), true))
            .chain(opened.iter().map(|url| (*url, "", false)));
        let mut seen = BTreeSet::new();
        let mut out = vec![];
        for (url, words, cited) in all {
            if !seen.insert(page(url)) || out.len() == MOST {
                continue;
            }
            let pages = of(url);
            let said = |k: &str| {
                let mut values = pages.iter().filter_map(|p| p[k].as_str());
                values.find(|v| !v.is_empty())
            };
            let mut source = Map::from_iter([("url".into(), url.into())]);
            // A link's own words name it only where nothing else does.
            if let Some(title) = said("title").or(Some(words).filter(|w| !w.is_empty() && !web(w)))
            {
                source.insert("title".into(), title.into());
            }
            if let Some(snippet) = said("snippet") {
                source.insert("snippet".into(), snippet.into());
            }
            if cited {
                source.insert("cited".into(), true.into());
            }
            out.push(Value::Object(source));
        }
        out
    }

    /// The files a step of the subagent at row `at` changed, and the pages it found, for its turn to
    /// count with its own: never a diff or a snippet, as the row is sent again on each step.
    pub(super) fn sub_made(&mut self, at: usize, item: &Value) {
        let row = &mut self.items[at];
        let id = [&row["id"], &item["id"]].map(|v| v.as_str().unwrap_or(""));
        let id = id.join(":");
        let files: Vec<Value> = list(&item["changes"])
            .map(|c| json!({"path": c["path"], "change": c["change"], "added": c["added"], "removed": c["removed"]}))
            .collect();
        let pages: Vec<Value> = list(&item["pages"])
            .map(|p| json!({"url": p["url"], "title": p["title"], "opened": p["opened"]}))
            .collect();
        let mut log = row["log"].as_array_mut().into_iter().flatten();
        let Some(step) = log.find(|s| s["id"] == id.as_str()) else {
            return;
        };
        for (k, found) in [("changes", files), ("pages", pages)] {
            if !found.is_empty() {
                step[k] = found.into();
            }
        }
    }

    /// The replies its agent suggests to the running turn's answer; said again, in place of the first.
    pub(super) fn suggested(&mut self, item: &Value) {
        if self.showing(item)
            && let Some(o) = self.open.as_mut()
        {
            o.answers.suggested = list(&item["replies"]).cloned().collect();
        }
    }

    /// Anything sent, by the user or not, ends the replies suggested before it.
    pub(super) fn unsuggest(&mut self) {
        let held = self.held.values_mut().map(|(o, _)| o);
        for o in (self.open.iter_mut())
            .chain(held)
            .chain(self.ended.iter_mut())
        {
            o.answers.suggested.clear();
            let turn = self.turns[o.at].as_object_mut();
            if turn.is_some_and(|t| t.remove("replies").is_some()) {
                self.changed_turns.insert(o.at);
            }
        }
    }

    /// A settled turn's results, changes and sources, put on it; `last`: its answer's place in `rows`.
    pub(super) fn made(&mut self, o: &Open, rows: &[usize], last: Option<usize>) {
        // Its reply as it reads: a drawing parts it into rows, a step ends it.
        let reply = last.map(|last| {
            let mut parts: Vec<&str> = (rows[..=last].iter().rev().map(|&at| &self.items[at]))
                .take_while(|r| match r["kind"].as_str() {
                    Some("message") => r["role"] == "assistant" && r["commentary"] != true,
                    kind => matches!(kind, Some("drawing" | "a2ui" | "image" | "reasoning")),
                })
                .filter_map(|r| r["text"].as_str().filter(|_| r["kind"] == "message"))
                .collect();
            parts.reverse();
            parts.join("\n")
        });
        let named = Named::of(&reply.unwrap_or_default());
        let rows: Vec<&Value> = rows.iter().map(|&at| &self.items[at]).collect();
        let edits = edits(&rows);
        // Its clock skips the idle gaps between wakes; a file's date doesn't.
        let idle: u64 = o.idle.iter().map(|&(a, b)| b.saturating_sub(a)).sum();
        let results = results(&edits, &named, o.started.saturating_sub(idle));
        let done = self.turns[o.at]["status"] == "done";
        let suggested = o.answers.suggested.clone();
        let fields = [
            ("changes", self.changed(o, &edits, &results)),
            ("sources", Some(self.drew_on(&rows, &named).into())),
            ("results", Some(results.into())),
            ("replies", last.filter(|_| done).map(|_| suggested.into())),
        ];
        let Some(turn) = self.turns[o.at].as_object_mut() else {
            return;
        };
        let mut moved = false;
        for (k, v) in fields {
            let v = v.filter(|v| v.as_array().is_none_or(|a| !a.is_empty()));
            if turn.get(k) != v.as_ref() {
                moved = true;
                match v {
                    Some(v) => turn.insert(k.into(), v),
                    None => turn.remove(k),
                };
            }
        }
        if moved {
            self.changed_turns.insert(o.at);
        }
    }
}
