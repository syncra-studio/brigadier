//! What an action is aimed at: a ref, a point, an exact ID, or words found on the screen.

use crate::sim::screen::{self, ACTS, El, Screen};
use crate::sim::simctl::Device;
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

/// A ref and the point it's at, or a point alone.
pub(super) type Aim = (Option<u32>, (f64, f64));

/// An ID or words must match one enabled element whose frame holds still across two reads
/// within 3 s. `before` becomes the last read.
pub(super) fn target(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    before: &mut Screen,
    s: &str,
    field: bool,
) -> Result<Aim, String> {
    if let Some(n) = s.strip_prefix('e').and_then(|n| n.parse::<u32>().ok()) {
        return match before.get(n) {
            Some(e) => Ok((Some(n), e.aim())),
            None => Err(format!(
                "Not sent: e{n} isn't on the screen as it was read, so nothing was done: snapshot again for its refs."
            )),
        };
    }
    if let Some(at) = point(s) {
        return Ok((None, at));
    }
    let id = s.strip_prefix("id:");
    if id == Some("") {
        return Err("Not sent: give an identifier after id:. See snapshot --ids.".into());
    }
    let find = |screen: &Screen| match id {
        Some(id) => identified(screen, id, field),
        None => named(screen, s, field),
    };
    let until = Instant::now() + Duration::from_secs(3);
    let mut found = find(before);
    loop {
        let now = screen::read(data, here, me, d)?;
        let next = find(&now);
        let frame = |sc: &Screen, n: &Result<u32, Vec<u32>>| {
            n.as_ref().ok().and_then(|n| sc.get(*n)).map(|e| e.frame)
        };
        let still = next.is_ok() && frame(before, &found) == frame(&now, &next);
        *before = now;
        match next {
            Ok(n) if still => return Ok((Some(n), before.get(n).expect("found here").aim())),
            Err(many) if many.len() > 1 && (Instant::now() >= until || !here()) => {
                let refs: Vec<String> = many.iter().map(|n| format!("e{n}")).collect();
                return Err(format!(
                    "Not sent: \"{s}\" is on the screen {} times ({}): give the ref of the one you mean.",
                    many.len(),
                    refs.join(", ")
                ));
            }
            _ if Instant::now() >= until || !here() => {
                let what = if field {
                    "no text field"
                } else {
                    "nothing enabled"
                };
                return Err(match id {
                    Some(id) => format!(
                        "Not sent: {what} on the screen has ID {id:?}: snapshot --ids for its refs."
                    ),
                    None => format!(
                        "Not sent: {what} on the screen says \"{s}\": snapshot for its refs."
                    ),
                });
            }
            _ => {}
        }
        found = next;
        thread::sleep(Duration::from_millis(100));
    }
}

/// `x,y`.
pub(super) fn point(s: &str) -> Option<(f64, f64)> {
    let (x, y) = s.split_once(',')?;
    Some((x.trim().parse().ok()?, y.trim().parse().ok()?))
}

fn identified(s: &Screen, id: &str, field: bool) -> Result<u32, Vec<u32>> {
    let matches: Vec<_> = s
        .items
        .iter()
        .filter(|(_, e)| e.id == id && !e.state.contains(&"disabled"))
        .collect();
    match matches.as_slice() {
        [(n, e)] if !field || e.field() => Ok(*n),
        [(_, _)] => Err(vec![]),
        _ => Err(matches.iter().map(|(n, _)| *n).collect()),
    }
}

/// The one enabled element saying `words`: those saying exactly them first, then those holding
/// them; for type only fields, else of several the one that acts. Err: every candidate.
pub(super) fn named(s: &Screen, words: &str, field: bool) -> Result<u32, Vec<u32>> {
    let t = words.to_lowercase();
    // A label saying the words exactly mustn't win over the field that says them in its own.
    let all: Vec<&(u32, El)> = (s.items.iter())
        .filter(|(_, e)| !e.state.contains(&"disabled") && e.says(words) && (!field || e.field()))
        .collect();
    let exact: Vec<&(u32, El)> = (all.iter().copied())
        .filter(|(_, e)| e.label.to_lowercase() == t || e.value.to_lowercase() == t)
        .collect();
    let pool = if exact.is_empty() { all } else { exact };
    // A row and its own label saying the same words are one place to tap: the label inside goes.
    // A control inside another (a card's Open button) stays, and both are listed.
    let acts = |e: &El| e.field() || ACTS.contains(&e.role.as_str());
    let within = |a: &El, b: &El| {
        let ([ax, ay, aw, ah], [bx, by, bw, bh]) = (a.frame, b.frame);
        ax >= bx && ay >= by && ax + aw <= bx + bw && ay + ah <= by + bh
    };
    let mut pool: Vec<&(u32, El)> = (pool.iter().copied())
        .filter(|(n, a)| acts(a) || !pool.iter().any(|(m, b)| m != n && within(a, b)))
        .collect();
    let kind = |e: &El| match field {
        true => e.field(),
        false => ACTS.contains(&e.role.as_str()),
    };
    let fit: Vec<&(u32, El)> = pool.iter().copied().filter(|(_, e)| kind(e)).collect();
    if pool.len() > 1 && fit.len() == 1 {
        pool = fit;
    }
    match pool[..] {
        [(n, _)] => Ok(*n),
        _ => Err(pool.iter().map(|(n, _)| *n).collect()),
    }
}

/// The focused field's ref.
pub(super) fn focused(s: &Screen) -> Option<u32> {
    s.items.iter().find(|(_, e)| e.focused()).map(|(n, _)| *n)
}

/// The field a tap at `at` on `aim` landed in: that ref if it has the focus (or, a field, nothing
/// reads as focused while the keyboard is up), else (a search field rises as it focuses) the
/// focused field holding the tap's point.
/// Once the ref is gone, also the focused one that is the aimed one by its id, or with none by its
/// role, label and value (iOS's search field has no id).
pub(super) fn landed(
    s: &Screen,
    aim: Option<u32>,
    was: Option<&El>,
    at: (f64, f64),
) -> Option<u32> {
    let f = focused(s);
    let kept = aim.filter(|n| s.get(*n).is_some());
    let typing = |n: &u32| s.keyboard && s.get(*n).is_some_and(El::field);
    if let Some(n) = kept.filter(|n| f.map_or(typing(n), |f| f == *n)) {
        return Some(n);
    }
    let n = f?;
    let e = s.get(n)?;
    let [x, y, w, h] = e.frame;
    let inside = at.0 >= x && at.0 <= x + w && at.1 >= y && at.1 <= y + h;
    // Two fields can share an id: while the aimed one is still there, another isn't it.
    let same = kept.is_none()
        && was.is_some_and(|w| match w.id.is_empty() {
            false => w.id == e.id,
            true => (&w.role, &w.label, &w.value) == (&e.role, &e.label, &e.value),
        });
    (inside || same).then_some(n)
}
