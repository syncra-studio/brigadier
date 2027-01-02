//! The user's add-ons as the page shows them: everything of one name once, however many agents and
//! copies have it, with one switch, place and choice of agents for all of it, and each skill and
//! server inside to turn off or remove alone.

mod change;
pub(super) use change::{UNDO_MS, agents_of, purge, remove, restore, scope_of, set};

use super::{brought, catalog, refuse, str};
use brigadier_core::library;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::io;
use std::path::Path;

/// The agents' plugins and the library's items of one name.
#[derive(Default)]
pub(super) struct Addon {
    plugins: Vec<Value>,
    items: Vec<Value>,
}

/// One skill or server of an add-on, in whichever of its plugins and items have it.
struct Part {
    key: String,
    name: String,
    line: String,
    /// On where the add-on is, and whether it's turned off alone, the add-on's own switch apart.
    on: bool,
    held: bool,
    removed: bool,
    /// The plugin View reads it from, and the library's item it is.
    plugin: Option<String>,
    item: Option<Value>,
}

/// The name everything of one add-on shares: `railway` of `use-railway` too, `slack` of
/// `acme/slack-skills`.
fn id_of(name: &str) -> String {
    let name = match name.split_once('/') {
        Some((owner, "skills" | "agent-skills" | "plugins" | "mcp")) => owner,
        Some((_, repo)) => repo,
        None => name,
    };
    let name = library::key_name(&name.to_lowercase());
    let mut id = name.strip_prefix("use-").unwrap_or(&name);
    for end in ["-mcp", "-skills", "-skill", "-server"] {
        id = id.strip_suffix(end).unwrap_or(id);
    }
    id.to_string()
}

/// The library's items the page shows, those removed among them; a plugin's server nowhere while
/// the user's plugins are off.
pub(super) fn items(data: &Path) -> Vec<Value> {
    let hooks = brigadier_core::adapters::user_hooks();
    let mut all = library::every(data);
    all.retain(|i| hooks || !i["plugin"].is_string());
    all
}

fn id_of_item(i: &Value) -> String {
    let with = catalog::id(i);
    let name = (i["plugin"].as_str().map(library::plugin_name))
        .or(with.as_str())
        .or(i["set"].as_str())
        .unwrap_or(str(&i["name"]));
    id_of(name)
}

fn gather(plugins: &[Value], items: &[Value]) -> BTreeMap<String, Addon> {
    let mut all: BTreeMap<String, Addon> = BTreeMap::new();
    for p in plugins {
        let one = all.entry(id_of(str(&p["name"]))).or_default();
        one.plugins.push(p.clone());
    }
    for i in items {
        all.entry(id_of_item(i)).or_default().items.push(i.clone());
    }
    all
}

/// The add-on of this key: its own, or one of its plugins' or items'.
fn find(data: &Path, key: &str) -> io::Result<Addon> {
    let mut all = gather(&brought::page(data), &items(data));
    let held = |a: &Addon| a.plugins.iter().chain(&a.items).any(|m| m["key"] == key);
    let id = match key.strip_prefix("addon:") {
        Some(id) => Some(id.to_string()),
        None => (all.iter().find(|(_, a)| held(a))).map(|(id, _)| id.clone()),
    };
    id.and_then(|id| all.remove(&id))
        .ok_or_else(|| refuse("That add-on is no longer on this computer."))
}

/// The user's word on a plugin, else the one it has without.
fn word(p: &Value) -> Value {
    match p["word"].is_object() {
        true => p["word"].clone(),
        false => brought::everywhere(),
    }
}

/// The key of a plugin's skill as a part.
fn part_key(skill: &Value) -> String {
    format!("skill:{}", library::key_name(str(&skill["name"])))
}

fn has(p: &Value, part: &str) -> bool {
    let mut skills = p["skills"].as_array().into_iter().flatten();
    skills.any(|s| part_key(s) == part)
}

/// A text's first sentence.
fn sentence(text: &str) -> &str {
    let first = text.trim().split(". ").next().unwrap_or("");
    first.strip_suffix('.').unwrap_or(first)
}

impl Addon {
    fn parts(&self) -> Vec<Part> {
        let mut all: Vec<Part> = (self.items.iter())
            .map(|i| Part {
                key: str(&i["key"]).into(),
                name: str(&i["name"]).into(),
                line: sentence(str(&i["description"])).into(),
                on: i["on"] == true && i["off"] != true,
                held: i["off"] == true,
                removed: i["removed"] == true,
                plugin: None,
                item: Some(i.clone()),
            })
            .collect();
        for p in &self.plugins {
            let word = word(p);
            for s in p["skills"].as_array().into_iter().flatten() {
                let key = part_key(s);
                let is = &word["parts"][&key];
                let one = Part {
                    name: str(&s["name"]).into(),
                    line: sentence(str(&s["line"])).into(),
                    on: word["on"] == true && is.is_null(),
                    held: is == "off",
                    removed: word["removed"] == true || is == "removed",
                    plugin: p["key"].as_str().map(String::from),
                    item: None,
                    key,
                };
                match all.iter_mut().find(|x| x.key == one.key) {
                    Some(x) => {
                        x.on |= one.on;
                        x.held &= one.held;
                        x.removed &= one.removed;
                        x.plugin = x.plugin.take().or(one.plugin);
                    }
                    None => all.push(one),
                }
            }
        }
        all
    }

    /// What has a switch and place of its own: each plugin, and each item that isn't in one.
    fn own(&self) -> Vec<Value> {
        let items = self.items.iter().filter(|i| !self.ruled(i)).cloned();
        self.plugins.iter().map(word).chain(items).collect()
    }

    /// Whether an item goes by the word on its plugin here.
    fn ruled(&self, i: &Value) -> bool {
        let plugin = i["plugin"].as_str();
        plugin.is_some_and(|k| (self.plugins.iter()).any(|p| p["key"] == *format!("plugin:{k}")))
    }

    fn removed(&self) -> bool {
        self.own().iter().all(|m| m["removed"] == true)
    }

    fn on(&self) -> bool {
        let live: Vec<Part> = (self.parts().into_iter()).filter(|p| !p.removed).collect();
        self.own().iter().any(|m| m["on"] == true) && (live.is_empty() || live.iter().any(|p| p.on))
    }

    /// Where it's on: as the user chose, else everywhere any of it was found.
    fn scope(&self) -> Value {
        let chose = |m: &&Value| m["found"].is_null() || m["chosen"]["scope"] == true;
        let words = self.plugins.iter().filter(|p| p["word"].is_object());
        let items = self
            .items
            .iter()
            .filter(|i| !self.ruled(i) || i["chosen"]["scope"] == true);
        let mut all: Vec<Value> = words
            .map(word)
            .chain(items.filter(chose).cloned())
            .collect();
        if all.is_empty() {
            all = self.own();
        }
        if all.iter().any(|m| m["scope"]["all"] == true) {
            return json!({"all": true});
        }
        let mut projects: Vec<Value> = vec![];
        for p in all
            .iter()
            .flat_map(|m| m["scope"]["projects"].as_array().into_iter().flatten())
        {
            if !projects.contains(p) {
                projects.push(p.clone());
            }
        }
        json!({ "projects": projects })
    }

    /// The agents that may use it; null is every one.
    fn agents(&self) -> Value {
        let mut ids: Vec<Value> = vec![];
        for m in self.own() {
            let Some(own) = m["agents"].as_array() else {
                return Value::Null;
            };
            ids.extend(
                own.iter()
                    .filter(|a| !ids.contains(a))
                    .cloned()
                    .collect::<Vec<_>>(),
            );
        }
        ids.into()
    }
}

/// What the page draws, by name; `shown` is each library item as it draws that.
pub(super) fn page(
    plugins: &[Value],
    items: &[Value],
    shown: &[Value],
    agents: &[Value],
) -> Vec<Value> {
    let mut all: Vec<Value> = (gather(plugins, items).iter())
        .map(|(id, a)| a.page(id, shown, agents))
        .collect();
    all.sort_by_key(|a| str(&a["name"]).to_lowercase());
    all
}

impl Addon {
    fn page(&self, id: &str, shown: &[Value], agents: &[Value]) -> Value {
        let all = self.parts();
        let said = |field: &str| {
            let mut all = self.plugins.iter().filter_map(|p| p[field].as_str());
            all.find(|s| !s.is_empty())
        };
        // One of the catalog's name is that service, whichever address it's reached at.
        let entry = (self
            .items
            .iter()
            .find_map(|i| catalog::by_id(&catalog::id(i))))
        .or_else(|| catalog::by_id(&id.into()));
        let of = |field: &str| entry.and_then(|e| e[field].as_str());
        // What's by itself keeps its name as written; several of them go by the one they share.
        let same = all.windows(2).all(|p| p[0].name == p[1].name);
        let name = match all.first().filter(|_| same && self.plugins.is_empty()) {
            Some(p) => p.name.clone(),
            None => titled(id),
        };
        let name = of("name").or(said("title")).map_or(name, String::from);
        let servers = all.iter().filter(|p| p.key.starts_with("server:")).count();
        let kind = match (self.plugins.is_empty(), servers) {
            (false, _) => "plugin",
            (true, 0) if all.len() > 1 => "plugin",
            (true, 0) => "skill",
            (true, _) => "server",
        };
        let first = all.first().and_then(|p| p.item.as_ref());
        let gone = self.removed();
        let kept = || all.iter().filter(move |p| gone || !p.removed);
        let skills = || kept().map(|p| p.name.as_str()).collect::<Vec<_>>();
        // A set of skills says nothing of itself.
        let set = servers == 0 && self.plugins.is_empty() && all.len() > 1;
        let line = match all.first() {
            // A few by name: its page lists them all below.
            Some(_) if set && skills().len() > 12 => {
                let names = skills();
                format!("{} and {} more", names[..8].join(", "), names.len() - 8)
            }
            Some(_) if set => skills().join(", "),
            Some(p) if !p.line.is_empty() => p.line.clone(),
            _ => (first.and_then(|i| library::host(i["url"].as_str()?)))
                .unwrap_or("")
                .into(),
        };
        let own = said("short").or(said("description")).map(sentence);
        let line = of("line").or(own).map_or(line, String::from);
        let about = said("description").or(of("about"));
        let about = about.or((first.filter(|_| !set)).and_then(|i| i["description"].as_str()));
        let parts: Vec<Value> = all.iter().map(|p| p.page(shown)).collect();
        let icon = (shown.iter())
            .find(|s| s["icon"].is_string() && self.items.iter().any(|i| i["key"] == s["key"]));
        let hooks: Vec<&Value> = (self.plugins.iter())
            .flat_map(|p| p["hooks"].as_array().into_iter().flatten())
            .collect();
        // One that only runs commands by itself, none as a chat starts, runs in the agents that have it alone.
        let here = all.is_empty() && !hooks.iter().any(|h| h["everywhere"] == true);
        let only: Option<Vec<&Value>> = here.then(|| {
            let had = |a: &&Value| {
                let in_it = |p: &Value| {
                    p["agents"]
                        .as_array()
                        .is_some_and(|l| l.contains(&a["name"]))
                };
                self.plugins.iter().any(in_it)
            };
            agents.iter().filter(had).map(|a| &a["id"]).collect()
        });
        let group =
            of("group").unwrap_or_else(|| group(&format!("{id} {name}"), about.unwrap_or("")));
        json!({"key": format!("addon:{id}"), "kind": kind, "name": name, "line": line, "about": about.unwrap_or(""),
            "maker": said("maker").or(of("maker")), "version": said("version"), "catalog": of("id"),
            "icon": icon.map(|s| &s["icon"]), "group": group, "on": self.on(), "scope": self.scope(),
            "agents": self.agents(), "parts": parts, "hooks": hooks, "only": only, "removed": self.removed()})
    }
}

impl Part {
    fn page(&self, shown: &[Value]) -> Value {
        let item = (self.item.as_ref()).and_then(|i| shown.iter().find(|s| s["key"] == i["key"]));
        let of = |field: &str| item.map_or(Value::Null, |i| i[field].clone());
        let kind = self.key.split(':').next();
        let view = (self.item.is_some().then_some(&self.key)).or(self.plugin.as_ref());
        json!({"key": self.key, "kind": kind, "name": self.name, "line": self.line, "on": self.on && !self.removed,
            "removed": self.removed, "detail": str(&of("detail")), "view": view, "item": of("key"),
            "status": of("status"), "sign_in": of("sign_in"), "signed_in": of("signed_in"), "repo": of("repo") == true})
    }
}

/// A folder's name said as a name.
fn titled(name: &str) -> String {
    let mut letters = name.chars();
    let first = letters.next().map(|c| c.to_uppercase().to_string());
    first.unwrap_or_default() + &letters.as_str().replace('-', " ")
}

/// What an add-on helps with, by the first word of its name, else of what it says it does, that
/// tells.
// shortcut: plain words, English only; upgrade to a group kept by the user if many land in "other".
fn group(name: &str, about: &str) -> &'static str {
    #[rustfmt::skip]
    const GROUPS: [(&str, &[&str]); 11] = [
        ("docs", &["document", "documents", "docs", "docx", "pdf", "presentation", "presentations", "slides", "spreadsheet", "spreadsheets", "sheets", "excel", "template", "templates"]),
        ("message", &["slack", "message", "messages", "messaging", "social", "post", "posts", "publish", "email", "mail", "gmail", "discord", "marketing", "announcement"]),
        ("check", &["review", "reviews", "audit", "test", "tests", "testing", "debug", "debugging", "lint", "quality", "security", "architecture", "playwright", "codescene"]),
        ("design", &["design", "designs", "figma", "draw", "drawing", "visual", "visuals", "visualize", "visualizations", "chart", "charts", "pen", "pencil", "image", "images", "video"]),
        ("plan", &["plan", "plans", "planning", "spec", "specification", "speckit", "idea", "ideas", "decision", "brainstorm"]),
        ("build", &["code", "coding", "dev", "developer", "developers", "deploy", "infrastructure", "build", "github", "git", "react", "api", "sdk", "railway"]),
        ("issues", &["issue", "issues", "jira", "ticket", "tickets"]),
        ("watch", &["logs", "errors", "monitoring", "metrics", "alerts", "analytics"]),
        ("host", &["hosting", "domain", "domains", "website", "websites"]),
        ("notes", &["notes", "note", "tasks", "todo", "calendar", "meeting", "meetings"]),
        ("customers", &["customer", "customers", "payment", "payments", "invoices", "sales", "crm"]),
    ];
    let first = |text: &str| {
        (text.to_lowercase().split(|c: char| !c.is_alphanumeric()))
            .find_map(|w| GROUPS.iter().find(|(_, words)| words.contains(&w)))
            .map(|(group, _)| *group)
    };
    first(name).or_else(|| first(about)).unwrap_or("other")
}

/// What a new find takes from the rest of its add-on: that the user has it off, and the projects
/// and agents they chose for it.
pub(super) fn like(data: &Path) -> impl Fn(&Value) -> Map<String, Value> + use<> {
    let all = gather(&brought::page(data), &items(data));
    move |i| {
        let mut is = Map::new();
        let Some(a) = all.get(&id_of_item(i)).filter(|a| !a.removed()) else {
            return is;
        };
        let words = a.plugins.iter().any(|p| p["word"].is_object());
        let chose = |f: &str| {
            words || (a.items.iter()).any(|m| m["found"].is_null() || m["chosen"][f] == true)
        };
        if chose("on") && !a.on() {
            is.insert("on".into(), false.into());
        }
        if chose("scope") {
            is.insert("scope".into(), a.scope());
        }
        if a.agents().is_array() {
            is.insert("agents".into(), a.agents());
        }
        is
    }
}
