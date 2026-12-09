//! The mockup's one record as this crate reads and writes it: found by its worker, an older
//! build's moved in, its status kept with its worker's turns, and followed for the thread watch.

use super::*;

/// What an older build kept in the worker's own folder, read once and moved to the lead's.
pub(super) fn older_file(data: &Path, wid: &str) -> PathBuf {
    core::session_dir(data, wid).join("mockup.json")
}

/// Worker `wid`'s mockup, if it draws one.
pub(crate) fn state(data: &Path, wid: &str) -> Option<Mockup> {
    let lead = workers::link(data, wid)?.parent;
    record::of_worker(&core::session_dir(data, &lead), wid).or_else(|| moved(data, wid, &lead))
}

/// An older build's record of worker `wid`, as the record it becomes; none for the tab-group
/// build's, which has no rounds.
pub(super) fn moved(data: &Path, wid: &str, lead: &str) -> Option<Mockup> {
    let m: Value = workers::read_json(&older_file(data, wid))?;
    let rounds = m["rounds"].as_array()?;
    let count = m["count"].as_u64().unwrap_or(3).min(3) as usize;
    let mut new = Mockup {
        id: format!("m-{wid}"),
        lead: lead.into(),
        title: m["title"].as_str().unwrap_or("").into(),
        count,
        worker: Some(wid.into()),
        status: Status::Starting,
        draft: Some(m["draft"].clone()).filter(|d| !d.is_null()),
        doing: serde_json::from_value(m["doing"].clone()).ok(),
        real: m["real"].as_str().map(String::from),
        news: m["news"].as_u64().unwrap_or(0),
        sessions: vec![shown(lead, Role::Lead)],
        ..Mockup::default()
    };
    for (i, r) in rounds.iter().enumerate() {
        let mut round = new.round(i + 1, None);
        for v in &mut round.variants {
            let was = (r["variants"].as_array().into_iter().flatten())
                .find(|x| x["letter"] == v.letter.as_str());
            if let Some(x) = was {
                v.name = x["name"].as_str().unwrap_or("").into();
                v.why = x["why"].as_str().map(String::from);
                v.url = x["url"].as_str().map(String::from);
                v.shot = x["shot"].as_str().map(String::from);
            }
        }
        round.sent = r["sent"].as_array().cloned().unwrap_or_default();
        round.all = r["all"].as_str().unwrap_or("").into();
        round.asked = r["asked"].as_bool();
        new.rounds.push(round);
    }
    new.pick = m["picked"].as_str().map(|l| record::Pick {
        round: m["pickedRound"].as_u64().unwrap_or(rounds.len() as u64) as usize,
        letter: l.into(),
        at: 0,
        built: false,
    });
    Some(new)
}

/// Worker `wid`'s record is from the tab-group build: one variant's, no rounds.
pub(super) fn older(data: &Path, wid: &str) -> bool {
    workers::read_json::<Value>(&older_file(data, wid)).is_some_and(|m| !m["rounds"].is_array())
}

pub(super) fn shown(id: &str, role: Role) -> Shown {
    Shown {
        id: id.into(),
        role,
        seen: 0,
    }
}

/// Its worker works: a turn runs, or its brief hasn't gone yet; a dev server it left running isn't drawing.
pub(super) fn working(data: &Path, wid: &str) -> bool {
    core::fold(&core::session_dir(data, wid), true)
        .is_ok_and(|f| !f.fold.turn.is_none() || f.fold.cids.is_empty())
}

/// The user stopped it, and no turn ran since: one asked to go on again draws, its server with it,
/// and its turn's end reads no new stop while its result is still being written [flow 38].
pub(super) fn stopped(data: &Path, wid: &str) -> bool {
    let Some(at) = workers::link(data, wid)
        .filter(|l| l.last["how"] == "stopped")
        .map(|l| l.last["at"].as_u64().unwrap_or(0))
    else {
        return false;
    };
    core::fold(&core::session_dir(data, wid), true).is_ok_and(|f| {
        f.fold.turn.is_none() && !f.fold.ends.values().flatten().any(|e| e.began > at)
    })
}

/// Ended while it waits on a pick, it was stopped, not finished: its card asks no more till it's
/// asked again [flow 38], and its row says so.
pub(super) fn ended(data: &Path, wid: &str) {
    if let Some(mut l) = workers::link(data, wid).filter(|l| l.last["how"] == "finished") {
        (l.last["how"], l.last["at"]) = ("stopped".into(), brigadier_frames::log::now_ms().into());
        let _ = workers::write_json(&core::session_dir(data, wid).join("worker.json"), &l);
    }
}

/// Its status as it is now, then kept whole; an older build's file goes once it's moved. The
/// sessions that show it get their rows' news marks again.
pub(super) fn save(data: &Path, m: &mut Mockup) -> io::Result<()> {
    if let Some(w) = m.worker.clone() {
        m.settle(working(data, &w), stopped(data, &w));
    }
    let lead = core::session_dir(data, &m.lead);
    let was = record::read(&record::path(&lead, &m.id));
    record::write(&lead, m)?;
    if let Some(w) = &m.worker {
        let _ = fs::remove_file(older_file(data, w));
    }
    for s in &m.sessions {
        marks(data, &s.id);
    }
    // A moment its lead's host didn't take stays on the record till it does, so its row isn't lost.
    let mut notes = std::mem::take(&mut m.unsent);
    let had = !notes.is_empty();
    notes.extend(was.map(|was| moments(&was, m)).unwrap_or_default());
    m.unsent = (notes.into_iter())
        .filter(|n| owner::call(data, &m.lead, json!({"op": "note", "data": n})).is_err())
        .collect();
    if had || !m.unsent.is_empty() {
        record::write(&lead, m)?;
    }
    Ok(())
}

/// The moments the record just reached, each a note for its row in the lead's chat: built, a
/// variant failed for good, stopped, couldn't start, ended [mockup-rebuild D46]. Built with no
/// real screen isn't one: its worker's turn may end a moment before it reports the screen.
fn moments(was: &Mockup, m: &Mockup) -> Vec<Value> {
    let new = std::mem::discriminant(&was.status) != std::mem::discriminant(&m.status);
    let phase = match &m.status {
        // Once a pick: a review's or the notes' fix turn after it builds nothing new to tell.
        Status::Built { real: Some(_) } if !was.pick.as_ref().is_some_and(|p| p.built) => "built",
        Status::Stopped { .. } if new => "stopped",
        Status::Failed { .. } if new => "failed",
        Status::Ended if new => "ended",
        _ => "",
    };
    let letter = m.pick.as_ref().map(|p| p.letter.clone());
    let mut notes: Vec<(&str, Option<String>)> = vec![(phase, letter)];
    // A variant's fixes just ran out in the newest round.
    if let (Some(r), Some(old)) = (m.last(), was.rounds.get(m.rounds.len().wrapping_sub(1))) {
        for v in r.variants.iter().filter(|v| v.over()) {
            if !(old.variants.iter()).any(|o| o.letter == v.letter && o.over()) {
                notes.push(("lost", Some(v.letter.clone())));
            }
        }
    }
    let mut notes: Vec<Value> = (notes.into_iter().filter(|n| !n.0.is_empty()))
        .map(|(phase, letter)| json!({"phase": phase, "letter": letter}))
        .collect();
    // Its review reached an outcome: who reviewed it and what it found, being fixed, or why there
    // was none, as the record says (D74: the thread tells how the review went).
    let said = |x: &Mockup| {
        (x.review.as_ref())
            .filter(|r| {
                ["fixing", "done", "skipped", "off", "unfinished"].contains(&r.state.as_str())
            })
            .map(|r| r.state.clone())
    };
    if let Some(r) = m
        .review
        .as_ref()
        .filter(|_| said(m).is_some() && said(m) != said(was))
    {
        notes.push(
            json!({"phase": "reviewed", "state": r.state, "reviewer": r.reviewer, "why": r.why,
            "findings": r.findings, "fixed": r.fixed, "rejected": r.rejected}),
        );
    }
    for note in &mut notes {
        (note["event"], note["id"]) = ("mockup".into(), json!(m.worker));
    }
    notes
}

/// The mockups session `id` shows: the ones offered in it, and the ones it opened from another
/// session (`opened`, its fold's).
pub(crate) fn shown_in(data: &Path, id: &str, opened: &[String]) -> Vec<Mockup> {
    let mut all = record::all(&core::session_dir(data, id));
    for w in opened {
        if !all.iter().any(|m| m.worker.as_ref() == Some(w))
            && let Some(m) = state(data, w)
        {
            all.push(m);
        }
    }
    all
}

/// Session `id`'s row marks: the newest mockup news it hasn't seen in that mockup's tab, else 0,
/// and whether one it shows is at work, drawing while its lead is idle too [mockup-rebuild D7].
pub(super) fn marks(data: &Path, id: &str) {
    let dir = core::session_dir(data, id);
    let opened = core::fold(&dir, true).map_or(vec![], |f| f.fold.mockups.opened);
    let shown = shown_in(data, id, &opened);
    let busy = (shown.iter()).any(|m| {
        matches!(
            m.status,
            Status::Starting | Status::Drawing { .. } | Status::Building { .. } | Status::Reviewing
        )
    });
    if busy != dir.join(BUSY).exists() && dir.join("session.json").exists() {
        let _ = if busy {
            core::write_atomic(&dir.join(BUSY), b"")
        } else {
            fs::remove_file(dir.join(BUSY))
        };
    }
    let news = (shown.iter())
        .filter(|m| m.unseen(id))
        .map(|m| m.news.max(1))
        .max()
        .unwrap_or(0);
    let was = fs::read_to_string(dir.join(NEWS)).ok();
    if was.as_deref().map(str::trim) != Some(&news.to_string()) && dir.join("session.json").exists()
    {
        let _ = core::write_atomic(&dir.join(NEWS), news.to_string().as_bytes());
    }
}

/// The daemon's pass for mockup worker `wid`: its status follows its worker's turns, an older
/// build's record moves to the lead, and a round's pick card its lead's host missed goes again.
pub(crate) fn pass(data: &Path, wid: &str) {
    let Some(was) = state(data, wid) else {
        return;
    };
    let _one = WRITING.lock().unwrap();
    let Some(mut m) = state(data, wid) else {
        return;
    };
    let fresh = older_file(data, wid).exists();
    m.settle(working(data, wid), stopped(data, wid));
    super::review::named(data, &mut m);
    let round = m.rounds.len();
    let due = m.pick.is_none() && m.all_in() && m.last().is_some_and(|r| r.asked == Some(false));
    if due {
        ready(data, wid, &mut m, round, true);
    }
    super::serve::watch(data, wid, &mut m);
    if fresh || m != was || !m.unsent.is_empty() {
        let _ = save(data, &mut m);
    }
    super::check::due(data, wid, &m);
}

/// `brigadier mockup status [--of <id|worker>] --json`: the record as every surface shows it, for
/// the lead, a session that reuses it, or its worker.
pub(super) fn status(data: &Path, me: &str, of: Option<String>) -> Value {
    let all = match state(data, me) {
        Some(m) => vec![m],
        None => {
            let opened = core::fold(&core::session_dir(data, me), true)
                .map_or(vec![], |f| f.fold.mockups.opened);
            shown_in(data, me, &opened)
        }
    };
    let all: Vec<Mockup> = match of.as_deref().map(str::trim) {
        Some(o) => all
            .into_iter()
            .filter(|m| m.id == o || m.worker.as_deref() == Some(o))
            .collect(),
        None => all,
    };
    if all.is_empty() {
        return refuse("No mockup here.");
    }
    let text = (all.iter())
        .map(|m| {
            let s = serde_json::to_value(&m.status).unwrap_or_default();
            // A new direction's round says its step: a direction round or a flow round.
            let step = match m.last().and_then(|r| r.step) {
                Some(record::Step::Direction) => " · a direction round",
                Some(record::Step::Flow) => " · a flow round",
                None => "",
            };
            format!(
                "{} \"{}\" ({}): {}{step}",
                m.id,
                m.title,
                m.worker.as_deref().unwrap_or("no worker"),
                s
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    json!({"ok": true, "mockups": all, "text": text})
}

/// The files the watch of a session follows: its mockups', so a write shows at once.
#[derive(Default)]
pub struct Watch {
    paths: Vec<PathBuf>,
    stamps: Vec<Option<SystemTime>>,
    sent: bool,
}

impl Watch {
    /// The mockups session `id` shows, when any changed since the last call (the first always).
    /// Its own folder of them is followed too, which each write and each new offer touches;
    /// `look`: find the files again, as one may have been opened from another session since.
    pub fn changed(
        &mut self,
        data: &Path,
        id: &str,
        opened: &[String],
        look: bool,
    ) -> Option<Vec<Mockup>> {
        let first = !self.sent;
        if look || first {
            let dir = core::session_dir(data, id);
            let mut paths: Vec<PathBuf> = (fs::read_dir(record::dir(&dir))
                .into_iter()
                .flatten()
                .flatten())
            .map(|e| e.path())
            .chain([record::dir(&dir)])
            .collect();
            for w in opened {
                if let Some(m) = state(data, w).filter(|m| m.lead != id) {
                    paths.push(record::path(&core::session_dir(data, &m.lead), &m.id));
                }
            }
            paths.sort();
            self.paths = paths;
        }
        let stamps: Vec<Option<SystemTime>> = (self.paths.iter())
            .map(|p| fs::metadata(p).and_then(|m| m.modified()).ok())
            .collect();
        if !first && stamps == self.stamps {
            return None;
        }
        if !look && !first {
            return self.changed(data, id, opened, true);
        }
        (self.stamps, self.sent) = (stamps, true);
        Some(shown_in(data, id, opened))
    }
}

/// The lead's cards on this mockup's rounds, up to `rounds`, stop asking, answered by `how`, and
/// the record says so, so a card still up elsewhere takes nothing more. Kept on the record till
/// its lead's host takes them, sent with the save that follows.
pub(crate) fn settle_cards(m: &mut Mockup, rounds: usize, how: &str) {
    let wid = m.worker.clone().unwrap_or_default();
    let mut ids: Vec<String> = (1..=rounds).map(|r| format!("{PICK}{wid}-{r}")).collect();
    // A round asked again has a card of its own too.
    for c in (m.cards.iter_mut()).filter(|c| c.round.is_some_and(|r| r <= rounds)) {
        if c.answered.is_none() && !ids.contains(&c.id) {
            ids.push(c.id.clone());
        }
        c.answered.get_or_insert_with(|| how.into());
    }
    for card in ids {
        (m.unsent).push(json!({"event": "mockup", "phase": "answered", "id": card, "choice": how}));
    }
}
