//! A mockup's review, after its pick is wired in [mockup-rebuild D6, D16 flow 34–36, D23]: its
//! worker's review (`workers/review.rs`, 4.10's as it is) mirrored into the record, so every
//! surface says it runs; the fixture pages' folder in git's exclude, and any its rounds committed
//! left out of rule A's count. The reviewer's browser tab is an agent's tab like any other, in the
//! strip; it closes as the review ends (`sessions/freed.rs`).

use super::*;
use brigadier_core::mockup::Review;

/// Reviewed worker `wid`'s `review` (`worker.json`'s, written with it), into its mockup's record
/// once its pick is made; `null`: its turn committed nothing, so there was nothing to review.
pub(crate) fn mirror(data: &Path, wid: &str, l: &workers::Link) {
    if l.asked["mockup"].is_null() {
        return;
    }
    let r = &l.review;
    // An asked review's end is the record's own (`asked`): its worker's mark stays "agent". One
    // asked after an earlier review didn't run is another reviewer's, and shows.
    let ended = |m: Mockup| {
        m.review.is_some_and(|w| {
            matches!(w.state.as_str(), "done" | "off") && w.by.as_deref() == r["by"].as_str()
        })
    };
    if r["state"] == "agent" && state(data, wid).is_some_and(ended) {
        return;
    }
    let line = r["line"].as_str().unwrap_or("");
    let state = match r["state"].as_str() {
        None => "skipped",
        Some("glancing") => "deciding",
        Some("running" | "sending" | "agent") => "reviewing",
        Some("sent") => "fixing",
        // Incomplete after its reviewer ran, rather than never started.
        Some("off") if r["spent"]["ms"].is_u64() => "unfinished",
        Some(s) => s,
    };
    let why = match state {
        "skipped" => Some(r["why"].as_str().unwrap_or("it committed nothing")),
        "off" | "unfinished" => Some(line.split_once(": ").map_or(line, |x| x.1)),
        _ => None,
    };
    let by = r["by"].as_str().filter(|_| state != "skipped");
    let model = by.and_then(|b| model_of(data, b));
    let n = |k: &str| r[k].as_u64().unwrap_or(0) as usize;
    write(data, wid, |was| Review {
        state: state.into(),
        reviewer: model.or_else(|| was.and_then(|w| w.reviewer.clone())),
        by: by.map(String::from),
        why: why.map(String::from),
        findings: n("findings"),
        fixed: n("fixed"),
        rejected: n("rejected_n"),
        waits: (was.and_then(|w| w.waits.clone())).filter(|_| state == "reviewing"),
    });
}

/// The daemon's pass for worker `rid` (its index row): while it reviews a mockup's pick and waits
/// on the user, asking them, or asking its parent who asks them, that review says so. An ask its
/// parent's agent answers itself is no wait of the user's.
pub(crate) fn asking(data: &Path, rid: &str, row: &Value) {
    let live = |l: &workers::Link| l.review["of"].is_string();
    let Some(l) = workers::link(data, rid).filter(live) else {
        return;
    };
    let of = l.review["of"].as_str().unwrap_or("");
    let user = |id: &str| {
        core::fold(&core::session_dir(data, id), true).is_ok_and(|f| {
            (f.fold.turn.as_ref()).is_some_and(|t| t.asks.values().any(|r| r["to"].is_null()))
        })
    };
    let asks = row["worker"]["kind"] == "needsYou" || (row["state"] == "asking" && user(&l.parent));
    let waits = asks.then(|| "Waiting on you: the reviewer asks you something in the chat".into());
    let _one = WRITING.lock().unwrap();
    let Some(mut m) = state(data, of) else {
        return;
    };
    let by = rid;
    let mine = |r: &&mut Review| r.by.as_deref() == Some(by) && r.state == "reviewing";
    if let Some(r) = m.review.as_mut().filter(mine).filter(|r| r.waits != waits) {
        r.waits = waits;
        let _ = save(data, &mut m);
    }
}

/// Reviewer `by`'s model as its chip names it: the routing row's name, else the model's.
fn model_of(data: &Path, by: &str) -> Option<String> {
    let b = workers::link(data, by)?;
    let name = b.ran.get("name").filter(|n| n.is_string());
    name.unwrap_or(&b.ran["model"]).as_str().map(String::from)
}

/// The daemon's pass: a reviewer's name, kept once its record has it, which can be just after
/// its start was mirrored.
pub(super) fn named(data: &Path, m: &mut Mockup) {
    if let Some(r) = m.review.as_mut().filter(|r| r.reviewer.is_none()) {
        r.reviewer = r.by.as_deref().and_then(|b| model_of(data, b));
    }
}

/// With the switch off, a finished Use turn says so in the mockup's status.
pub(crate) fn unswitched(data: &Path, wid: &str, l: &workers::Link, how: &str) {
    if how == "finished" && !l.asked["mockup"].is_null() {
        write(data, wid, |_| Review {
            state: "skipped".into(),
            why: Some("Adversarial review is off in Settings".into()),
            ..Review::default()
        });
    }
}

/// A review the lead asked for with `--reviewing`, the switch off, ended: what it found, or why it
/// didn't finish, on mockup worker `of`'s record, as the switch's own would be.
pub(crate) fn asked(data: &Path, of: &str, rid: &str, findings: Option<u64>, why: Option<&str>) {
    let mine = |r: &Review| r.by.as_deref() == Some(rid) && r.state == "reviewing";
    if !state(data, of)
        .and_then(|m| m.review)
        .is_some_and(|r| mine(&r))
    {
        return;
    }
    write(data, of, |was| Review {
        state: if why.is_some() { "off" } else { "done" }.into(),
        why: why.map(|w| format!("{w}.")),
        findings: findings.unwrap_or(0) as usize,
        waits: None,
        ..was.cloned().unwrap_or_default()
    });
}

/// The record's review, from what it was; saved only when it changed, and only after a pick.
fn write(data: &Path, wid: &str, next: impl FnOnce(Option<&Review>) -> Review) {
    let _one = WRITING.lock().unwrap();
    let Some(mut m) = state(data, wid).filter(|m| m.pick.is_some()) else {
        return;
    };
    let review = Some(next(m.review.as_ref()));
    if review != m.review {
        m.review = review;
        let _ = save(data, &mut m);
    }
}

/// The reviewer's brief beside 4.10's, for a mockup's wired-in pick: it checks the real screen
/// in its browser, in the tab the user watches and can take [mockup-rebuild D23, D41].
pub(crate) fn brief_line(data: &Path, of: &str) -> String {
    let real = state(data, of).and_then(|m| m.real.or_else(|| m.server.and_then(|s| s.url)));
    match real {
        Some(url) => format!(
            "\n\nIt wires the mockup the user picked into the app's real screen, at {url}. Try that screen in your browser: `brigadier browser open {url} --new`. The user watches that tab and may take it over; then wait for them to give it back."
        ),
        None => String::new(),
    }
}

/// Reviewer `rid`'s review of a mockup ended: the tabs it opened close with it, as they were the
/// review's alone. One the user took over, took back or gave it stays theirs.
pub(crate) fn close_tabs(data: &Path, rid: &str, l: &workers::Link) {
    if state(data, l.review["of"].as_str().unwrap_or("")).is_none() {
        return;
    }
    let Ok(now) = crate::tabs::run(data, &["tabs", &l.parent].map(String::from)) else {
        return;
    };
    let id = |t: &Value| t["id"].as_str().unwrap_or("").to_string();
    let mine = |t: &&Value| {
        t["kind"] == "browser"
            && t["driver"] == rid
            && t["given"] != true
            && !crate::browser::paused(&id(t))
    };
    for t in now["tabs"].as_array().into_iter().flatten().filter(mine) {
        let args = ["tabs", &l.parent, "close", &id(t), rid].map(String::from);
        if let Err(e) = crate::tabs::run(data, &args) {
            eprintln!("brigadierd: reviewer {rid}'s tab: {e}");
        }
    }
}

/// Whether a path is one of mockup worker `wid`'s fixture pages, in a `mockup-fixtures` folder,
/// which rule A never counts; code its rounds added elsewhere is real [mockup-rebuild D16 flow 34].
pub(crate) fn fixtures(data: &Path, wid: &str) -> impl Fn(&str) -> bool {
    let mockup = state(data, wid).is_some();
    move |path| mockup && path.split('/').any(|s| s == "mockup-fixtures")
}

/// Mockup worker `wid`'s fixture folders, named `mockup-fixtures` anywhere in its worktree, put in
/// its git exclude so no fixture is ever committed and the pick's page stays after the build
/// [mockup-rebuild D50, flow 34]. The exclude is the repo's own, shared by its worktrees.
pub(super) fn exclude(data: &Path, wid: &str) {
    let Ok(s) = core::load(data, wid) else { return };
    let args = [
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "info/exclude",
    ];
    let Some(path) = workers::git(&s.cwd, &args).map(PathBuf::from) else {
        return;
    };
    let was = fs::read_to_string(&path).unwrap_or_default();
    if was.lines().any(|l| l == "mockup-fixtures/") {
        return;
    }
    let gap = if was.is_empty() || was.ends_with('\n') {
        ""
    } else {
        "\n"
    };
    let _ = (path.parent().map(fs::create_dir_all))
        .unwrap_or(Ok(()))
        .and_then(|_| fs::write(&path, format!("{was}{gap}mockup-fixtures/\n")));
}
