//! The end of a night. Its agent says it's done, or gets nowhere: Brigadier runs the checks at the
//! last commit, then one fresh agent uses the result as the user would and says what it saw. What's
//! broken goes back once; then the night ends with whatever is true. Each step is kept (`Over`), so
//! it always settles, and a restart goes on from the last.

use super::agent::Call;
use super::{no, page, png, sentence};
use crate::workers::{self, Link};
use crate::{models, routing, switching};
use brigadier_core::fold::{End, Fold};
use brigadier_core::overnight::{Overnight, Tried, change, load};
use brigadier_core::{self as core, Spec, standing::extensions};
use brigadier_frames::log;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::Path;
use std::{fs, io};

/// Turns in a row that brought nothing new, at which what there is gets handed over.
const GIVE_UP: u64 = 5;
/// Proposed: how long a move to another account has before a night out of credit ends.
const MOVE_MS: u64 = 5 * 60_000;
/// Agents that try one round: the second takes only what the first never got to.
const RUNS: usize = 2;
const MOVED: &str = "The night has moved on: end your turn.";
pub(super) const LATER: &str = " It was fixed after that, but not tried again.";

/// What no wait and no retry gets past: the night ends on it at once, and says so.
pub(super) fn fatal(
    data: &Path,
    spec: &Spec,
    state: &str,
    f: &Fold,
    ended: u64,
) -> Option<&'static str> {
    // The user lets it move to another account: that has its time first.
    // shortcut: another account's own later reset isn't waited for.
    let moves = || {
        let agent = models::next_agent(spec, f);
        switching::wants(data, agent, "limited", f.limit_on.as_deref())
            && log::now_ms() < ended + MOVE_MS
    };
    let full = || core::os::free_bytes(&spec.dir).is_some_and(|b| b < 64 << 20);
    Some(match state {
        "sign_in" => "Its agent was signed out, so the night ended early.",
        "out_of_credits" if f.resets.is_none() && !moves() => {
            "Its account ran out of credit, so the night ended early."
        }
        "failed" if !Path::new(&spec.cwd).is_dir() => {
            "Its folder is gone, so the night ended early."
        }
        "failed" if full() => "This computer’s disk is full, so the night ended early.",
        _ => return None,
    })
}

/// Whether it got nowhere, and is handed over as it stands. New is a choice logged, a part left, a
/// builder done, the user's own word, or a file the night hadn't changed yet; never one more
/// review, nor one more commit on the same files: those went round for hours.
pub(super) fn stuck(data: &Path, spec: &Spec, o: &Overnight, f: &Fold) -> io::Result<bool> {
    let (dir, id, t) = (&spec.dir, &spec.id, &o.tries);
    let builds = |r: &workers::Record| r.review.is_null() && r.asked["skill"].is_null();
    let built = (workers::records(data, id).iter())
        .filter(|r| r.at >= o.since && r.state == "started" && builds(r))
        .filter(|r| workers::over(data, id, &r.wid))
        .count();
    // shortcut: outside git only choices, parts left and builders count.
    let git = |args: &[&str]| workers::git(&spec.cwd, args).unwrap_or_default();
    let since = format!("{}..", o.head.as_deref().unwrap_or("HEAD").trim());
    let committed = git(&["log", "--name-only", "--format=", &since]);
    let edited = git(&["diff", "--name-only", "HEAD"]);
    let files: BTreeSet<&str> = (committed.lines().chain(edited.lines()))
        .filter(|l| !l.is_empty())
        .collect();
    let left = o.items.iter().filter(|i| i.left.is_some()).count();
    let mark = format!("{} {left} {built} {}", o.decided.len(), files.len());
    let ran = |e: &&End| e.at > t.at && e.at != u64::MAX && matches!(&*e.how, "done" | "stopped");
    let (at, same) = match mark != t.mark || f.heard > t.at {
        true => (log::now_ms(), 0),
        false => (t.at, f.ends.values().flatten().filter(ran).count() as u64),
    };
    if (at, same) != (t.at, t.same) {
        change(dir, |o| {
            (o.tries.mark, o.tries.at, o.tries.same) = (mark, at, same);
            Ok(())
        })?;
    }
    let busy = super::at_work(data, id);
    if same < GIVE_UP || busy.iter().any(builds) {
        return Ok(false);
    }
    for r in busy {
        workers::stop(data, id, &r.wid);
    }
    hand_over(dir).map(|()| true)
}

pub(super) fn hand_over(dir: &Path) -> io::Result<()> {
    change(dir, |o| {
        if o.night() {
            o.hand_over();
        }
        Ok(())
    })
}

/// What the night does next: leave it so long (ms), send back what's broken, or end.
pub(super) enum Next {
    Wait(u64),
    Fix,
    End,
}

/// The round a trying agent is started for.
fn mark(o: &Overnight) -> String {
    format!("{}-{}", o.since, o.over.as_ref().map_or(0, |v| v.round))
}

/// Keeps a step's outcome, while the night still stands where the step began.
fn keep(dir: &Path, was: &Overnight, f: impl FnOnce(&mut Overnight)) -> io::Result<()> {
    change(dir, |o| {
        if o.night() && o.handed() && mark(o) == mark(was) {
            f(o);
        }
        Ok(())
    })
}

/// The next step of a night handed over, its agent and workers all between turns.
pub(super) fn next(data: &Path, id: &str, spec: &Spec, o: &Overnight) -> io::Result<Next> {
    let Some(over) = &o.over else {
        return Ok(Next::Wait(0));
    };
    let Some(failed) = &over.failed else {
        let mut by: Vec<String> = (workers::below(data, id).into_iter())
            .map(|r| r.wid)
            .collect();
        by.push(id.into());
        let failed = crate::check::broke(Path::new(&spec.cwd), &by, &spec.dir);
        keep(&spec.dir, o, |o| {
            if let Some(v) = &mut o.over {
                v.failed = Some(failed);
            }
        })?;
        return Ok(Next::Wait(0));
    };
    let mine = mark(o);
    let runs: Vec<_> = (workers::records(data, id).into_iter())
        .filter(|r| r.asked["skill"]["tries"] == mine.as_str())
        .collect();
    if (runs.iter()).any(|r| !workers::over(data, id, &r.wid)) {
        return Ok(Next::Wait(5_000));
    }
    let open = o.open();
    if !open.is_empty() && runs.len() < RUNS {
        let Err(why) = start(data, id, spec, o, runs.is_empty()) else {
            return Ok(Next::Wait(5_000));
        };
        let round = over.round;
        keep(&spec.dir, o, |o| {
            for at in open {
                let item = &mut o.items[at];
                item.tried = Some(match item.tried.take() {
                    Some(t) => Tried {
                        text: t.text + LATER,
                        round,
                        ..t
                    },
                    None => Tried {
                        how: "couldnt".into(),
                        text: sentence(&format!("no agent could start to try it: {why}")),
                        picture: None,
                        round,
                    },
                });
            }
        })?;
        return Ok(Next::Wait(0));
    }
    let broken = (o.items.iter())
        .any(|i| i.left.is_none() && i.tried.as_ref().is_some_and(|t| t.how == "broken"));
    Ok(match over.round == 0 && (broken || !failed.is_empty()) {
        true => Next::Fix,
        false => Next::End,
    })
}

/// The user's job for driving what the result is used in, as its lead is told it: a simulator or the
/// desktop where that's on and its builder or a part names it, else a browser.
fn drives(data: &Path, spec: &Spec, o: &Overnight) -> Option<String> {
    let on = extensions::on(data);
    let mut text = o.over.as_ref().map_or(String::new(), |v| v.said.clone());
    for at in o.open() {
        text += &format!("\n{}", o.items[at].title);
    }
    let text = text.to_lowercase();
    let on = |id: &str| on.iter().any(|x| x == id);
    let words: &[&str] =
        if on("simulators") && (text.contains("simulator") || text.contains("emulator")) {
            &["simulator", "emulator"]
        } else if on("computer-use") && text.contains("desktop") && page(&spec.dir).is_none() {
            &["computer"]
        } else {
            &["browser", "computer"]
        };
    routing::job_for(data, words)
}

/// A fresh agent on what's still to try, in the session's own folder: on the user's job for driving
/// what it's used in where that has room, else on the session's own agent.
fn start(data: &Path, id: &str, spec: &Spec, o: &Overnight, first: bool) -> Result<(), String> {
    let f = core::fold(&spec.dir, true).map_err(|e| e.to_string())?.fold;
    let agent = models::next_agent(spec, &f).to_string();
    let mut ways: Vec<Vec<(&str, String)>> = vec![];
    if let Some(job) = drives(data, spec, o).filter(|j| first && !j.starts_with('<')) {
        ways.push(vec![("--job", job)]);
    }
    if !routing::on(data) {
        ways.push(vec![("pinned", String::new())]); // its own model
    } else if let Some(model) = routing::default_model(data, id, &agent) {
        ways.push(vec![
            ("--agent", agent),
            ("--model", model),
            ("pinned", String::new()),
        ]);
    }
    let mut why = "there's no model to run it on".to_string();
    for mut flags in ways {
        flags.push(("--title", "Trying it out".into()));
        flags.push(("--skill", json!({"tries": mark(o)}).to_string()));
        let flag = |k: &str| (flags.iter().find(|(f, _)| *f == k)).map(|(_, v)| v.clone());
        let r = workers::ours(data, id, &brief(spec, o), &flag);
        if r["ok"] == true {
            // The closing words so far went in its brief: only its own stand from here.
            let clear = |o: &mut Overnight| {
                if let Some(v) = &mut o.over {
                    v.words.clear();
                }
            };
            return keep(&spec.dir, o, clear).map_err(|e| e.to_string());
        }
        why = r["error"].as_str().unwrap_or("it didn't start").into();
    }
    Err(why)
}

/// How the agent that tries it says what it saw of a part.
pub(super) const TRIED: &str = "brigadier overnight tried <n> works|broken|couldnt \"<what you did and what you saw, in one sentence>\" [--picture <its screenshot's file name>]";

fn brief(spec: &Spec, o: &Overnight) -> String {
    let over = o.over.clone().unwrap_or_default();
    let part = |at: usize| {
        let (i, mut part) = (&o.items[at], o.part(at));
        if let Some(t) = &i.tried {
            part += &format!("\n   It was broken: {}", t.text);
        }
        if let Some(l) = &i.left {
            part += &format!("\n   Its builder left it, so see for yourself: {}", l.why);
        }
        part
    };
    let parts: Vec<String> = o.open().into_iter().map(part).collect();
    let mut so_far = String::new();
    if over.round > 0 {
        so_far +=
            "\nThis was tried once already, and its builder has worked on what was broken since.";
    }
    if !over.words.is_empty() {
        so_far += &format!(
            "\nWhat the user would read so far: “{}” Your closing words replace it, so say them of the whole.",
            over.words
        );
    }
    let said = match over.said.as_str() {
        "" => "They didn't say: find out from the project.",
        said => said,
    };
    let page = page(&spec.dir).map_or(String::new(), |url| format!("\nIt runs at {url}."));
    let on = extensions::on(&core::data_of(spec));
    let extensions = extensions::words("try", &on).concat();
    let may = match o.may.is_empty() {
        true => String::new(),
        false => format!(", beyond what the user said yes to: {}", o.may.join("; ")),
    };
    format!(
        "The user handed a job over for the night and is away. Another agent did the work in this folder and says it's done. You use the result the way the user would and say what you saw: they read it in the morning. You never saw the work being done, so trust only what you see.

The parts to try:
{}
{so_far}
How to open or run it, in its builder's words: {said}{page}

Use it only where its own users do: a page with `brigadier browser`{extensions}, a command by running it (`brigadier help browser` says how, and so on). Use the last version: what runs or was built may be older than the last change, so unless it follows the files by itself, build it and start your own with `brigadier preview`, under a new name. Go through each part for real, from start to end. Reading code, a build or a passing test isn't using it. Change nothing here: no edit, no commit. Pay, send, publish or delete nothing real{may}. Never ask, not even with `ask-secret`: nobody answers. If the project gives a test card, type it in yourself.

After each part, at once:
{TRIED}
Take a picture of each part that can be seen, with that part in it. `couldnt` is for what can't be tried from here, with why.

Last, once:
brigadier overnight tried \"<one or two sentences: does it work, and how you went through it>\"
Then close the page you opened and end your turn.

The user reads your sentences as they are. Write them as you'd tell a friend who uses it, like “You can export your notes now, and opening old ones still works. I exported two and found everything in them.” Leave out your tools, files, addresses, and what you didn't need.",
        parts.join("\n")
    )
}

/// What was found broken, as its agent is told it, once.
pub(super) fn fix(o: &Overnight) -> String {
    let parts = (o.items.iter().enumerate()).filter_map(|(at, i)| {
        let t = (i.tried.as_ref()).filter(|t| t.how == "broken" && i.left.is_none())?;
        Some(format!("- {}: {}", o.part(at), t.text))
    });
    let checks = (o.over.iter().filter_map(|v| v.failed.as_ref()).flatten())
        .map(|(check, end)| format!("- {check} fails at your last commit:\n{end}"));
    let list: Vec<String> = parts.chain(checks).collect();
    format!(
        "another agent used what you handed over, as the user would, and found this:\n{}\nFix it, commit and restart what runs, then run `brigadier overnight done` again and end your turn. What can't be fixed, leave with --left \"<n>: <why>\". This is its one fix: after it a fresh agent tries only these again, so start none for that, and the night ends",
        list.join("\n")
    )
}

/// What the agent that uses the result says: of a part, by its number, or its closing words.
pub(super) fn tried(data: &Path, me: &str, l: &Link, call: &Call) -> io::Result<String> {
    let dir = core::session_dir(data, &l.parent);
    let mine = |o: &Overnight| {
        let here = o.night() && o.handed() && l.asked["skill"]["tries"] == mark(o).as_str();
        here.then_some(()).ok_or_else(|| no(MOVED))
    };
    mine(&load(&dir))?;
    let still = |o: &Overnight| {
        let open: Vec<String> = (o.open().into_iter()).map(|at| o.part(at)).collect();
        (!open.is_empty()).then(|| format!("Kept. Still to try: {}", open.join("; ")))
    };
    match call.said[..] {
        [n, how @ ("works" | "broken" | "couldnt"), text] => {
            let picture = call.one("--picture");
            let picture = picture
                .map(|p| keep_picture(data, me, &dir, &p))
                .transpose()?;
            let bare = picture.is_none() && how != "couldnt";
            let said = change(&dir, |o| {
                mine(o)?;
                let (all, round) = (o.items.len(), o.over.as_ref().map_or(0, |v| v.round));
                let n = n.trim_end_matches('.').parse::<usize>().ok();
                let Some(n) = n.filter(|n| (1..=all).contains(n)) else {
                    return Err(no(&format!("Name the part by its number, 1 to {all}.")));
                };
                o.items[n - 1].tried = Some(Tried {
                    how: how.into(),
                    text: sentence(text),
                    picture,
                    round,
                });
                Ok(still(o).unwrap_or_else(|| "Kept. That was the last part: now your closing words, `brigadier overnight tried \"…\"`, then end your turn.".into()))
            })?;
            Ok(match bare {
                true => {
                    said + " No picture came with this one: if it can be seen on a screen, take one and say it again with --picture."
                }
                false => said,
            })
        }
        [words] if words.parse::<usize>().is_err() => change(&dir, |o| {
            mine(o)?;
            if let Some(v) = &mut o.over {
                v.words = sentence(words);
            }
            Ok(still(o).unwrap_or_else(|| {
                "Kept. Close the page you opened, if any, and end your turn now.".into()
            }))
        }),
        _ => Err(no(
            "Say `brigadier overnight tried <n> works|broken|couldnt \"<what you saw>\"`, or your closing words alone, in one pair of quotes.",
        )),
    }
}

/// The agent's screenshot, kept with the session's attachments, as its morning shows it.
fn keep_picture(data: &Path, me: &str, lead: &Path, file: &str) -> io::Result<Value> {
    let mut path = Path::new(&core::load(data, me)?.cwd).join(file);
    // By its name alone too, or a path mistyped: they are long, and its tools save all here.
    if !path.is_file()
        && let Some(name) = path.file_name()
    {
        let mine = core::session_dir(data, me);
        let saved = ["browser", "simulator", "computer"].map(|tool| mine.join(tool).join(name));
        path = (saved.into_iter().find(|p| p.is_file())).unwrap_or(path);
    }
    let bytes = fs::read(&path).map_err(|e| no(&format!("That picture can't be read: {e}.")))?;
    let Some((width, height)) = core::message::size(&bytes) else {
        return Err(no("That file isn't a picture."));
    };
    let seen = png::inspect(&bytes);
    if seen.valid && seen.blank {
        return Err(no(
            "That picture is blank: take it again, or leave --picture out.",
        ));
    }
    let id = core::images::plain(&brigadier_frames::system::uuid());
    let name = core::images::keep(lead, &id, &path)?;
    Ok(json!({"attachment": id, "name": name, "width": width, "height": height}))
}
