//! How the page reads after a step: what covers it, its controls, and its change over a run.

use super::super::Sess;
use super::super::lane::{self, Snap};
use serde_json::Value;

/// The page's change over the run: controls come and gone, and text; by name, as numbers need a read.
pub(super) fn diff(before: &Snap, after: &Snap, secret: bool) -> String {
    const CAP: usize = 40;
    let plain = |c: &lane::Ctl| c.row(0, secret).trim_start_matches("[0] ").to_string();
    let gone_from = |a: &[String], b: &[String]| -> Vec<usize> {
        let mut left: Vec<Option<&String>> = b.iter().map(Some).collect();
        (0..a.len())
            .filter(|&i| match left.iter().position(|x| *x == Some(&a[i])) {
                Some(j) => {
                    left[j] = None;
                    false
                }
                None => true,
            })
            .collect()
    };
    let (b, a): (Vec<String>, Vec<String>) = (
        before.ctls.iter().map(plain).collect(),
        after.ctls.iter().map(plain).collect(),
    );
    let mut out: Vec<String> = gone_from(&a, &b)
        .into_iter()
        .map(|i| format!("+ {}", a[i]))
        .collect();
    out.extend(gone_from(&b, &a).into_iter().map(|i| format!("- {}", b[i])));
    let text = |s: &Snap| -> Vec<String> {
        const TEXT: [&str; 7] = [
            "statictext",
            "heading",
            "alert",
            "status",
            "dialog",
            "menu",
            "image",
        ];
        (s.outline.lines())
            .map(|l| l.trim().trim_start_matches("- "))
            .filter(|l| TEXT.iter().any(|t| l.starts_with(&format!("{t} \""))))
            .map(|l| l.split(" [").next().unwrap_or(l).to_string())
            .collect()
    };
    let (tb, ta) = (text(before), text(after));
    out.extend(
        gone_from(&ta, &tb)
            .into_iter()
            .map(|i| format!("+ {}", ta[i])),
    );
    out.extend(
        gone_from(&tb, &ta)
            .into_iter()
            .map(|i| format!("- {}", tb[i])),
    );
    match out.len() {
        0 => "Nothing on the page changed over the run.".into(),
        n if n > CAP => format!(
            "Changed since the run began ({n} lines, the first {CAP}; read for the rest):\n{}",
            out[..CAP].join("\n")
        ),
        _ => format!("Changed since the run began:\n{}", out.join("\n")),
    }
}

/// A native sheet or dialog over the window, with its rows: their numbers are accessibility's now,
/// so its controls take a click, and the page's are void.
pub(super) fn sheet(s: &mut Sess, found: &Value) -> Option<String> {
    let (cover, _) = super::super::page::sheet(found)?;
    super::super::window::learn(s, found);
    // Windows checks a click's control against the read's list: the dialog's is that list now.
    #[cfg(windows)]
    {
        (s.controls, s.moved) = (super::super::diff::controls(found), false);
    }
    s.page = None;
    Some(cover)
}

/// What covers the page and its controls, as a read shows them, or nothing.
pub(super) fn covered(s: &mut Sess, cur: &Snap) -> String {
    match &cur.cover {
        Some(c) => format!(
            " {c}\n{}",
            listed(s, cur, &(0..cur.ctls.len()).collect::<Vec<_>>())
        ),
        None => String::new(),
    }
}

/// Controls `which` of `cur`, numbered as the caller now may use them.
pub(super) fn listed(s: &mut Sess, cur: &Snap, which: &[usize]) -> String {
    lane::show(s, cur);
    let secret = !s.secure.is_empty();
    (which.iter())
        .map(|&i| cur.ctls[i].row(i + 1, secret))
        .collect::<Vec<_>>()
        .join("\n")
}
