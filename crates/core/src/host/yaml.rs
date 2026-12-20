//! Minimal YAML map reader for CLI host config files (gh, glab, bkt) without external crates.

/// Strips unquoted YAML `#` comments (at start of line or preceded by whitespace).
fn strip_comment(s: &str) -> &str {
    let (mut single, mut double, mut esc, mut prev_ws) = (false, false, false, true);
    for (i, b) in s.bytes().enumerate() {
        if esc {
            esc = false;
            prev_ws = false;
            continue;
        }
        match b {
            b'\\' if double => esc = true,
            b'\'' if !double => single = !single,
            b'"' if !single => double = !double,
            b'#' if !single && !double && prev_ws => return s[..i].trim_end(),
            _ => {}
        }
        prev_ws = matches!(b, b' ' | b'\t');
    }
    s.trim_end()
}

/// Splits a YAML mapping entry on `:` only at end-of-line or followed by whitespace (preserving
/// host:port keys such as `gitlab.corp.com:8443:`).
fn split_kv(entry: &str) -> Option<(&str, &str)> {
    let bytes = entry.as_bytes();
    let (mut single, mut double, mut esc) = (false, false, false);
    for (i, &b) in bytes.iter().enumerate() {
        if esc {
            esc = false;
            continue;
        }
        match b {
            b'\\' if double => esc = true,
            b'\'' if !double => single = !single,
            b'"' if !single => double = !double,
            b':' if !single && !double => {
                let next = bytes.get(i + 1).copied();
                if next.is_none() || matches!(next, Some(b' ' | b'\t')) {
                    return Some((&entry[..i], entry[i + 1..].trim()));
                }
            }
            _ => {}
        }
    }
    None
}

fn flow_delta(s: &str) -> isize {
    let (mut single, mut double, mut esc, mut d) = (false, false, false, 0isize);
    for b in s.bytes() {
        if esc {
            esc = false;
            continue;
        }
        match b {
            b'\\' if double => esc = true,
            b'\'' if !double => single = !single,
            b'"' if !single => double = !double,
            b'{' | b'[' if !single && !double => d += 1,
            b'}' | b']' if !single && !double => d -= 1,
            _ => {}
        }
    }
    d
}

fn plain(s: &str) -> String {
    s.trim().trim_matches(['"', '\'']).to_string()
}

fn flow_children(flow: &str) -> Vec<(String, String)> {
    let inner = flow.trim();
    let Some(inner) = inner.strip_prefix('{').and_then(|s| s.strip_suffix('}')) else {
        return vec![];
    };
    let (mut out, mut start, mut depth) = (vec![], 0usize, 0usize);
    let (mut single, mut double, mut esc) = (false, false, false);
    for (i, b) in inner.bytes().enumerate() {
        if esc {
            esc = false;
            continue;
        }
        match b {
            b'\\' if double => esc = true,
            b'\'' if !double => single = !single,
            b'"' if !single => double = !double,
            b'{' | b'[' if !single && !double => depth += 1,
            b'}' | b']' if !single && !double => depth = depth.saturating_sub(1),
            b',' if !single && !double && depth == 0 => {
                if let Some((k, v)) = split_kv(inner[start..i].trim()) {
                    out.push((plain(k), plain(v)));
                }
                start = i + 1;
            }
            _ => {}
        }
    }
    if let Some((k, v)) = split_kv(inner[start..].trim()) {
        out.push((plain(k), plain(v)));
    }
    out
}

fn same_path(over: &[(usize, String)], want: &[&str]) -> bool {
    over.len() == want.len()
        && over
            .iter()
            .zip(want)
            .all(|((_, p), w)| p.eq_ignore_ascii_case(w))
}

/// The keys and values right under `path` in a YAML file of nested maps, as gh, glab and bkt write.
pub(super) fn children(text: &str, path: &[&str]) -> Vec<(String, String)> {
    let (mut over, mut out, mut flow_depth) = (Vec::<(usize, String)>::new(), vec![], 0usize);
    for raw in text.lines() {
        let indent: usize = raw
            .bytes()
            .take_while(|b| matches!(b, b' ' | b'\t'))
            .map(|b| if b == b'\t' { 2 } else { 1 })
            .sum();
        let entry = strip_comment(raw.trim_start_matches([' ', '\t']));
        if entry.is_empty() || entry.starts_with('-') {
            continue;
        }
        if flow_depth > 0 {
            flow_depth = flow_depth.saturating_add_signed(flow_delta(entry));
            continue;
        }
        let Some((key, value)) = split_kv(entry) else {
            flow_depth = flow_depth.saturating_add_signed(flow_delta(entry));
            continue;
        };
        while over.last().is_some_and(|(i, _)| *i >= indent) {
            over.pop();
        }
        let k = plain(key);
        if same_path(&over, path) {
            out.push((k.clone(), plain(value)));
        }
        if value.is_empty() {
            over.push((indent, k));
        } else if value.starts_with('{') && value.ends_with('}') {
            let child_matches = path.len() == over.len() + 1
                && same_path(&over, &path[..over.len()])
                && path[over.len()].eq_ignore_ascii_case(&k);
            if child_matches {
                out.extend(flow_children(value));
            }
        } else {
            flow_depth = flow_depth.saturating_add_signed(flow_delta(value));
        }
    }
    out
}
