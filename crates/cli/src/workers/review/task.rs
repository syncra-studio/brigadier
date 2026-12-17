//! What a review is of: the task and its commits, in the worker's own worktree or, a folder chat's,
//! in each repository it claimed [D494].

use super::*;

/// The commits to review in one worktree: the repository by its name, "" for the worker's own.
pub(super) struct Span {
    pub repo: String,
    pub base: String,
    pub head: String,
    /// Its worktree's folder.
    pub at: String,
}

/// Each worktree `wid` commits in: its repository's name, its record's folder and its path.
fn trees(data: &Path, wid: &str) -> Vec<(String, std::path::PathBuf, String)> {
    let dir = core::session_dir(data, wid);
    let cwd = core::load(data, wid).map_or(String::new(), |s| s.cwd);
    if core::worktrees::lands(&dir).ok().flatten().is_some() {
        return vec![(String::new(), dir, cwd)];
    }
    (core::folder::claims(&dir).into_iter())
        .filter_map(|(name, rec)| {
            let at = core::worktrees::folder(&rec)?.display().to_string();
            Some((name, rec, at))
        })
        .collect()
}

/// Code files its edit steps changed outside every folder it commits in, in a git repository: work
/// none of its commits hold, as in a worktree it made itself (#923). Those of the turns that ended
/// after `since` (ms; 0 for all), carried and fix turns too. Paths whole.
pub(super) fn outside(data: &Path, wid: &str, f: &Fold, since: u64) -> Vec<String> {
    // Its real place, `..` and links resolved, so a path can't pass for one inside by its words.
    let real = |p: &Path| {
        let file = p.file_name().map(|n| n.to_owned());
        let parent = p.parent().and_then(|d| std::fs::canonicalize(d).ok());
        let path = std::fs::canonicalize(p)
            .ok()
            .or_else(|| parent.zip(file).map(|(d, n)| d.join(n)));
        let s = path.map_or(String::new(), |p| p.display().to_string());
        match cfg!(windows) {
            true => s.replace('\\', "/").to_lowercase(),
            false => s,
        }
    };
    // Its recorded worktrees and its own folder (a no-project worker's scratch), not all of its
    // session's: a second worktree it adds there is still outside.
    let cwd = core::load(data, wid).map_or(String::new(), |s| s.cwd);
    let mine: Vec<String> = (trees(data, wid).into_iter().map(|(_, _, at)| at))
        .chain([cwd.clone()])
        .filter(|m| !m.is_empty())
        .map(|m| real(Path::new(&m)))
        .filter(|m| !m.is_empty())
        .map(|m| m.trim_end_matches('/').to_string() + "/")
        .collect();
    let edited: std::collections::BTreeSet<&String> = (f.ends.values().flatten())
        .filter(|e| e.at > since)
        .flat_map(|e| &e.edited)
        .collect();
    let mut tops = std::collections::HashMap::<std::path::PathBuf, Option<String>>::new();
    (edited.into_iter())
        .filter_map(|p| {
            // A relative one as its CLI named it, from where it works.
            let path = Path::new(&cwd).join(p);
            let at = real(&path);
            if !path.is_absolute() || at.is_empty() || mine.iter().any(|m| at.starts_with(m)) {
                return None;
            }
            let dir = path.parent()?.to_path_buf();
            let top = (tops.entry(dir.clone()))
                .or_insert_with(|| {
                    git(
                        &dir.display().to_string(),
                        &["rev-parse", "--show-toplevel"],
                    )
                })
                .clone()?;
            // Its kind by its place in its repository, not by the folders above that.
            let rel = at
                .strip_prefix(&(real(Path::new(&top)) + "/"))
                .unwrap_or(&at);
            // Where it is, not as named: its reviewer works from another folder.
            core::git::needs::counts(&top, rel).then(|| path.display().to_string())
        })
        .collect()
}

/// The card's line for all its `outside` edits, or "".
pub(crate) fn elsewhere(data: &Path, wid: &str, f: &Fold) -> String {
    let out = outside(data, wid, f, 0);
    let n = match out.len() {
        0 => return String::new(),
        1 => "1 file".into(),
        n => format!("{n} files"),
    };
    format!(
        "It also edited {n} outside its folder, which this card doesn't count: {}.\n",
        few(&out)
    )
}

/// "`a.rs`, `b.rs` and 3 more": the first few of `paths`.
pub(crate) fn few(paths: &[String]) -> String {
    let shown: Vec<String> = paths.iter().take(3).map(|p| format!("`{p}`")).collect();
    match paths.len().saturating_sub(3) {
        0 => shown.join(", "),
        n => format!("{} and {n} more", shown.join(", ")),
    }
}

/// What a review starting as `review` is of: its commits since, and its edits outside its folder
/// since its last review (its first: all of them).
pub(super) fn new_work(
    data: &Path,
    wid: &str,
    review: &Value,
    f: &Fold,
) -> (Vec<Span>, Vec<String>) {
    let since = review["asked"].as_u64().unwrap_or(0);
    (
        spans(data, wid, &review["since"]),
        outside(data, wid, f, since),
    )
}

/// Its commits past where `since` left each worktree (`heads`), or where it began.
pub(super) fn spans(data: &Path, wid: &str, since: &Value) -> Vec<Span> {
    (trees(data, wid).into_iter())
        .filter_map(|(repo, rec, at)| {
            let began = core::worktrees::lands(&rec).ok().flatten()?.base_commit;
            let since = since[repo.as_str()].as_str();
            let base = since.map_or(began.clone(), String::from);
            let head = git(&at, &["rev-parse", "HEAD"])?;
            let range = git(&at, &["rev-list", &format!("{base}..{head}")])?;
            // Its own commits only: merges or rebases onto others' work start no review [O18 N2, D65 Q3].
            let own = crate::workers::result::own(&at, &began);
            let mine = |c: &str| own.as_ref().is_none_or(|o| o.iter().any(|m| m == c));
            range.lines().any(mine).then_some(Span {
                repo,
                base,
                head,
                at,
            })
        })
        .collect()
}

/// Whether the switch reviews `spans` of `wid`'s `turn`, by rule A from the commits
/// [beat-competitors D35, D46, D56]; commits git can't read are reviewed.
pub(super) fn needs(
    data: &Path,
    wid: &str,
    turn: &str,
    spans: &[Span],
    f: &Fold,
    out: &[String],
) -> Need {
    let read: Option<Vec<_>> = spans.iter().map(|s| read(data, wid, s)).collect();
    let Some(read) = read else {
        return Need::Review("its commits couldn't be read".into());
    };
    let said = last_of_turn(data, wid, turn);
    let need = core::git::needs::needs(&read, f.runs.last.as_ref(), said.as_deref());
    // What it changed elsewhere isn't in its commits: never a skip or a quick look of those alone.
    match out {
        [] => need,
        _ if matches!(need, Need::Review(_)) => need,
        out => Need::Review(format!(
            "it edited code outside its own branch: {}",
            few(out)
        )),
    }
}

/// One span's commits as rule A and the quick look read them; None where git can't.
pub(super) fn read(_data: &Path, _wid: &str, s: &Span) -> Option<core::git::needs::Span> {
    core::git::needs::span(&s.repo, &s.at, &s.base, &s.head)
}

/// Where each of its worktrees is now, for `spans` after the next ask, and when (ms).
pub(super) fn heads(data: &Path, wid: &str) -> (Value, Value) {
    let heads = trees(data, wid).into_iter().filter_map(|(repo, _, at)| {
        let head = git(&at, &["rev-parse", "HEAD"])?;
        Some((repo, Value::from(head)))
    });
    (
        Value::Object(heads.collect()),
        brigadier_frames::log::now_ms().into(),
    )
}

/// The commits a session is at, by repository as `heads`; without a worktree, its folder's.
fn at(data: &Path, id: &str) -> Value {
    let heads = heads(data, id).0;
    if heads.as_object().is_some_and(|h| !h.is_empty()) {
        return heads;
    }
    let cwd = core::load(data, id).map_or(String::new(), |s| s.cwd);
    json!({"": git(&cwd, &["rev-parse", "HEAD"])})
}

/// Every model a session's work may be by, each `{agent, model}`: its start's and each one an input
/// of its log ran on, so a review is by another company than all of them [bugfix-1112 D399, D32 a].
pub(super) fn authors(spec: &core::Spec) -> Vec<Value> {
    let start = json!({"agent": spec.backend, "model": spec.model.as_deref().unwrap_or("")});
    let mut out = vec![start];
    let _ = core::read(&spec.dir, |i| {
        if i["kind"] != "input" {
            return;
        }
        let agent = i["backend"]
            .as_str()
            .filter(|b| !b.is_empty())
            .unwrap_or(&spec.backend);
        let a = json!({"agent": agent, "model": i["setup"]["model"].as_str().unwrap_or("")});
        if !out.contains(&a) {
            out.push(a);
        }
    });
    out
}

/// What its parent or the user asked it after `since` (ms), or after its brief where that's none.
fn asked_since(data: &Path, wid: &str, l: &Link, since: Option<u64>) -> String {
    let mut asked = vec![];
    let _ = core::read(&core::session_dir(data, wid), |i| {
        let e = core::archive::entry(i, String::new());
        asked.extend(e.filter(|e| e.from == "user" || (e.from == "peer" && e.who == l.parent)));
    });
    let words: Vec<String> = (asked.iter().skip(since.is_none() as usize))
        .filter(|e| since.is_none_or(|at| e.ts > at))
        .map(|e| {
            // Without the line a peer's message opens with.
            let own = e
                .text
                .starts_with("[From session")
                .then(|| e.text.split_once("]\n\n"));
            own.flatten()
                .map_or(e.text.trim(), |x| x.1.trim())
                .to_string()
        })
        .collect();
    match words.is_empty() {
        true => String::new(),
        false => format!(
            "\n\nIt was asked since, and only what it did for this is new:\n{}",
            cut(words.join("\n\n"), 6 << 10)
        ),
    }
}

/// `start --reviewing <id>|session "<brief>"` for session `me` [D3026]: the reviewed task and its
/// done-when, its commits by `base..head`, never its summary or transcript; the agent's brief,
/// then the fixed one. Refusals and the authors of `session` are proposed.
pub(crate) fn plan(
    data: &Path,
    me: &str,
    of: &str,
    given: &str,
    flags: &dyn Fn(&str) -> Option<String>,
) -> Result<Plan, Value> {
    let named = ["--job", "--effort", "--retry"];
    if let Some(f) = named.into_iter().find(|f| flags(f).is_some()) {
        return Err(refuse(&format!(
            "--reviewing takes no {f}: a review runs on your Review job, on another agent and company than the author's."
        )));
    }
    let p = planned(data, me, of, given, flags)?;
    apart(data, me, &p.authors, flags)?;
    Ok(p)
}

/// A review's own `--agent` or `--model`, taken only on another agent and of another company than
/// every author's, as the Review job's entries are [D385, bugfix-1112 D399]: a company that can't
/// be told is never taken for another one.
fn apart(
    data: &Path,
    me: &str,
    authors: &[Value],
    flags: &dyn Fn(&str) -> Option<String>,
) -> Result<(), Value> {
    let (agent, model) = (flags("--agent"), flags("--model"));
    if agent.is_none() && model.is_none() {
        return Ok(());
    }
    // A model alone runs on your own agent, as any start's does.
    let agent = match agent {
        Some(a) => a,
        None => {
            let spec = core::load(data, me).map_err(|e| refuse(&e.to_string()))?;
            let f = core::fold(&spec.dir, true).map_err(|e| refuse(&e.to_string()))?;
            crate::models::next_agent(&spec, &f.fold).to_string()
        }
    };
    let model = model.unwrap_or_default();
    let maker = |a: &str, m: &str| core::adapters::get(a).and_then(|x| x.maker(m));
    let named = match model.as_str() {
        "" => agent.clone(),
        m => format!("{m} on {agent}"),
    };
    let Some(made) = maker(&agent, &model) else {
        return Err(refuse(&format!(
            "{named}'s company can't be told, so it can't review: name another agent, or its --model too."
        )));
    };
    let author = |a: &Value| {
        let (aa, am) = (
            a["agent"].as_str().unwrap_or(""),
            a["model"].as_str().unwrap_or(""),
        );
        aa == agent || maker(aa, am).is_none_or(|x| x == made)
    };
    match authors.iter().any(author) {
        true => Err(refuse(&format!(
            "{named} is on its author's agent or of its company: a review runs on another agent and company than the author's."
        ))),
        false => Ok(()),
    }
}

fn planned(
    data: &Path,
    me: &str,
    of: &str,
    given: &str,
    flags: &dyn Fn(&str) -> Option<String>,
) -> Result<Plan, Value> {
    let switch = flags(SWITCH).is_some();
    // The user asked for it reviewed again: a fresh job, never joined [D168].
    let again = flags("--again").is_some();
    let mut mark = json!({"of": of, "switch": switch});
    if let Some(id) = flags(plan::PLAN) {
        let at = flags(plan::OF).unwrap_or_else(|| me.to_string());
        (mark["plan"], mark["plan_of"]) = (id.clone().into(), at.clone().into());
        let p = plan::plan_of(data, &at, mark)?;
        let key = job::key_of(&["plan", &at, &id, &p.brief]);
        return job::reserve(data, me, p, key, "plan", vec![], false);
    }
    let given = match given.trim() {
        "" => String::new(),
        g => format!("\n\nFrom the session that asked for this review:\n{g}"),
    };
    if of == "session" {
        let spec = core::load(data, me).map_err(|e| refuse(&e.to_string()))?;
        // A night's task is its done list as the user agreed it, not the lead's [D3026].
        let o = core::overnight::load(&spec.dir);
        let night = (o.night() && !o.items.is_empty()).then(|| {
            let list = (o.items.iter().enumerate())
                .map(|(i, it)| format!("\n{}. {}", i + 1, it.title))
                .collect::<String>();
            format!("Its done list:{list}")
        });
        let task = link(data, me).map(|l| l.brief).or(night);
        if task.is_none() && given.is_empty() {
            return Err(refuse(
                "`brigadier start --reviewing session \"<plan>\"` needs the plan or work to review, in quotes: your session has no brief of its own.",
            ));
        }
        // Its authors are every model the session ran [D385, §6, bugfix-1112 D399].
        let authors = authors(&spec);
        let task = task.map_or(String::new(), |t| {
            format!("\n\nIts task, as it was given:\n{}", t.trim_end())
        });
        let facts = format!(
            "It is of {}'s plan or merged work; your worktree is at its current head.{task}{given}{}",
            core::share::title(&spec),
            checked(&[(
                String::new(),
                spec.cwd.clone(),
                at(data, me)[""].as_str().unwrap_or_default().into()
            )])
        );
        let brief = format!(
            "Review {}\n\n{} {BRIEF}",
            facts.trim_start_matches("It is "),
            core::adapters::review::ADVERSE
        );
        let title = "Adversarial review".into();
        let heads = at(data, me);
        let key = job::key_of(&["session", me, given.trim(), &heads.to_string()]);
        (mark["heads"], mark["task"]) = (heads.clone(), facts.into());
        let base = heads[""].as_str().map(String::from);
        let p = Plan {
            brief,
            title,
            base,
            authors,
            mark,
        };
        return job::reserve(data, me, p, key, "agent", vec![], again);
    }
    let Some(l) = link(data, of).filter(|l| l.parent == me && moves(l)) else {
        return Err(refuse(
            "--reviewing takes one of your own workers, by its id, or `session`.",
        ));
    };
    // A review of it under way: this ask joins it, never a second reviewer [D18, #925].
    let state = l.review["state"].as_str().unwrap_or("");
    // Its turn ended and its result is held for the review, so it has no `last` yet.
    if !switch && !again && state == "running" {
        let find = l.review["by"].as_str().and_then(|b| link(data, b));
        if let Some(mut job) = find.and_then(|f| job::of(data, &f)) {
            job::consume(data, &mut job, me, "agent");
            return Err(job::joined(data, &mut job, me));
        }
    }
    if !switch && state == "glancing" {
        let mut a = l.clone();
        let mut wants = a.review["wants"].as_array().cloned().unwrap_or_default();
        if !wants.iter().any(|w| w == me) {
            wants.push(me.into());
        }
        a.review["wants"] = wants.into();
        let _ = save(data, of, &a);
        return Err(
            json!({"ok": true, "id": null, "existing": true, "text": format!(
                "A quick look is deciding whether {of}'s change needs a review; your ask makes it one, never a second. Its findings come to you when it ends; end your turn."
            )}),
        );
    }
    let waits = matches!(state, "running" | "glancing");
    if !switch && (l.last.is_null() || waits) {
        return Err(refuse(&format!(
            "{of} hasn't ended. Wait for its result, then review it."
        )));
    }
    // Its commits are read in its folder.
    crate::workers::bring_back(data, of)
        .map_err(|e| refuse(&format!("Couldn't bring {of}'s folder back: {e}")))?;
    // The agent's own review is of all its work.
    let spans = match switch {
        true => spans(data, of, &l.review["since"]),
        false => spans(data, of, &Value::Null),
    };
    let fold = core::fold(&core::session_dir(data, of), true).map(|f| f.fold);
    // As its commits: what came since its last review for the switch's, all for the agent's.
    let since = (l.review["asked"].as_u64()).filter(|_| switch);
    let out = fold.map_or(vec![], |f| outside(data, of, &f, since.unwrap_or(0)));
    if spans.is_empty() && out.is_empty() {
        return Err(refuse(&format!("Nothing to review: {of} made no commits.")));
    }
    let mut work = String::new();
    for s in &spans {
        let (base, head) = (&s.base, &s.head);
        work += &match s.repo.as_str() {
            "" => format!(
                "Its work is the commits {base}..{head}; your worktree is checked out at {head}: `git log -p {base}..{head}`."
            ),
            name => {
                let repo = format!("'{}'", name.replace('\'', r"'\''"));
                format!(
                    "In {name}, its work is the commits {base}..{head}: `brigadier repo {repo}`, then there `git checkout --detach {head}` and `git log -p {base}..{head}`.\n"
                )
            }
        };
    }
    if !out.is_empty() {
        work += &format!(
            "\nIt also edited these files outside its folder, which no commit above holds; review them where they are: {}.",
            out.iter()
                .map(|p| format!("`{p}`"))
                .collect::<Vec<_>>()
                .join(", ")
        );
    }
    // After an earlier review or skip: what came since is what this one is of.
    let later = switch && l.review["asked"].is_u64();
    let since = match later {
        false => String::new(),
        true => asked_since(data, of, &l, l.review["asked"].as_u64()),
    };
    let facts = format!(
        "It is of {} ({of}). Its task, as it was given:\n{}{since}\n\n{}{given}{}{}",
        l.title,
        l.brief.trim_end(),
        work.trim_end(),
        line::rejected(&l.review["rejected"]),
        checked(
            &(spans.iter())
                .map(|s| (s.repo.clone(), s.at.clone(), s.head.clone()))
                .collect::<Vec<_>>()
        )
    );
    let brief = format!(
        "Review the work {}\n\n{} {BRIEF}",
        facts.trim_start_matches("It is "),
        core::adapters::review::ADVERSE
    );
    let authors = match core::load(data, of) {
        Ok(spec) => authors(&spec),
        Err(_) => vec![json!({"agent": l.ran["agent"], "model": l.ran["model"]})],
    };
    let title = format!("Review {}", l.title);
    let heads = spans
        .iter()
        .map(|s| (s.repo.clone(), s.head.clone().into()));
    mark["heads"] = Value::Object(heads.collect());
    (mark["task"], mark["outside"]) = (facts.into(), json!(out));
    mark["spans"] = (spans.iter())
        .map(|s| json!({"repo": s.repo, "base": s.base, "head": s.head, "at": s.at}))
        .collect();
    let Some(key) = job::key("code", "", &spans, &out) else {
        return Err(refuse(&format!("{of}'s commits couldn't be read.")));
    };
    mark["rejected"] = l.review["rejected"].clone();
    // The switch's reviewer works at an effort its change's size scales, never always high.
    if switch {
        let read: Option<Vec<_>> = spans.iter().map(|s| read(data, of, s)).collect();
        let size = read.map_or(0, |r| core::git::needs::size(&r));
        mark["effort"] = core::git::needs::effort(size).into();
    }
    let p = Plan {
        brief,
        title,
        // Its own worktree's head; a folder chat's reviewer takes each repository itself.
        base: (spans.first())
            .filter(|s| s.repo.is_empty())
            .map(|s| s.head.clone()),
        authors,
        mark,
    };
    let how = if switch { "switch" } else { "agent" };
    let wants = l.review["wants"].as_array().cloned().unwrap_or_default();
    job::reserve(data, me, p, key, how, wants, again)
}

/// The checks already kept at the reviewed commits, `(folder in the checkout, commit)` each: run
/// again as written from the reviewer's worktree, each reuses its result [D45, D149]. Proposed.
/// `at`: each repository's name, its worktree and head; names prefix the lines when there are several.
fn checked(at: &[(String, String, String)]) -> String {
    let lines: Vec<String> = (at.iter())
        .flat_map(|(repo, dir, head)| {
            let named = at.len() > 1 && !repo.is_empty();
            (crate::check::kept_at(Path::new(dir), head).into_iter())
                .map(move |l| if named { format!("in {repo}, {l}") } else { l })
        })
        .collect();
    match lines.is_empty() {
        true => String::new(),
        false => format!(
            "\n\nAlready run with `brigadier check` at this exact commit: {}. Where a finding needs one, run that command through `brigadier check` from that folder of your worktree: on the same files it prints the kept result instead of running again.",
            lines.join("; ")
        ),
    }
}
