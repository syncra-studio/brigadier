//! A window's tree as text: its rows by number, password fields hidden, a query's rows, and the
//! driver's words said as ours.

#[cfg(not(windows))]
use std::collections::HashSet;

/// The tree's row number: `[N]` at the start of its row.
pub(super) fn row(line: &str) -> Option<u64> {
    let open = line.find('[')?;
    let close = open + line[open..].find(']')?;
    line[open + 1..close].parse().ok().filter(|_| {
        line[..open]
            .trim_start_matches([' ', '+', '~', '-'])
            .is_empty()
    })
}

/// Rows with a password field never print its value.
#[cfg(not(windows))]
pub(super) fn mask(md: &str, secure: &HashSet<u64>) -> String {
    let hide = |line: &str| -> String {
        if !row(line).is_some_and(|n| secure.contains(&n)) {
            return line.to_string();
        }
        format!(
            "{} password field (hidden)",
            &line[..line.find(']').unwrap_or(0) + 1]
        )
    };
    md.lines().map(hide).collect::<Vec<_>>().join("\n")
}

/// The window's rows less its menu bar's: a search for a page's word met History and Log Out.
#[cfg(not(windows))]
pub(super) fn content(md: &str) -> String {
    let mut bar: Option<usize> = None;
    let rows = md.lines().filter(|line| {
        let depth = line.len() - line.trim_start().len();
        if bar.is_some_and(|d| depth > d) {
            return false;
        }
        bar = (line.contains("] AXMenuBar ") || line.trim_start().starts_with("- AXMenuBar "))
            .then_some(depth);
        bar.is_none()
    });
    rows.collect::<Vec<_>>().join("\n")
}

/// The rows holding any of `query`'s `a|b` words, each under its ancestors, as Cua's own
/// `filter_tree` (MIT) gives them.
pub(super) fn filter(md: &str, query: &str) -> String {
    let words: Vec<String> = (query.to_lowercase().split('|'))
        .map(|w| w.trim().to_string())
        .filter(|w| !w.is_empty())
        .collect();
    let (mut ancestors, mut shown, mut out): (Vec<&str>, Vec<Option<&str>>, Vec<&str>) =
        Default::default();
    for line in md.lines() {
        let depth = line.chars().take_while(|c| *c == ' ').count() / 2;
        while ancestors.len() <= depth {
            ancestors.push("");
            shown.push(None);
        }
        shown[depth + 1..].fill(None);
        ancestors[depth] = line;
        let low = line.to_lowercase();
        if words.iter().any(|w| low.contains(w.as_str())) {
            for d in 0..depth {
                if !ancestors[d].is_empty() && shown[d] != Some(ancestors[d]) {
                    shown[d] = Some(ancestors[d]);
                    out.push(ancestors[d]);
                }
            }
            shown[depth] = Some(line);
            out.push(line);
        }
    }
    out.join("\n")
}

/// Rows without the driver's action lists, which Chromium fills with its own menus. A window's
/// own text stays as it is: only the driver's words are said as ours, a row's after its list.
#[cfg(not(windows))]
pub(super) fn tidy(md: &str) -> String {
    let tidy_row = |line: &str| -> String {
        if !line.trim_start().starts_with(['-', '+', '~']) {
            return ours(line);
        }
        // The list is the row's last bracket, after its name and value.
        let Some(at) = line.rfind("actions=[") else {
            return line.to_string();
        };
        let before = line[..at].trim_end_matches(' ');
        let after = &line[at + "actions=[".len()..];
        let after = after.find(']').map_or("", |end| &after[end + 1..]);
        // `[actions=[…]]` alone leaves `[]`: gone with its space.
        let (before, after) = match (before.strip_suffix('['), after.strip_prefix(']')) {
            (Some(b), Some(a)) => (b.trim_end_matches(' '), a),
            _ => (before, after),
        };
        format!("{before}{}", ours(after))
    };
    md.lines().map(tidy_row).collect::<Vec<_>>().join("\n")
}

/// The driver's words for its own tools, said as this command's: an agent can't call those.
pub(super) fn ours(text: &str) -> String {
    [
        ("take a fresh get_window_state snapshot and re-address it", "read again"),
        ("(menus collapsed: run an item with invoke_menu path, or pass query to search menu items)", "(menus: `menu \"File > …\"` picks an item, --query WORDS --menus finds one)"),
        ("retry with a larger max_elements or narrow with query / max_depth", "read with --full, or narrow it with --query WORDS"),
        ("the max_elements node budget", "the row budget"),
        ("get_window_state", "read"),
        ("element_token", "number"),
        ("invoke_menu", "menu"),
        ("bring_to_front", "the user bringing it forward"),
        ("delivery_mode:\"foreground\"", "the app in front"),
    ]
    .iter()
    .fold(text.to_string(), |t, (a, b)| t.replace(a, b))
}
