//! The lead's offer: its card, born with the record, and the user's answer, which starts the
//! mockup worker, skips it, or reuses another session's.

use super::*;
use brigadier_core::message::answers::Answers;
use std::sync::atomic::{AtomicU64, Ordering};

/// The card's counts: "1 variant", "2 variants", "3 variants"; shown largest first [mockup-rebuild D75].
const COUNTS: [&str; 3] = ["1 variant", "2 variants", "3 variants"];

/// An older card's row that opened the field; the words typed are the answer, never this.
const OTHER: &str = "Other…";

pub(super) const REUSE: &str = "Reuse the other build";

/// The card's kinds, its two tiles: a new direction, or the change from the app (the default).
pub(super) const DIRECTION: &str = "New direction";
pub(super) const FROM_APP: &str = "From my app";

/// The offer's card: `mockup-<record id>`.
pub(super) const OFFER: &str = "mockup-";

/// The calls waiting on an offer's pick, by session and record id; a restart loses only the wait.
pub(super) static WAITERS: LazyLock<Mutex<HashMap<String, Sender<String>>>> =
    LazyLock::new(Mutex::default);

/// The design guide every mockup worker gets, in our own words.
const GUIDE: &str = "Design guide: one main action a screen; a clear order of importance, so the eye knows where to look first; a small palette, neutrals and one accent colour; no box inside a box; no decoration that carries no meaning; the app's real words, never filler text; the platform's own conventions and touch sizes (44 points on iOS, 48 dp on Android); the same title size on every screen; and every variant visibly different from the others. When an interface-design skill is installed (`brigadier skill` lists them), use it. The project's smallest-change rule is for wiring the pick in, never for how far a variant explores.";

/// The guide a mockup from the app gets: GUIDE without its own palette and type, since the look is
/// the app's and only layout and flow differ.
const KIT: &str = "Design guide: one main action a screen; a clear order of importance, so the eye knows where to look first; no box inside a box; no decoration that carries no meaning; the app's real words, never filler text; and every variant visibly different from the others in layout and flow, never in look. When an interface-design skill is installed (`brigadier skill` lists them), use it for layout only.";

/// The mockup worker's brief after the change [D2056, D2059]: from the app, fixture pages from the
/// repo's own components with fake data in its dev server; a new direction, free pages of one key
/// screen each. Each named variant is reported live, with our design guide and the user's words.
pub(super) fn brief(m: &Mockup, served: bool) -> String {
    let count = m.count;
    let n = match count {
        1 => "one named variant (A)".into(),
        _ => format!("{count} named variants ({})", LETTERS[..count].join(", ")),
    };
    let what = &m.what;
    let theirs = theirs(&m.said, &m.refs);
    let tail = "Report every variant before you say anything about picking, then end your turn: never sleep or poll waiting for the user. The user sees them side by side as pictures in the mockup's tab, one live at a time.";
    let doing =
        "Before each step, tell the user in a few words what it is, so the tab doesn't sit silent:";
    let status = "`brigadier mockup status --json` shows the mockup as the user sees it now.";
    let check = "Brigadier loads the page itself before the user sees it and answers with what it found: a page that fails to load or logs console errors stays drawing while you fix it and report it again; after two fixes fail, it shows as failed.";
    if m.kind == Kind::Direction {
        return format!(
            "{what}{theirs}\n\n[mockup] You draw the user's mockup of a new direction for this: {n}, the number the user picked, whatever number the change above names. You are not bound to this repo's components or its current look: each variant is a different named direction (its type, colour, shape, and what it is modelled on), using the app's real words, steps and rules with fake data. Round 1 draws one key screen per variant, the screen that sets the tone, never the whole flow. Write each as one self-contained HTML file, its CSS and script inline and images as data: URLs, since it gets no network, in a folder named `mockup-fixtures` (git ignores them here, so never commit or force-add them), and report it with `brigadier mockup --round 1 --variant A --name \"<the direction's name>\" --why \"<what sets it apart: type, colour, shape, what it is modelled on>\" --file <its path>`. For a native app with no pages to serve, these are pictures of the screen at the device's size (393×852 for an iPhone, 412×915 for an Android phone), drawn as those --file pages, not the app itself. Change no real screen. {check} {tail} {doing} `brigadier mockup --doing \"Reading the app\"`, `--doing \"Drawing B\"`. When the user goes with a direction, you are told to draw the rest of the flow in it, as the next round; only after that is it wired into the app. {status}\n\n{GUIDE}"
        );
    }
    // Brigadier's own server, or one the worker starts as before; one-file pages only with no dev server [mockup-rebuild D8].
    let (server, doing_first, none) = match served {
        true => (
            "(Brigadier runs it for you and tells you its address once it answers; don't start, stop or restart a server yourself, except when Brigadier tells you its own start failed: then serve the pages yourself with exactly `brigadier preview mockup -- '<the dev command>'`)",
            "Reading the code",
            "",
        ),
        false => (
            "(start it with `brigadier preview` if it isn't running, so it stays up while the user looks)",
            "Starting the dev server",
            " Only when the project has no dev server: write each variant as one self-contained HTML file instead, its CSS and script inline and images as data: URLs, since it gets no network, and report it with `--file <its path>` in place of `--url`. For a native app with no pages to serve, these are pictures of the screen at the device's size (393×852 for an iPhone, 412×915 for an Android phone), not the app itself.",
        ),
    };
    format!(
        "{what}{theirs}\n\n[mockup] You draw the user's mockup of this change before it is built: {n}, the number the user picked, whatever number the change above names. Build each as a fixture page from this repo's own components with fake data, served by the project's dev server {server}, one page per variant.{none} A variant has to look like the app itself: start from the real screen this change touches, render its own components and the app's kit with fake data, inside the app's real shell where the screen sits in one, with the app's own styles and theme. Write no stylesheet, colour, type or stand-in component of your own; where the kit lacks a part, compose it from the kit. Before you report a page, open it beside the real screen with `brigadier browser`, take a screenshot of each, and fix what doesn't match the app. Keep the fixture code apart from the app's real screens, in folders named `mockup-fixtures`: git ignores them here, so never commit or force-add them. Change no real screen yet. As each variant's page works, report it with its page: `brigadier mockup --round 1 --variant A --name \"<a name of two words or so>\" --why \"<one line: what it tries>\" --url <its page>`. {check} {tail} {doing} `brigadier mockup --doing \"{doing_first}\"`, `--doing \"Drawing B\"`, `--doing \"Fixing your notes on A\"`. Their notes come as messages, each naming the round to report next; Build tells you which variant to wire in. {status}\n\n{KIT}"
    )
}

/// A new record's id, `m-<ms>`, not yet taken in session `dir` nor given to an offer before in this
/// process, so two offers in the same millisecond, in one session or two, never share one.
pub(super) fn new_id(dir: &Path) -> String {
    static LAST: AtomicU64 = AtomicU64::new(0);
    // Past `floor` and every id given before.
    let next = |floor: u64| {
        let was = LAST.try_update(Ordering::SeqCst, Ordering::SeqCst, |l| {
            Some(l.max(floor) + 1)
        });
        was.map_or(floor + 1, |l| l.max(floor) + 1)
    };
    let mut at = next(brigadier_frames::log::now_ms() - 1);
    while record::path(dir, &format!("m-{at}")).exists() {
        at = next(at);
    }
    format!("m-{at}")
}

/// The key of the call waiting on session `me`'s offer `id`.
fn wait_key(me: &str, id: &str) -> String {
    format!("{me}/{id}")
}

/// The card, "Want a mockup first?" 3 variants · 2 variants · 1 variant and a field open from the
/// start, for a count, a skip or a direction [mockup-rebuild D75], with Reuse when another session drew it [D2055], and the wait for its pick; what the pick did comes back. The record is born here, so the card
/// still starts the mockup after the wait or a restart.
pub(super) fn offer(
    data: &Path,
    me: &str,
    base: Mockup,
    reuse: Option<Reuse>,
    here: &dyn Fn() -> bool,
    taken: &[String],
) -> Value {
    let id = new_id(&core::session_dir(data, me));
    let card = format!("{OFFER}{id}");
    let mut options: Vec<Value> = COUNTS.iter().rev().map(|c| json!({"label": c})).collect();
    if let Some(r) = &reuse {
        let title = state(data, &r.worker).map_or(String::new(), |m| m.title);
        options.push(json!({"label": REUSE,
            "description": format!("Opens {}'s mockup, from your other session", if title.is_empty() { "its" } else { &title })}));
    }
    // `field`: the field is open from the start with this hint, and the words typed are the answer.
    let item = json!({"text": base.what, "options": options, "recommended": null, "multiSelect": false,
        "field": "Or say how many, or skip it and just build"});
    // `held`: its card offers only these answers and the field, no Skip of its own. `offer`: the
    // card the app draws [new flow], its kinds and counts, answered [kind, count, the user's words].
    let offer = json!({"kinds": [FROM_APP, DIRECTION], "counts": [1, 2, 3, 4, 5, 6], "skip": SKIP,
        "reuse": reuse.as_ref().map(|_| REUSE)});
    let request = json!({"id": card, "title": "Want a mockup first?", "items": [item], "held": true,
        "offer": offer});
    let mut m = Mockup {
        id: id.clone(),
        count: 3,
        sessions: vec![shown(me, Role::Lead)],
        cards: vec![Card {
            id: card.clone(),
            kind: CardKind::Offer,
            round: None,
            session: me.into(),
            answered: None,
        }],
        reuse,
        ..base
    };
    if let Err(e) = save(data, &mut m) {
        return refuse(&format!("The user couldn't be asked: {e}"));
    }
    forget(&core::session_dir(data, me), taken);
    let (to, answer) = mpsc::channel();
    WAITERS.lock().unwrap().insert(wait_key(me, &id), to);
    let note = json!({"event": "mockup", "phase": "asked", "id": card, "request": request});
    if let Err(e) = owner::call(data, me, json!({"op": "note", "data": note})) {
        WAITERS.lock().unwrap().remove(&wait_key(me, &id));
        let _ = fs::remove_file(record::path(&core::session_dir(data, me), &id));
        return refuse(&format!("The user couldn't be asked: {e}"));
    }
    let until = Instant::now() + crate::cards::WAIT;
    while here() && Instant::now() < until {
        if let Ok(text) = answer.recv_timeout(Duration::from_millis(500)) {
            return json!({"ok": true, "text": text});
        }
    }
    WAITERS.lock().unwrap().remove(&wait_key(me, &id));
    json!({"ok": true, "text": "No pick yet: the card stays up and the pick comes as a message. End your turn; don't build the change or ask about it until then, and don't tell the user to pick: they may do it before you finish."})
}

/// The user's pick on offer `request` of session `id`: Yes starts the mockup worker, Skip says
/// build it, Reuse opens the other session's mockup. The call that asked hears it, else a message.
/// `given` as `sent`: a card's typed words come as a draft, never a bare answer.
pub(crate) fn answered(
    data: &Path,
    id: &str,
    request: &str,
    given: &Answers,
    sent: Option<&[Value]>,
) -> io::Result<Value> {
    // An offer's kind, its own option set, apart from its count, skip or words.
    let kinds = [DIRECTION, FROM_APP];
    let said = || given.said.iter().filter_map(Value::as_str);
    let kind = said().find(|s| kinds.contains(s));
    let choice = said().find(|s| !kinds.contains(s)).unwrap_or("");
    if let Some(on) = request.strip_prefix(PICK) {
        // Typed "Use A" is words, not Use A; they go to the worker as its agent reads them.
        let typed = sent.and_then(|a| a.first()).is_some_and(Value::is_object);
        let told = given.told.first().and_then(Value::as_str).filter(|_| typed);
        // Its answer as given: the offer's kinds mean nothing on a round's card.
        let answer = said().next().unwrap_or("");
        return super::which::from_card(data, id, on, answer, told);
    }
    let dir = core::session_dir(data, id);
    let _one = WRITING.lock().unwrap();
    let offered = (request.strip_prefix(OFFER))
        .and_then(|rid| record::read(&record::path(&dir, rid)))
        .filter(|m| m.status == Status::Offered && !answered_offer(m));
    let Some(mut m) = offered else {
        settle(data, id, request, choice)?;
        return Ok(json!({"ok": false, "error": "gone",
            "message": "This offer is from an older build of Brigadier. Ask the agent again."}));
    };
    let reuse = m.reuse.clone().filter(|_| choice == REUSE);
    // A kind alone draws the card's first count; the card's own counter, 1 to 6, with its kind.
    let count = (COUNTS.iter().position(|c| *c == choice).map(|i| i + 1))
        .or_else(|| {
            kind.and(choice.trim().parse().ok())
                .filter(|n| (1..=6).contains(n))
        })
        .or_else(|| (choice.is_empty() && kind.is_some()).then_some(3));
    match kind {
        Some(DIRECTION) => m.kind = Kind::Direction,
        Some(_) => m.kind = Kind::App,
        None => {}
    }
    // The field's words: anything typed, never an older card's Other… itself or a Reuse that isn't offered.
    let words = (count.is_none() && reuse.is_none() && ![SKIP, OTHER, REUSE].contains(&choice))
        .then(|| choice.trim())
        .filter(|w| !w.is_empty());
    if count.is_none() && reuse.is_none() && words.is_none() && choice != SKIP {
        return Ok(
            json!({"ok": false, "error": "invalid", "message": "Pick one of the card's answers."}),
        );
    }
    let took = match kind {
        Some(k) if !choice.is_empty() => format!("{choice} · {k}"),
        Some(k) => k.to_string(),
        None => choice.to_string(),
    };
    settled(data, id, request, &took, words.is_some())?;
    if let Some(c) = m.cards.iter_mut().find(|c| c.id == request) {
        c.answered = Some(took.clone());
    }
    let text = match (choice, reuse) {
        _ if let Some(words) = words => {
            // The lead starts it from the words, with the count they name; the record keeps them,
            // verbatim, for the mockup the lead starts next.
            m.said.push(words.into());
            save(data, &mut m)?;
            // The kind picked on the card is theirs; else the offer's, unless their words change it.
            let kind = match kind {
                Some(DIRECTION) => "with --direction, as they picked a new direction on the card",
                Some(_) => "without --direction, as they picked from the app on the card",
                None if m.kind == Kind::Direction => {
                    "with --direction as offered, unless their words ask to keep the app's own look"
                }
                None => {
                    "with --direction only if their words ask for a new look, style, direction or redesign"
                }
            };
            format!(
                "The user answered \"Want a mockup first?\" with their own words: \"{words}\". If they want no mockup, answer in plain words anything they ask and build the change now, with no second offer. Else if they ask something or didn't follow the offer, answer that first, in plain words, and offer it again. Otherwise start the mockup from them now: `brigadier mockup \"<the change, with what else they asked for>\" --title \"{}\" --answer {} --count <the number of variants they name, at most 6, else 3>`, {kind}, and --ref <link or image file> for each one they gave. Brigadier gives its worker their words as they wrote them.",
                m.title, m.id
            )
        }
        (SKIP, _) => {
            m.status = Status::Skipped;
            save(data, &mut m)?;
            format!(
                "The user skipped the mockup of {}: build the change now.",
                m.title
            )
        }
        (_, Some(r)) => {
            // The offer becomes the other mockup's: this session shows that one.
            let _ = fs::remove_file(record::path(&dir, &m.id));
            let mut other = state(data, &r.worker).unwrap_or_default();
            if !other.sessions.iter().any(|s| s.id == id) {
                other.sessions.push(shown(id, Role::Reuse));
            }
            // Opened first, so the save's row mark finds it in this session's fold.
            open(data, id, &r.worker, other.count);
            if !other.id.is_empty() {
                save(data, &mut other)?;
            }
            format!(
                "The user reuses the mockup session {} already drew of this ({}): it opened in its own tab. Its variants' code is on that mockup worker's branch ({}); the variant the user picks there with Build is wired into {}'s branch by that worker. Don't build the change yourself.",
                r.session,
                if other.title.is_empty() {
                    "its mockup"
                } else {
                    &other.title
                },
                r.worker,
                r.session
            )
        }
        _ => {
            // The card's words, with its kind and count: the worker gets them verbatim.
            let typed = (given.told.get(2).and_then(Value::as_str)).map(str::trim);
            m.said
                .extend(typed.filter(|w| !w.is_empty()).map(String::from));
            m.count = count.unwrap_or(3);
            m.rounds = vec![m.round(1, None)];
            start(data, &mut m)?
        }
    };
    if let Some(waiter) = WAITERS.lock().unwrap().remove(&wait_key(id, &m.id))
        && waiter.send(text.clone()).is_ok()
    {
        return Ok(json!({"ok": true}));
    }
    // Into the turn that runs, else one of its own: a turn that ended takes it as its next message.
    let text = format!("[decision] {text}");
    crate::control::tell(data, id, &format!("{request}.decision"), &text, true);
    Ok(json!({"ok": true}))
}

/// A mockup the user's own words already asked for, with its count ("show me 3 options"): no card,
/// its worker starts now [mockup-rebuild D16 flow 4].
pub(super) fn begin(data: &Path, me: &str, base: Mockup, count: usize, taken: &[String]) -> Value {
    let _one = WRITING.lock().unwrap();
    let mut m = Mockup {
        id: new_id(&core::session_dir(data, me)),
        count,
        sessions: vec![shown(me, Role::Lead)],
        ..base
    };
    m.rounds = vec![m.round(1, None)];
    match start(data, &mut m) {
        Ok(text) => {
            forget(&core::session_dir(data, me), taken);
            json!({"ok": true, "text": text})
        }
        Err(e) => refuse(&format!("The mockup couldn't start: {e}")),
    }
}

/// The card shows its answer and stops waiting on the user.
pub(super) fn settle(data: &Path, id: &str, request: &str, choice: &str) -> io::Result<()> {
    settled(data, id, request, choice, false)
}

/// `typed`: the field's own words, which the chat shows as the user's (D74).
fn settled(data: &Path, id: &str, request: &str, choice: &str, typed: bool) -> io::Result<()> {
    let note = json!({"event": "mockup", "phase": "answered", "id": request, "choice": choice, "typed": typed});
    owner::call(data, id, json!({"op": "note", "data": note})).map(|_| ())
}

/// The mockup worker, on the user's own "Mockups" job, else "Write code" [D555], at the parent's
/// level [D313], counted as any worker [D196]; its tab opens behind [D2066].
pub(super) fn start(data: &Path, m: &mut Mockup) -> io::Result<String> {
    let (title, count) = (m.title.clone(), m.count);
    let job = crate::routing::mockup_job(data);
    let flags = |k: &str| match k {
        "--job" => Some(job.clone()),
        "--title" => Some(title.clone()),
        "--mockup" => Some(count.to_string()),
        _ => None,
    };
    let serves = serve::how(data, &m.lead);
    let r = workers::ours(data, &m.lead, &brief(m, serves.is_some()), &flags);
    let Some(wid) = r["id"].as_str().filter(|_| r["ok"] == true) else {
        let why = r["error"]
            .as_str()
            .or(r["message"].as_str())
            .unwrap_or("")
            .to_string();
        m.status = Status::Failed { why: why.clone() };
        save(data, m)?;
        return Ok(format!(
            "The user wants a mockup first, but its worker couldn't start: {why} Tell the user."
        ));
    };
    m.worker = Some(wid.into());
    m.status = Status::Starting;
    m.server = serves.map(|_| record::Server::default());
    save(data, m)?;
    if let Some(how) = serves {
        serve::start(data, wid, how);
    }
    open(data, &m.lead, wid, count);
    let n = if count == 1 {
        "1 variant".to_string()
    } else {
        format!("{count} variants")
    };
    let from = match m.kind {
        Kind::App => "from the repo's components",
        Kind::Direction => "as new directions, one key screen each",
    };
    Ok(format!(
        "The user wants a mockup first: mockup worker {title} ({wid}), on the job \"{job}\", draws {n} of it {from}, live in its tab. Nothing is drawn yet: end your turn with one line saying the mockup is being drawn in its tab, and don't tell the user to pick, compare or press anything; Brigadier asks them when a round is ready. Don't build the change yourself: the variant the user then chooses is wired in by that worker, and its result comes to you then. `brigadier mockup status --json` shows where it is."
    ))
}

/// Worker `wid`'s mockup in a tab of its own, behind the one in front [D2066], and its row in the
/// chat, "Plan card mockup · drawing 3 variants · Open" [D2055, D560].
pub(super) fn open(data: &Path, me: &str, wid: &str, count: usize) {
    let tab = format!("t-{}", crate::control::new_cid());
    let args = ["tabs", me, "open", &tab, "mockup", wid, "--behind"];
    let _ = crate::tabs::run(data, &args.map(String::from));
    let note = json!({"event": "mockup", "phase": "started", "id": wid, "count": count});
    let _ = owner::call(data, me, json!({"op": "note", "data": note}));
}
