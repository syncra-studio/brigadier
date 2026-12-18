//! Quick actions and Drive apps & devices, two jobs where one was: an untouched old combined seed
//! splits into both, and the finder look-ups and driving resolve their job through.

use super::*;

/// The old combined seeds `(name, for)` as they shipped: only these split, a changed one stays.
const OLD: [(&str, &str); 2] = [
    (
        "Quick actions",
        "Fast, small steps: computer use, a lookup, a one-line edit.",
    ),
    (
        "Drive apps & quick actions",
        "Driving the browser, simulators, and computer use, plus fast lookups and small actions.",
    ),
];

/// Splits an untouched old combined job into Drive apps & devices, on the seeded driving models,
/// and Quick actions right after it, keeping its own fast entries; the user's next save keeps both.
pub(super) fn split(jobs: &mut Vec<Value>, groups: &[Value]) {
    let old = |j: &Value| {
        (OLD.iter()).any(|(n, f)| str_of(j, "name").eq_ignore_ascii_case(n) && j["for"] == *f)
    };
    let Some(at) = jobs.iter().position(old) else {
        return;
    };
    let seeded = seeds(groups);
    let seed = |id: &str| seeded.iter().find(|j| j["id"] == id).cloned();
    let (Some(mut drive), Some(mut quick)) = (seed(DRIVE_ID), seed(QUICK_ID)) else {
        return;
    };
    let taken = (jobs.iter().enumerate()).any(|(i, j)| {
        let same = |s: &Value| j["id"] == s["id"] || j["name"] == s["name"];
        i != at && (same(&drive) || same(&quick))
    });
    let work = (jobs.iter())
        .filter(|j| j["id"] != IMAGES_ID && j["name"] != IMAGES)
        .count();
    if taken || work >= MOST {
        return;
    }
    quick["entries"] = jobs[at]["entries"].clone();
    if drive["entries"].as_array().is_none_or(Vec::is_empty) {
        drive["entries"] = quick["entries"].clone();
    }
    jobs[at] = drive;
    jobs.insert(at + 1, quick);
}

/// The job whose name or line names the first of `words` that one names, custom jobs before the
/// seeded ones; else the built-in that does that work: `drive` for driving, `quick` for look-ups.
pub(in crate::routing) fn job_of<'a>(jobs: &'a [Value], words: &[&str]) -> Option<&'a Value> {
    let all = custom_first(jobs);
    let says = |j: &Value, w: &str| {
        let has = |k: &str| str_of(j, k).to_lowercase().contains(w);
        has("name") || has("for")
    };
    let any = |of: &[&str]| words.iter().any(|w| of.contains(w));
    (words.iter())
        .find_map(|w| all.iter().find(|j| says(j, w)).copied())
        .or_else(|| {
            if any(&["computer", "simulator", "emulator", "browser"]) {
                by_id(jobs, DRIVE_ID)
            } else {
                any(&["lookup", "look-up", "quick"]).then(|| by_id(jobs, QUICK_ID))?
            }
        })
}
