//! Packs a drawn page and what it uses into one file that needs no server: a page that needs nothing
//! local as it is, any other through the project's own web build (`pack.mjs`).

use brigadier_core::{self as core};
use serde::Deserialize;
use std::fs;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

const SCRIPT: &str = include_str!("pack.mjs");
/// Only a build that hangs takes this long.
const HUNG: u64 = 900;

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Packed {
    ok: bool,
    pub bytes: u64,
    /// The app's lazy parts the page goes without.
    pub left_out: Vec<String>,
    pub biggest: Vec<Part>,
    error: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct Part {
    pub name: String,
    pub bytes: u64,
}

/// Packs `page`, in the app at `root`, into the file `out`. Err: why it couldn't.
pub(super) fn pack(data: &Path, root: &Path, page: &Path, out: &Path) -> Result<Packed, String> {
    let html = fs::read_to_string(page).map_err(|e| format!("{}: {e}", page.display()))?;
    if !needs_files(&html) {
        fs::write(out, &html).map_err(|e| e.to_string())?;
        return Ok(Packed {
            bytes: html.len() as u64,
            ..Packed::default()
        });
    }
    // Vite treats other extensions, even .HTML, as JavaScript entries.
    if page.extension().is_none_or(|ext| ext != "html") {
        return Err(
            "Rename the page to use lowercase .html so its local files can be packed.".into(),
        );
    }
    // A new tree's packages are still being copied in.
    core::worktree_setup::copied(root, Duration::from_secs(120));
    let kit = data.join("mockup-kit");
    let script = kit.join("pack.mjs");
    fs::create_dir_all(&kit)
        .and_then(|()| core::write_atomic(&script, SCRIPT.as_bytes()))
        .map_err(|e| e.to_string())?;
    let mut node = Command::new("node");
    node.arg(&script).args([root, page, out, &kit]);
    node.current_dir(root)
        .env("PATH", core::adapters::setup::login().path);
    let run = brigadier_frames::system::run(&mut node, HUNG)?;
    let said = String::from_utf8_lossy(&run.stdout);
    let last = (said.lines().rev()).find_map(|l| serde_json::from_str::<Packed>(l.trim()).ok());
    match last {
        Some(p) if p.ok && out.is_file() => Ok(p),
        Some(Packed { error: Some(e), .. }) => Err(e),
        _ => {
            let err = String::from_utf8_lossy(&run.stderr);
            let err = err.trim();
            let from = err.ceil_char_boundary(err.len().saturating_sub(600));
            Err(format!("the build ended without a page. {}", &err[from..]))
        }
    }
}

/// Whether a page loads anything but from the web or itself.
fn needs_files(html: &str) -> bool {
    let html = html.to_ascii_lowercase();
    // A plain script's own words are no links: only a module's imports are.
    let (mut markup, mut modules, mut rest) = (String::new(), String::new(), html.as_str());
    while let Some(at) = rest.find("<script") {
        let open = rest[at..].find('>').map_or(rest.len(), |e| at + e + 1);
        let end = rest[open..]
            .find("</script")
            .map_or(rest.len(), |e| open + e);
        markup.push_str(&rest[..open]);
        if rest[at..open].contains("module") {
            modules.push_str(&rest[open..end]);
        }
        rest = &rest[end..];
    }
    markup.push_str(rest);
    let local = |at: &str| {
        let at = at.trim_start_matches(|c: char| c.is_whitespace() || "=(\"'".contains(c));
        let web = [
            "http:", "https:", "data:", "blob:", "about:", "//", "#", "$", "{",
        ];
        !web.iter().any(|w| at.starts_with(w))
            && at.starts_with(|c: char| c.is_alphanumeric() || "./@_~".contains(c))
    };
    let after = |text: &str, mark: &str| {
        (text.match_indices(mark)).any(|(i, _)| local(&text[i + mark.len()..]))
    };
    let attr = |text: &str, name: &str| {
        text.match_indices(name).any(|(i, _)| {
            text[..i].ends_with(char::is_whitespace)
                && text[i + name.len()..]
                    .trim_start()
                    .strip_prefix('=')
                    .is_some_and(local)
        })
    };
    let link = markup
        .split("<link")
        .skip(1)
        .any(|s| attr(s.split('>').next().unwrap_or(""), "href"));
    let imports = [
        " from \"",
        " from '",
        "import \"",
        "import '",
        "import(\"",
        "import('",
        "new url(\"",
        "new url('",
    ];
    link || ["src", "srcset", "poster"].iter().any(|k| attr(&markup, k))
        || ["url(", "@import \"", "@import '"]
            .iter()
            .any(|m| after(&markup, m))
        || imports.iter().any(|m| after(&modules, m))
}
