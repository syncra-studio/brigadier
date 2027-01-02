//! Uniform Brigadier worker-report furniture stripping shared across `now`, `read`, and `search`.

/// Whether a Brigadier-written worker report header line is uniform furniture present on every
/// report (never strips Checks, non-empty Merged, branch, commits, or Reviewed lines).
fn routine_worker_meta(t: &str) -> bool {
    t.starts_with("Ran on ")
        || t.starts_with("Measured by Brigadier:")
        || (t.starts_with("Merged into ") && t.contains(": nothing to merge"))
}

fn worker_footer(t: &str) -> bool {
    (t.starts_with("`brigadier read ") && t.ends_with(" for more."))
        || t == "Its whole last message is above."
        || t.starts_with("Your other workers at ")
        || t.starts_with("Tick off on your to-do list")
        || t.starts_with("Only you see this, never the user.")
}

/// Strips Brigadier's uniform report furniture (conflict banners, `Ran on`, `Measured by Brigadier`,
/// `nothing to merge`, wake footers, and footer lines) from worker reports while keeping Checks,
/// merge state, branch, commits, Reviewed, and all worker words verbatim.
pub fn strip_worker_boilerplate(text: &str) -> String {
    let text = text.replace(crate::fold::WAKE, "");
    let mut out = Vec::new();
    let (mut in_words, mut prev_blank, mut in_conflict) = (false, true, false);
    for l in text.lines() {
        let t = l.trim();
        let header = l.starts_with("Worker ") || l.starts_with("The user messaged your worker ");
        if in_conflict {
            if header {
                in_conflict = false;
            } else {
                if t.ends_with(']') {
                    in_conflict = false;
                }
                prev_blank = t.is_empty();
                continue;
            }
        }
        if t.starts_with("[Workers ")
            && (t.contains("changed the same files") || t.contains("may conflict"))
        {
            if !t.ends_with(']') {
                in_conflict = true;
            }
            prev_blank = false;
            continue;
        }
        if worker_footer(t) {
            in_words = false;
            prev_blank = false;
            continue;
        }
        if header && (!in_words || (prev_blank && l.contains(" ("))) {
            in_words = false;
        }
        if !in_words {
            if l.starts_with("Its words:") {
                in_words = true;
            } else if routine_worker_meta(t) {
                prev_blank = false;
                continue;
            }
        }
        out.push(l);
        prev_blank = t.is_empty();
    }
    while out.last().is_some_and(|l| l.trim().is_empty()) {
        out.pop();
    }
    out.join("\n").trim().to_string()
}
