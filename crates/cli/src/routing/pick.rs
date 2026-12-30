//! The resolver: a worker's model and account from its job, by quota where the user lets it
//! [D2037, D2040, D2041, D51, D375, D387].

mod next;
pub(crate) use next::next;

use super::place::{account_for, fell_back, place, signed_out};
use super::receipt::label;
use super::rules::resolve_effort;
use super::*;

/// A worker's pick [D2037]: what it runs, and what its `ran` keeps beside that for its life (its
/// job, the account's name and quota at the start, and the next-entry note) [D2041, D3018]; with
/// `hold` set when its job is out [D2028].
pub(crate) struct Pick {
    pub agent: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub account: Option<String>,
    pub ran: Value,
    pub hold: Value,
}

/// Why a Review entry is passed by as its author's [D385, bugfix-1112 D399].
const SAME_AGENT: &str = "is on its author's agent";
const SAME_COMPANY: &str = "is of its author's company";
const NO_COMPANY: &str = "is of a company that can't be told from its author's";

/// An entry's or an author's company; None where it can't be told.
fn maker(e: &Value) -> Option<&'static str> {
    adapters::get(str_of(e, "agent"))?.maker(str_of(e, "model"))
}

/// Review's entries by who wrote the work: those on another agent and of another company [D385],
/// then another company's on the author's agent, then its company's other models [D40], each in job
/// order; and the author's own, or of a company that can't be told [D399], passed by.
pub(super) fn reviewers(
    groups: &[Value],
    list: Vec<Value>,
    authors: &[Value],
) -> (Vec<Value>, Vec<Value>, Vec<Value>) {
    let other = |e: &Value| {
        let m = maker(e);
        let apart = |a: &Value| {
            a["agent"] != e["agent"] && maker(a).is_some_and(|x| m.is_some_and(|m| m != x))
        };
        m.is_some() && authors.iter().all(apart)
    };
    let (others, own): (Vec<_>, Vec<_>) = list.into_iter().partition(other);
    // One agent can run several companies' models: `other` passed these by for their agent alone.
    let near = |e: &Value| {
        let m = maker(e);
        m.is_some() && (authors.iter()).all(|a| maker(a).is_some() && maker(a) != m)
    };
    let (mut next, own): (Vec<_>, Vec<_>) = own.into_iter().partition(near);
    let same = |e: &Value| {
        (authors.iter()).any(|a| maker(a).is_some() && maker(a) == maker(e))
            && (authors.iter()).all(|a| maker(a).is_some() && !jobs::one_model(groups, a, e))
    };
    let (mut same, own): (Vec<_>, Vec<_>) = own.into_iter().partition(same);
    same.iter_mut()
        .for_each(|e| e["same_company"] = true.into());
    next.extend(same);
    (others, next, own)
}

/// Which of the board's agents worker `l` is.
pub(super) fn board_of(l: &workers::Link) -> Option<String> {
    l.asked["board"].as_str().map(String::from)
}

/// The board's agents come last to their chat's own model, which runs there already.
fn add_chats_own(list: &mut Vec<Value>, parent: &Spec, f: &Fold) {
    let mine = models::next_agent(parent, f);
    let own = (f.models.get(mine)).or(parent.model.as_ref().filter(|_| parent.backend == mine));
    if let Some(m) = own
        && !(list.iter()).any(|e| e["agent"] == mine && e["model"] == m.as_str())
    {
        list.push(json!({"agent": mine, "model": m, "effort": null, "chats_own": true}));
    }
}

/// The entry that ran past those before it, in its note's words.
fn next_in(e: &Value, job: Option<&str>) -> String {
    match job {
        _ if e["chats_own"] == true => "this chat's own model ran".into(),
        Some(job) => format!("the next in {job} ran"),
        None => "the next agent's default model ran".into(),
    }
}

/// Where the agent finds the models that make images.
const DRAWING: &str = "`brigadier models` marks the ones that make images.";

/// The pick for a worker of `parent` [D339, D387]: the agent's `--model` when it's allowed
/// (refused with the reason otherwise, never replaced), else its `--job`'s order; the first entry
/// with an account that has room, a later one with a note [D375]. A start naming neither is
/// refused with the user's jobs. `--agent` takes the job's entries on it, else its
/// default model; `--effort` applies to the entry taken [D392 P4]. Runs under the data dir's lock,
/// so the reservation it makes is seen by the next. A review's (`review`: its authors, each
/// `{agent, model}`) is the Review job's first entry on another agent and of another company, at
/// its effort, high where it names none; it never holds. None with room, another company's on the
/// author's agent runs next, then the job's entries of its author's company but not its model,
/// fresh and told so, labelled same company [D40]; none placed, it doesn't run [D385, D3026, bugfix-1112 D399]. A company
/// that can't be told is never taken for another one. With Routing off, all but a review's runs on
/// `off::entry`, or as the user named it, refused or held with its reason, never replaced.
pub(crate) fn resolve(
    data: &Path,
    me: &str,
    parent: &Spec,
    f: &Fold,
    flags: &dyn Fn(&str) -> Option<String>,
    wid: &str,
    review: Option<&[Value]>,
) -> Result<Pick, Value> {
    let refuse = |m: &str| workers::refuse(m);
    let effort = flags("--effort");
    // Image work goes only to a model that makes images, in the Images job's order [D298].
    let images = flags("--images").is_some();
    let _one = lock(data).map_err(|e| refuse(&e.to_string()))?;
    let groups = groups(data, Some(me));
    let t = table(data, &groups);
    let rules = t["rules"].as_array().cloned().unwrap_or_default();
    let all = t["jobs"].as_array().cloned().unwrap_or_default();
    // An agent's own start names --title; retries, reviews, skill runs and `new` don't [D50].
    let own = flags("--title").is_some() && flags("pinned").is_none() && review.is_none();
    let mine = models::next_agent(parent, f).to_string();
    let off = review.is_none() && t["on"] == false;
    // A board's own start names its job, as the user's list for it when Routing is on.
    if off && own && flags("--job").is_some() && flags("board").is_none() {
        return Err(refuse(
            "The user turned Routing off, so there are no jobs: leave out --job, and the worker runs on your own model.",
        ));
    }
    let (agent, model, routed, unasked) =
        super::asked::check(data, parent, &groups, &all, flags, (own, images), &mine)?;
    let asked = if review.is_some() {
        Some(jobs::REVIEW.into())
    } else if off {
        None
    } else {
        flags("--job").or(routed.clone())
    };
    let job = (asked.as_deref().and_then(|j| jobs::named(&all, j)))
        .filter(|j| review.is_some() || !jobs::is_system(j))
        .cloned();
    if review.is_none()
        && !images
        && !off
        && (job.is_none() && (asked.is_some() || model.is_none()))
    {
        return Err(refuse(&jobs::refusal(&jobs::said(data, &all))));
    }
    let name = job.as_ref().map(|j| str_of(j, "name").to_string());
    let job_id = job.as_ref().map(|j| str_of(j, "id").to_string());
    // Its authors' companies, else their agents' names, for the why lines.
    let mut by: Vec<String> = vec![];
    for a in review.into_iter().flatten() {
        let name = maker(a).or(adapters::get(str_of(a, "agent")).map(|x| x.short_label()));
        let name = name.unwrap_or(str_of(a, "agent")).to_string();
        if !by.contains(&name) {
            by.push(name);
        }
    }
    let mut passed = false;
    // The Review entries passed by as their author's, and why.
    let mut own_why: Vec<(String, &str)> = vec![];
    // The switch's reviewers already tried, for the next one's why line.
    let mut tried: Vec<String> = vec![];
    let source = if off {
        None
    } else if images {
        jobs::by_id(&all, jobs::IMAGES_ID).or_else(|| jobs::named(&all, jobs::IMAGES))
    } else {
        job.as_ref()
    };
    // A score refresh may change the defaults between attempts. Explicit edits still win.
    let automatic = review.is_none() && source.is_some_and(|j| j["mode"] == "auto");
    let order: Option<Vec<Value>> = flags("job-order")
        .filter(|_| automatic)
        .and_then(|s| serde_json::from_str(&s).ok());
    let entries = order.as_ref().or_else(|| source?["entries"].as_array());
    let mut list = match &model {
        Some(m) => {
            let a = agent.clone().unwrap_or(mine.clone());
            vec![json!({"agent": a, "model": m, "effort": null})]
        }
        None if off => {
            let e = super::off::entry(data, me, parent, f, agent.as_deref(), effort.is_some());
            vec![e.ok_or_else(|| {
                let a = agent.as_ref().unwrap_or(&mine);
                refuse(&format!(
                    "{a:?} has no model you may use. `brigadier models` lists them."
                ))
            })?]
        }
        None => {
            let mut list = entries.cloned().unwrap_or_default();
            // A retry's next step: the entries after the one that ran [D350].
            if let Some(ran) = flags("job-after").and_then(|x| serde_json::from_str(&x).ok()) {
                list = jobs::after_entries(list, &ran);
            }
            if let Some(authors) = review {
                let (others, same, own) = reviewers(&groups, list, authors);
                (list, passed) = (others, !own.is_empty() || !same.is_empty());
                list.extend(same);
                if crate::overnight::of(data, me).is_some() {
                    list.extend(own);
                } else {
                    for e in &own {
                        let why = match maker(e).is_some()
                            && authors.iter().all(|a| maker(a).is_some())
                        {
                            true if authors.iter().any(|a| a["agent"] == e["agent"]) => SAME_AGENT,
                            true => SAME_COMPANY,
                            false => NO_COMPANY,
                        };
                        let name = model_of(&groups, str_of(e, "agent"), str_of(e, "model"))
                            .and_then(|m| m["name"].as_str())
                            .unwrap_or(str_of(e, "model"));
                        own_why.push((name.to_string(), why));
                    }
                }
                // The switch's reviewers that failed or met their limit are passed by [D3026].
                let gone = flags("review-tried").and_then(|t| serde_json::from_str(&t).ok());
                let gone: Vec<Value> = gone.unwrap_or_default();
                list.retain(|e| {
                    let out = gone.contains(&json!({"agent": e["agent"], "model": e["model"]}));
                    if out {
                        tried.push(str_of(e, "model").to_string());
                    }
                    !out
                });
            }
            if let Some(a) = &agent {
                list.retain(|e| e["agent"] == a.as_str());
                list.extend(
                    list.is_empty()
                        .then(|| jobs::default_of(&groups, Some(a)))
                        .flatten(),
                );
                if list.is_empty() {
                    return Err(refuse(&format!(
                        "{a:?} isn't an agent you may use. `brigadier models` lists them."
                    )));
                }
            }
            list
        }
    };
    if flags("board").is_some() && model.is_none() && agent.as_ref().is_none_or(|a| *a == mine) {
        add_chats_own(&mut list, parent, f);
    }
    let v = accounts::load(data);
    let mut u: Option<Value> = None;
    let (mut first, mut out, mut soonest) = (None, vec![], None::<u64>);
    // Every entry passed by, and why: never skipped in silence [D375].
    let mut by_why: Vec<(String, &str)> = own_why;
    by_why.extend(tried.into_iter().map(|m| (m, TRIED_REVIEW)));
    // Only a job has a next entry: anything else that can't run is refused with why.
    let alone = model.is_some() || off;
    for e in &list {
        let (a, id) = (str_of(e, "agent"), str_of(e, "model"));
        let m = match allowed(data, &groups, &rules, a, id) {
            Ok(m) => m,
            Err(why) if alone => return Err(refuse(&why)),
            Err(_) => {
                by_why.push(unusable(data, &groups, &rules, a, id));
                continue;
            }
        };
        if images && !super::jobs::rank::makes_images(m) {
            if alone {
                return Err(refuse(&format!("{id} doesn't make images. {DRAWING}")));
            }
            continue;
        }
        let (runs_at, effort_source, capped) = resolve_effort(
            &rules,
            a,
            m,
            model.is_some(),
            review.is_some(),
            (e["effort"].as_str(), job_id.as_deref()),
            effort.as_deref(),
            flags(super::REVIEW_EFFORT).as_deref(),
        )?;
        let Some(adapter) = adapters::get(a) else {
            continue;
        };
        // A connector's helper on the account holding the sign-in [D27].
        let base = flags("account").unwrap_or_else(|| account_for(data, parent, f, a));
        let shown = m.get("name").unwrap_or(&m["id"]).clone();
        let mut pick = Pick {
            agent: a.into(),
            model: Some(id.into()),
            effort: runs_at.clone(),
            account: Some(base.clone()).filter(|b| !b.is_empty()),
            ran: json!({
                "job": name, "job_id": job_id, "name": shown,
                "label": label(data, &v, a, &base), "quota": null,
                "effort": runs_at.or(m["default_effort"].as_str().map(String::from)),
                "effort_source": effort_source, "asked_effort": effort,
                "capped": capped,
            }),
            hold: Value::Null,
        };
        if images {
            pick.ran["images"] = true.into();
        }
        if e["own"] == true {
            pick.ran["own"] = true.into();
            if effort_source == "pinned" {
                pick.ran["effort_source"] = "lead".into(); // the lead's, no pin of the user's
            }
        }
        if automatic && let Some(entries) = entries {
            pick.ran["default_order"] = json!(entries);
        }
        if e["same_company"] == true {
            pick.ran["same_company"] = true.into();
        } else if passed && !review.is_some_and(|by| by.iter().any(|x| x["agent"] == a)) {
            // Its why line: "the first in Review of another company than Anthropic" [D385, D399].
            pick.ran["other_than"] = jobs::and(&by).into();
        }
        // A skill run keeps its caller's account on the caller's agent, else that agent's default:
        // never switched by quota, so a connector's identity stays the caller's [D60].
        if flags("pinned").is_some() {
            return Ok(pick);
        }
        match place(data, adapter, id, &base, &parent.cwd, wid, &[], true) {
            Ok((account, kept)) => {
                // Decided by where it was placed, so a switch onto another account says nothing [C36].
                match fell_back(data, parent, f, a, &account) {
                    Err(why) if alone => return Err(refuse(&why)),
                    Err(_) => {
                        by_why.push((shown.as_str().unwrap_or(id).into(), NO_LOGIN));
                        continue;
                    }
                    Ok(why) => pick.ran["fell_back"] = why.into(),
                }
                pick.account = Some(account).filter(|x| !x.is_empty());
                (pick.ran["label"], pick.ran["quota"]) =
                    (kept["label"].clone(), kept["quota"].clone());
                if let Some(job) = name.as_ref().filter(|_| !by_why.is_empty()) {
                    pick.ran["note"] =
                        format!("{}, so {}", jobs::reasons(&by_why), next_in(e, Some(job))).into();
                }
                if pick.ran["same_company"] == true {
                    let next = pick.ran["note"]
                        .as_str()
                        .map_or(String::new(), |n| format!(" {n}."));
                    pick.ran["note"] = format!(
                        "Same company as {}: no model of another company in {} had room, so a fresh review aimed to break it ran.{next}",
                        jobs::and(&by),
                        jobs::REVIEW
                    )
                    .into();
                }
                if let (Some(m), Some(job)) = (&unasked, name.as_ref().or(routed.as_ref())) {
                    let next = pick.ran["note"]
                        .as_str()
                        .map_or(String::new(), |n| format!(" {n}."));
                    pick.ran["note"] =
                        format!("The user didn't ask for {m}, so it ran on {job}.{next}").into();
                }
                return Ok(pick);
            }
            Err(_)
                if signed_out(
                    &v,
                    u.get_or_insert_with(|| usage::load(data)),
                    adapter,
                    &base,
                ) =>
            {
                if alone {
                    return Err(refuse(&accounts::no_account(adapter, "worker")));
                }
                by_why.push((shown.as_str().unwrap_or(id).into(), NO_LOGIN));
            }
            Err(at) => {
                out.push(shown.as_str().unwrap_or(id).to_string());
                by_why.push((shown.as_str().unwrap_or(id).into(), FULL));
                soonest = at.map_or(soonest, |at| Some(soonest.map_or(at, |s| s.min(at))));
                if first.is_none() {
                    // Held on its D2040 account: a Wait goes on there, and says why then.
                    pick.ran["fell_back"] =
                        fell_back(data, parent, f, a, &base).ok().flatten().into();
                }
                first.get_or_insert(pick);
            }
        }
    }
    if review.is_some() {
        // Full ones, or none there at all (or none left after those that failed).
        let room = if out.is_empty() {
            "is left"
        } else {
            "has room"
        };
        return Err(refuse(&format!(
            "Review didn't run: no model in your {} job but its author's own {room}.",
            jobs::REVIEW
        )));
    }
    let Some(mut pick) = first else {
        if images {
            return Err(refuse(&format!(
                "No model in your {} job makes images and is one you may use: Settings › Routing sets it. {DRAWING}",
                jobs::IMAGES
            )));
        }
        // Proposed: no agent listed any model, so Routing has nothing to set: a check is missing [C66].
        let none = |g: &Value, k: &str| g[k].as_array().is_none_or(|m| m.is_empty());
        // Agents turned off or not set up are left out of groups: their own words stand then.
        if let Some(j) = &name
            && !groups.is_empty()
            && groups
                .iter()
                .all(|g| none(g, "models") && none(g, "hidden"))
        {
            return Err(refuse(&format!(
                "No agent that's on listed a model when it was last checked, so your {j} job has none: Providers › Check again checks them."
            )));
        }
        let why = match by_why.is_empty() {
            true => String::new(),
            false => format!(" {}.", jobs::reasons(&by_why)),
        };
        // Signed out everywhere is Providers' to fix, not Routing's.
        let fix = match !by_why.is_empty() && by_why.iter().all(|w| w.1 == NO_LOGIN) {
            true => "has a signed-in account: Providers signs you in",
            false => "is one you may use: Settings › Routing sets it",
        };
        return Err(refuse(&format!(
            "No model in your {} job {fix}.{why}",
            name.unwrap_or_default()
        )));
    };
    let why = match &name {
        Some(j) => format!("{j}'s models are at their limit"),
        None => format!("{} is at its limit", out.join(", ")),
    };
    pick.hold = json!({"job": name, "why": why, "out": jobs::and(&out), "resets": soonest,
        "use": super::hold::other(data, &groups, &t, name.as_deref(), parent, f)});
    Ok(pick)
}
