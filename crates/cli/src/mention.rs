//! The `@` menu's search, as the old app's: with nothing typed, its sections (Workers, Notes, Message
//! directly, Files, the top folders, the newest chats, the session's browser tabs); typed, the same sections in the same
//! order, each its best matches. Rust searches; the UI only marks the matched letters. Each reply echoes its
//! query, so an older one drops [D71, D127, D2010, D2021]. The composer that steps into a section asks for it in
//! two parts, so a slow listing of files never holds back the rest.

use brigadier_core::git::{self, Checkout, Target, files};
use brigadier_core::message::is_image;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, atomic::AtomicBool};
use std::time::{Duration, Instant};

mod parts;

/// Each section's rows, as the old app's.
const SECTION_ROWS: usize = 5;
/// A section's matches as (rank, tie, row), best first: `files::rank`'s, a path's own from 3 up.
type Found = Vec<(u8, usize, Value)>;

/// `{owner: "@home" | id, tabs?, project?, q}`, `tabs` the Home draft whose tabs these are → `{ok, query, groups}`.
/// With `part`, "paths" (files and folders) or "rest", each group says its `id`, how many rows match (`total`)
/// and how many it holds (`of`), each row its `rank`; "rest" with nothing typed also says what is `likely`.
pub fn run(data: &Path, rows: &BTreeMap<String, Value>, req: &Value) -> Value {
    let (owner, q) = (
        req["owner"].as_str().unwrap_or(""),
        req["q"].as_str().unwrap_or(""),
    );
    let part = req["part"].as_str();
    let target = match req["project"].as_str() {
        Some(p) => Target::Project(p),
        None => Target::Session(owner),
    };
    // A chat with no project has no checkout: its files are none, its chats still there.
    let listed = (part != Some("rest"))
        .then(|| cached_entries(&git::checkout(data, &target).ok()?))
        .flatten()
        .unwrap_or_default();
    let query = q.to_lowercase();
    let found = files::matching(&listed, &query);
    if part == Some("paths") {
        return parts::paths(q, &listed, &found);
    }
    let mut chats: Vec<&Value> = (rows.values())
        .filter(|r| r["id"] != owner && matches!(r["archived"], Value::Null | Value::Bool(false)))
        // No worker is a chat: its own are under Workers, others' none, as the old app's workers weren't conversations.
        .filter(|r| r["worker"].is_null() && in_sidebar(r))
        .collect();
    chats.sort_by_key(|r| std::cmp::Reverse(r["touched"].as_u64().unwrap_or(0)));
    // The owner's own workers, oldest first, a reviewer under the one it reviews; the ones still on hand can take a message directly.
    let mut workers: Vec<&Value> = (rows.values())
        .filter(|r| r["worker"]["parent"] == owner && r["worker"]["reviews"].is_null())
        .collect();
    workers.sort_by_key(|r| r["worker"]["started"].as_u64().unwrap_or(0));
    let worker = |r: &Value| {
        let word = r["worker"]["word"].as_str().unwrap_or("").to_lowercase();
        json!({"id": r["id"], "type": "worker", "label": title(r), "hint": word})
    };
    let direct = |r: &Value| json!({"id": r["id"], "type": "direct", "label": title(r)});
    // The session's browser tabs, which a message can hand to its agent [D775]: by title once its page has one, else by address.
    let bare = |t: &&str| brigadier_core::check_id(t.strip_prefix("@home:").unwrap_or(t)).is_ok();
    let shown = (req["tabs"].as_str().filter(bare)).unwrap_or(owner);
    let tabs: Vec<Value> = (crate::tabs::browser(data, shown).into_iter())
        .filter(|t| t.driver.as_deref().is_none_or(|d| d == owner))
        .map(|t| {
            let shown = (t.url.split_once("://")).map_or(t.url.as_str(), |(_, rest)| rest);
            let label: String = shown.trim_end_matches('/').chars().take(80).collect();
            // Sending the mention hands the tab over: said before it's picked.
            let hint = (t.driver).map_or("Gives Brigadier the tab", |_| "Brigadier has it");
            let detail = t.title.is_some().then(|| label.clone());
            json!({"id": t.id, "type": "tab", "name": t.title, "label": label, "detail": detail, "hint": hint})
        })
        .collect();
    // The project's notes, which a message can hand to its agent whole [D913].
    // A phone's: none while a link is in the folder, as its own notes column (`own_notes`) [D118].
    let project_args: Vec<String> = req["project"]
        .as_str()
        .map(|p| vec!["--project".into(), p.into()])
        .unwrap_or_default();
    let notes = (req["phone"] != true || crate::own_notes(data, owner, &project_args).is_some())
        .then(|| crate::attach::note::listed(data, owner, req["project"].as_str()).ok())
        .flatten()
        .unwrap_or_default();
    // Only live workers while nothing is typed; a finished one is found by its name.
    let live: Vec<&Value> = (workers.iter().copied()).filter(|r| !ended(r)).collect();
    if part.is_some() {
        return parts::rest(data, q, &workers, &chats, &notes, &tabs);
    }
    let groups = if q.is_empty() {
        let top = found
            .iter()
            .filter(|f| f.2 && !f.1.contains('/'))
            .take(SECTION_ROWS);
        json!([
            {"title": "Workers", "items": live.iter().map(|r| worker(r)).collect::<Vec<_>>()},
            {"title": "Notes", "items": notes.iter().take(SECTION_ROWS).map(note).collect::<Vec<_>>()},
            {"title": "Message directly", "items": live.iter().map(|r| direct(r)).collect::<Vec<_>>()},
            {"title": "Files", "items": [], "note": "Type to search for files"},
            {"title": "Folders", "items": top.map(path).collect::<Vec<_>>()},
            {"title": "Chats", "items": chats.iter().take(SECTION_ROWS).map(|r| chat(r)).collect::<Vec<_>>()},
            {"title": "Tabs", "items": tabs.iter().take(SECTION_ROWS).collect::<Vec<_>>()},
        ])
    } else {
        // Workers by the shortest name, chats the newest first.
        let named = |r: &&&Value| Some((files::rank(&title(r), &query)?, title(r).len()));
        let by_name = |row: &dyn Fn(&Value) -> Value, all: bool| -> Found {
            (workers.iter().filter(|r| all || !ended(r)))
                .filter_map(|r| named(&r).map(|(rank, len)| (rank, len, row(r))))
                .collect()
        };
        let paths = |folder: bool| -> Found {
            (found.iter().filter(|f| f.2 == folder).take(SECTION_ROWS))
                .map(|f| (f.0, f.1.len(), path(f)))
                .collect()
        };
        let labelled = |row: Value| Some((name_rank(&row, &query)?, 0, row));
        let noted = |n: &Value| Some((note_rank(n, &query)?, 0, note(n)));
        let mut sections: Vec<(&str, Found)> = vec![
            ("Workers", by_name(&worker, true)),
            ("Notes", notes.iter().filter_map(noted).collect()),
            ("Message directly", by_name(&direct, false)),
            ("Files", paths(false)),
            ("Folders", paths(true)),
            (
                "Chats",
                chats.iter().filter_map(|r| labelled(chat(r))).collect(),
            ),
            ("Tabs", tabs.into_iter().filter_map(labelled).collect()),
        ];
        // Letters only in order (a name's rank 2, a path's 5) are no match while a name holds the query as typed.
        let loose = !sections.iter().flat_map(|s| &s.1).any(|row| row.0 < 2);
        for (_, rows) in &mut sections {
            rows.retain(|row| loose || row.0 % 3 < 2);
            rows.sort_by_key(|row| (row.0, row.1));
            rows.truncate(SECTION_ROWS);
        }
        sections.retain(|s| !s.1.is_empty());
        // A name typed whole brings its section first, as the `/` menu's: Enter picks it.
        let whole = |row: &Value| {
            let name = row["name"].as_str().or(row["label"].as_str());
            name.is_some_and(|name| name.to_lowercase() == query)
        };
        sections.sort_by_key(|s| !s.1.iter().any(|row| whole(&row.2)));
        (sections.into_iter())
            .map(|(title, rows)| {
                let items: Vec<Value> = rows.into_iter().map(|(.., row)| row).collect();
                json!({"title": title, "items": items})
            })
            .collect()
    };
    json!({"ok": true, "query": q, "groups": groups})
}

/// Whether the sidebar shows it, as `listedIn` (rows.ts) says for a space: a note's chat is in its note, and a
/// schedule's run is its schedule's unless it's pinned, in a folder or waiting in its project.
fn in_sidebar(r: &Value) -> bool {
    r["noteChat"] != true
        && (!r["pinned"].is_null()
            || (r["scheduling"] != true
                && (r["schedule"].is_null()
                    || !r["within"].is_null()
                    || (!r["project"].is_null() && r["mark"] == "needs"))))
}

fn chat(r: &Value) -> Value {
    let title = r["title"]
        .as_str()
        .filter(|t| !t.is_empty())
        .unwrap_or("New chat");
    json!({"id": r["id"], "type": "chat", "label": title, "at": r["touched"]})
}

/// A worker's name.
fn title(r: &Value) -> String {
    r["title"].as_str().unwrap_or("a worker").to_string()
}

fn ended(r: &Value) -> bool {
    let kind = r["worker"]["kind"].as_str().unwrap_or("");
    matches!(
        kind,
        "failed" | "stopped" | "merged" | "doneNotMerged" | "done"
    )
}

fn note(n: &Value) -> Value {
    json!({"id": n["id"], "type": "note", "name": n["title"], "label": crate::attach::note::shown_name(n), "at": n["at"]})
}

/// A checkout path's row: its name, its folder in grey after it.
fn path((_, p, folder): &(u8, String, bool)) -> Value {
    let (detail, name) = p
        .rsplit_once('/')
        .map_or((None, p.as_str()), |(d, n)| (Some(d), n));
    json!({"id": p, "type": if *folder { "folder" } else { "file" }, "label": p, "name": name, "detail": detail})
}

/// How a row holds `query`, in its name or its label: a tab by its title or its address.
fn name_rank(row: &Value, query: &str) -> Option<u8> {
    let names = [&row["name"], &row["label"]].into_iter();
    names.filter_map(|n| files::rank(n.as_str()?, query)).min()
}

/// How a note holds `query`. Past what its row shows, a long name is found too: a given one as any
/// name, a paragraph by its words only, as nearly any letters are in one in order.
fn note_rank(n: &Value, query: &str) -> Option<u8> {
    let of = |v: &str| files::rank(v, query);
    let ranks = [
        of(&crate::attach::note::shown_name(n)),
        n["name"].as_str().and_then(of),
        (n["whole"].as_str().and_then(of)).filter(|r| *r < 2),
    ];
    ranks.into_iter().flatten().min()
}

const LIST_TTL: Duration = Duration::from_secs(2);

fn cached_entries(checkout: &Checkout) -> Option<Arc<Vec<(u8, String, bool)>>> {
    type Cache = HashMap<PathBuf, (Instant, Arc<Vec<(u8, String, bool)>>)>;
    static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let now = Instant::now();
    if let Ok(map) = cache.lock()
        && let Some((at, entries)) = map.get(&checkout.root)
        && now.duration_since(*at) < LIST_TTL
    {
        return Some(entries.clone());
    }
    let entries = Arc::new(files::entries(checkout, &AtomicBool::new(false)).ok()?);
    if let Ok(mut map) = cache.lock() {
        if map.len() >= 16 {
            map.retain(|_, (at, _)| now.duration_since(*at) < LIST_TTL);
            if map.len() >= 16 {
                map.clear();
            }
        }
        map.insert(checkout.root.clone(), (Instant::now(), entries.clone()));
    }
    Some(entries)
}

/// `{owner, paths}` → `{ok, found: {asked: {path, folder}}}`: which of an answer's path-like words
/// name a file or folder of the session's checkout, so the answer draws it as the composer's chip
/// [D251]. A path under the checkout's root counts as the relative one; a bare file name, when
/// exactly one file has it. A whole path elsewhere that exists (`/Users/me/Downloads/a.png`, `~/a.png`)
/// counts too, as `outside` [D290]; each hit says where it is on disk (`at`) and whether it's an image.
pub fn paths(data: &Path, req: &Value) -> Value {
    if req["paths"].as_array().is_none_or(Vec::is_empty) {
        return json!({"ok": true, "found": {}});
    }
    let target = Target::Session(req["owner"].as_str().unwrap_or(""));
    // Where a tab of the file reads it: a plain folder too, a no-project worker's edit folder [C70].
    let checkout = git::files_of(data, &target).ok();
    let listed = checkout.as_ref().and_then(cached_entries);
    paths_in(
        data,
        req,
        checkout.as_ref(),
        listed.as_deref().map(Vec::as_slice),
        false,
    )
}

// Compare disk paths to Git's names with the same separators. Keep the original word as the reply key.
pub(crate) fn slashes(path: String) -> String {
    if cfg!(windows) {
        path.replace('\\', "/")
    } else {
        path
    }
}

/// `paths` over `listed`, the checkout's listing (none: a plain folder's). A phone's (`phone`) says
/// too whether `review-file` reads that same file, or for an image the reply's viewer (`opens`);
/// `only` answers from `listed` alone, reading no path of ours (no caller asks it since every phone
/// has `paths`, D55) [D81, D115].
pub fn paths_in(
    data: &Path,
    req: &Value,
    checkout: Option<&Checkout>,
    listed: Option<&[(u8, String, bool)]>,
    only: bool,
) -> Value {
    let target = Target::Session(req["owner"].as_str().unwrap_or(""));
    let phone = req["phone"] == true;
    let opens = phone
        && checkout
            .is_some_and(|c| git::checkout(data, &target).is_ok_and(|own| own.root == c.root));
    // A plain folder has no listing: a path in it counts when it's there [D388]. So does one a checkout's listing
    // leaves out, a file Git ignores (`dist/chart.png`): agents save pictures there.
    let plain = checkout.filter(|_| !only);
    let all = listed.unwrap_or_default();
    let root = checkout.map_or_else(String::new, |c| {
        slashes(c.root.join("").display().to_string())
    });
    let home = std::env::home_dir()
        .unwrap_or_default()
        .display()
        .to_string();
    // An SVG is a picture to the Mac's page, which draws it locked; a phone's viewer takes only what agents do.
    let shown = |p: &Path| is_image(p) || (!phone && crate::attach::svg(p));
    let mut found = serde_json::Map::new();
    for asked in (req["paths"].as_array().into_iter().flatten()).filter_map(Value::as_str) {
        let whole = slashes(asked.to_string());
        // Never probe a network share or a Windows device path from an answer.
        if cfg!(windows) && whole.starts_with("//") {
            continue;
        }
        let whole = whole
            .strip_prefix("~/")
            .map(|rest| slashes(format!("{home}/{rest}")))
            .unwrap_or(whole);
        // `../a.png` and `sub/./a.png` are from the checkout's root, as the agent's own folder: outside it, a path
        // like any other.
        let up =
            (whole.trim_start_matches("./").split('/')).any(|part| part == ".." || part == ".");
        // `a.txt/` and `a.txt/.` name no file.
        let folder_only = ["/", "/.", "/.."].iter().any(|end| whole.ends_with(end));
        let whole = match up && !Path::new(&whole).has_root() && !root.is_empty() {
            true => format!("{root}{whole}"),
            false => whole,
        };
        let path = Path::new(&whole);
        let rooted = path.has_root();
        if only && rooted {
            continue;
        }
        // Under the root as it is, its folder's links followed (`/tmp/a` is in `/private/tmp/`); its
        // own name kept, so a tracked link isn't taken for its target.
        let real = (path.parent().zip(path.file_name()))
            .filter(|_| rooted)
            .and_then(|(up, name)| Some(brigadier_frames::canonical(up).ok()?.join(name)))
            // `sub/..` has no name of its own: the folder it reads as.
            .or_else(|| {
                if up && rooted {
                    brigadier_frames::canonical(path).ok()
                } else {
                    None
                }
            })
            .map_or_else(|| whole.clone(), |p| slashes(p.display().to_string()));
        // Its `..` as the disk reads them, a link on the way followed first.
        if rooted && (root.is_empty() || !real.starts_with(&root)) {
            let whole = if up || cfg!(windows) { &real } else { &whole };
            if let Some(meta) = std::fs::metadata(whole)
                .ok()
                .filter(|m| m.is_dir() || !folder_only)
            {
                let image = !meta.is_dir() && shown(Path::new(whole));
                found.insert(asked.into(), json!({"path": whole, "at": whole, "folder": meta.is_dir(), "image": image, "outside": true}));
            }
            continue;
        }
        // `./a.txt` is `a.txt`.
        let want = real
            .strip_prefix(&root)
            .unwrap_or(&real)
            .trim_start_matches("./")
            .trim_end_matches('/');
        let mut named = all
            .iter()
            .filter(|f| !f.2 && f.1.rsplit('/').next() == Some(want));
        // A bare name only: `./a.txt` and `/root/a.txt` name the root's, never another folder's; nor does a name
        // the root holds unlisted (an ignored `output.png`) mean another folder's.
        let alone = (named.next())
            .filter(|_| named.next().is_none() && !whole.contains('/'))
            .filter(|_| only || !Path::new(&format!("{root}{want}")).exists());
        let there = || {
            let at = git::inside(plain?, want).ok()?;
            // Only a file or folder: a pipe's read would never end.
            let meta = std::fs::metadata(at)
                .ok()
                .filter(|m| m.is_file() || m.is_dir())?;
            Some((want.to_string(), meta.is_dir()))
        };
        let hit = (all.iter().find(|f| f.1 == want).or(alone))
            .map(|(_, path, folder)| (path.clone(), *folder))
            .or_else(there)
            // As the disk has it now: a tracked file since deleted is no link, a tracked link to a folder is one.
            .and_then(|(path, folder)| {
                let at = format!("{root}{path}");
                let folder = folder || (!only && std::fs::metadata(&at).is_ok_and(|m| m.is_dir()));
                (only || std::fs::symlink_metadata(&at).is_ok()).then_some((path, folder))
            })
            .filter(|(_, folder)| *folder || !folder_only);
        if let Some((path, folder)) = hit {
            let at = format!("{root}{path}");
            let image = !folder && shown(Path::new(&path));
            let mut hit = json!({"path": path, "at": at, "folder": folder, "image": image});
            if phone {
                // An image opens in the reply's viewer, `attach … view`, which reads the folder this lookup did [D140].
                hit["opens"] = (opens || image).into();
            } else if checkout.is_some_and(|c| git::inside(c, &path).is_err()) {
                // A tracked link that leads out of the checkout: no tab reads it, so it shows in Finder.
                hit["outside"] = true.into();
            }
            found.insert(asked.into(), hit);
        }
    }
    json!({"ok": true, "found": found})
}

// Its one test links files as Unix does: elsewhere the module would hold only an unused import.
#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn dots_after_a_link_read_as_the_disk_and_a_dotted_name_is_the_roots_own() {
        let top = std::env::temp_dir().join(format!("brigadier-paths-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&top);
        for dir in ["far/child", "root/nested", "root/sub"] {
            std::fs::create_dir_all(top.join(dir)).unwrap();
        }
        for file in [
            "far/wrong.png",
            "root/wrong.png",
            "root/nested/ghost.txt",
            "root/a.txt",
            "outside.png",
            "root/output.png",
            "root/nested/output.png",
        ] {
            std::fs::write(top.join(file), "").unwrap();
        }
        std::os::unix::fs::symlink("../far/child", top.join("root/jump")).unwrap();
        std::os::unix::fs::symlink("sub", top.join("root/link-sub")).unwrap();
        let top = brigadier_frames::canonical(&top).unwrap();
        let checkout = Checkout {
            root: top.join("root"),
            git_dir: top.join("root/.git"),
            worktree: false,
        };
        let listed = [
            "wrong.png",
            "nested/ghost.txt",
            "a.txt",
            "removed.png",
            "nested/output.png",
            "link-sub",
        ]
        .map(|f| (0, f.to_string(), false));
        let root = top.join("root").display().to_string();
        let asked = [
            "jump/../wrong.png",
            "./ghost.txt",
            "ghost.txt",
            "sub/../a.txt",
            "../outside.png",
            "nested/./ghost.txt",
            "sub/..",
            "a.txt/",
            "a.txt/.",
            "removed.png",
            "output.png",
            "link-sub",
            "link-sub/",
            "a.txt",
        ];
        let req = json!({"owner": "", "paths": asked.into_iter().chain([&*format!("{root}/ghost.txt")]).collect::<Vec<_>>()});
        let found = &paths_in(&top, &req, Some(&checkout), Some(&listed), false)["found"];
        assert_eq!(
            found["jump/../wrong.png"]["at"],
            top.join("far/wrong.png").display().to_string()
        );
        assert_eq!(found["ghost.txt"]["path"], "nested/ghost.txt");
        assert!(found["./ghost.txt"].is_null() && found[format!("{root}/ghost.txt")].is_null());
        assert_eq!(found["sub/../a.txt"]["path"], "a.txt");
        assert_eq!(found["../outside.png"]["outside"], true);
        assert_eq!(found["nested/./ghost.txt"]["path"], "nested/ghost.txt");
        assert_eq!(found["sub/.."]["folder"], true);
        assert!(
            found["a.txt/"].is_null()
                && found["a.txt/."].is_null()
                && found["a.txt"]["path"] == "a.txt"
        );
        assert!(found["removed.png"].is_null() && found["output.png"]["path"] == "output.png");
        assert!(found["link-sub"]["folder"] == true && found["link-sub/"]["folder"] == true);
        std::fs::remove_dir_all(&top).unwrap();
    }
}
