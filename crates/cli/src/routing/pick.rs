//! The resolver: a worker's model and account from its job, by quota where the user lets it
//! [D2037, D2040, D2041, D51, D375, D387].

use super::place::{account_for, fell_back, place};
use super::receipt::label;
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

/// The pick for a worker of `parent` [D339, D387]: the agent's `--model` when it's allowed
/// (refused with the reason otherwise, never replaced), else its `--job`'s order; the first entry
/// with an account that has room, a later one with a note [D375]. A start naming neither is
/// refused with the user's jobs. `--agent` takes the job's entries on it, else its
/// default model; `--effort` applies to the entry taken [D392 P4]. Runs under the data dir's lock,
/// so the reservation it makes is seen by the next. A review's (`review`: its authors, each
/// `{agent, model}`) is the Review job's first entry on another agent and of another company, at
/// its effort, high where it names none; it never holds. None of another company with room, the
/// job's entries of its author's company but not its model run next, fresh and told so, labelled
/// same company [D40]; none placed, it doesn't run [D385, D3026, bugfix-1112 D399]. A company
/// that can't be told is never taken for another one.
/// Where the agent finds the models that make images.
const DRAWING: &str = "`brigadier models` marks the ones that make images.";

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
    let (agent, model, effort) = (flags("--agent"), flags("--model"), flags("--effort"));
    // Image work goes only to a model that makes images, in the Images job's order [D298].
    let images = flags("--images").is_some();
    let _one = lock(data).map_err(|e| refuse(&e.to_string()))?;
    let groups = groups(data, Some(me));
    let t = table(data, &groups);
    let rules = t["rules"].as_array().cloned().unwrap_or_default();
    let all = jobs::all(&read(&data.join(FILE)), &groups);
    // An agent's own start names --title; retries, reviews, skill runs and `new` don't [D50].
    let own = flags("--title").is_some() && flags("pinned").is_none() && review.is_none();
    let routed = match &model {
        Some(m) if own => {
            super::asked::unasked(parent, &groups, &all, agent.as_deref(), m, images)?
        }
        _ => None,
    };
    let unasked = model.clone().filter(|_| routed.is_some());
    let model = model.filter(|_| routed.is_none());
    let asked = if review.is_some() {
        Some(jobs::REVIEW.into())
    } else {
        flags("--job").or(routed.clone())
    };
    let job = (asked.as_deref().and_then(|j| jobs::named(&all, j)))
        .filter(|j| j["name"] != jobs::IMAGES)
        .cloned();
    if review.is_none() && !images && (job.is_none() && (asked.is_some() || model.is_none())) {
        return Err(refuse(&jobs::refusal(&all)));
    }
    let name = job.as_ref().map(|j| str_of(j, "name").to_string());
    let mine = models::next_agent(parent, f).to_string();
    let maker =
        |e: &Value| adapters::get(str_of(e, "agent")).and_then(|x| x.maker(str_of(e, "model")));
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
    let list = match &model {
        Some(m) => {
            let a = agent.clone().unwrap_or(mine);
            vec![json!({"agent": a, "model": m, "effort": effort})]
        }
        None => {
            let own = match images {
                true => jobs::named(&all, jobs::IMAGES),
                false => job.as_ref(),
            };
            let mut list = (own.and_then(|j| j["entries"].as_array().cloned())).unwrap_or_default();
            // A retry's next step: the entries after the one that ran [D350].
            if let Some(ran) =
                flags("job-after").and_then(|x| serde_json::from_str::<Value>(&x).ok())
            {
                let at = list
                    .iter()
                    .position(|e| e["agent"] == ran["agent"] && e["model"] == ran["model"]);
                list.drain(..at.map_or(0, |i| i + 1));
            }
            if let Some(authors) = review {
                // Never on its author's agent [D385] nor of its company, nor of one that can't be
                // told [D399]; overnight last, with nobody to ask for another.
                let other = |e: &Value| {
                    let m = maker(e);
                    let apart = |a: &Value| {
                        a["agent"] != e["agent"]
                            && maker(a).is_some_and(|x| m.is_some_and(|m| m != x))
                    };
                    m.is_some() && authors.iter().all(apart)
                };
                let (others, own): (Vec<_>, Vec<_>) = list.into_iter().partition(other);
                // Then its company's other models, in job order [D40].
                let same = |e: &Value| {
                    authors
                        .iter()
                        .any(|a| maker(a).is_some() && maker(a) == maker(e))
                        && (authors.iter())
                            .all(|a| maker(a).is_some() && !jobs::one_model(&groups, a, e))
                };
                let (mut same, own): (Vec<_>, Vec<_>) = own.into_iter().partition(same);
                same.iter_mut()
                    .for_each(|e| e["same_company"] = true.into());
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
            for e in list.iter_mut().filter(|_| effort.is_some()) {
                e["effort"] = json!(effort);
            }
            list
        }
    };
    let v = accounts::load(data);
    let (mut first, mut out, mut soonest) = (None, vec![], None::<u64>);
    // Every entry passed by, and why: never skipped in silence [D375].
    let mut by_why: Vec<(String, &str)> = own_why;
    by_why.extend(tried.into_iter().map(|m| (m, TRIED_REVIEW)));
    for e in &list {
        let (a, id) = (str_of(e, "agent"), str_of(e, "model"));
        let m = match allowed(data, &groups, &rules, a, id) {
            Ok(m) => m,
            Err(why) if model.is_some() => return Err(refuse(&why)),
            Err(_) => {
                by_why.push(unusable(data, &groups, &rules, a, id));
                continue;
            }
        };
        if images && m["draws"] != true {
            if model.is_some() {
                return Err(refuse(&format!("{id} doesn't make images. {DRAWING}")));
            }
            continue;
        }
        let efforts: Vec<&str> = (m["efforts"].as_array().into_iter().flatten())
            .filter_map(Value::as_str)
            .collect();
        let high = efforts.contains(&"high");
        // The switch's effort by its change's size, never past its entry's own [plan NH-5.1].
        let rank = |x: &str| efforts.iter().position(|e| *e == x);
        let sized = flags(super::REVIEW_EFFORT).filter(|s| {
            rank(s).is_some_and(|at| {
                e["effort"]
                    .as_str()
                    .and_then(rank)
                    .is_none_or(|top| at <= top)
            })
        });
        let want = (sized.as_deref())
            .or(e["effort"].as_str())
            .or((review.is_some() && high).then_some("high"));
        // An effort a job's entry lacks passes it by, as a model it can't run does [D375].
        let (runs_at, capped) = match effort_of(&rules, a, m, want) {
            Ok(e) => e,
            Err(why) if model.is_some() => return Err(refuse(&why)),
            Err(_) => {
                let shown = m.get("name").unwrap_or(&m["id"]).as_str().unwrap_or(id);
                by_why.push((shown.into(), NO_EFFORT));
                continue;
            }
        };
        let Some(adapter) = adapters::get(a) else {
            continue;
        };
        // A connector's helper pinned to the account holding the sign-in [D27].
        let pinned = flags("pinned").filter(|p| !p.is_empty());
        let base = pinned.unwrap_or_else(|| account_for(data, parent, f, a));
        let shown = m.get("name").unwrap_or(&m["id"]).clone();
        let mut pick = Pick {
            agent: a.into(),
            model: Some(id.into()),
            effort: runs_at.clone(),
            account: Some(base.clone()).filter(|b| !b.is_empty()),
            ran: json!({"job": name, "name": shown, "label": label(data, &v, a, &base), "quota": null,
                "effort": runs_at.or(m["default_effort"].as_str().map(String::from)), "capped": capped}),
            hold: Value::Null,
        };
        if images {
            pick.ran["images"] = true.into();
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
                    Err(why) if model.is_some() => return Err(refuse(&why)),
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
                        format!("{}, so the next in {job} ran", jobs::reasons(&by_why)).into();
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

/// A worker at its limit moves within its own job [D2037, D2041, D375]: another account on the same
/// model where automatic switching is on for its agent [D51], else the job's next entry the user
/// allows with an account that has room; none, and it holds for the user's call [D2028]: the hold
/// to ask (`Err`), none with no link. Writes nothing, so the caller asks under its fence.
pub(crate) fn next(
    data: &Path,
    wid: &str,
    spec: &Spec,
    f: &Fold,
    cur: &str,
) -> io::Result<Result<(crate::switching::To, Value), Option<Value>>> {
    let Some(l) = workers::link(data, wid) else {
        return Ok(Err(None));
    };
    let parent = core::load(data, &l.parent)?;
    let pf = core::fold(&parent.dir, true)?.fold;
    let _one = lock(data)?;
    let groups = groups(data, Some(wid));
    let t = table(data, &groups);
    let rules = t["rules"].as_array().cloned().unwrap_or_default();
    let backend = if f.backend.is_empty() {
        &spec.backend
    } else {
        &f.backend
    };
    let now = f
        .models
        .get(backend)
        .cloned()
        .or(spec.model.clone())
        .unwrap_or_default();
    let all = jobs::all(&read(&data.join(FILE)), &groups);
    let job = (l.ran["job"].as_str()).and_then(|j| jobs::named(&all, j));
    let images = l.ran["images"] == true;
    let list = match job {
        _ if images => (jobs::named(&all, jobs::IMAGES))
            .and_then(|j| j["entries"].as_array().cloned())
            .unwrap_or_default(),
        Some(j) => j["entries"].as_array().cloned().unwrap_or_default(),
        None => vec![],
    };
    let job = job.map(|j| str_of(j, "name").to_string());
    let at = list
        .iter()
        .position(|e| e["agent"] == backend.as_str() && e["model"] == now.as_str());
    let same = json!({"agent": backend, "model": now, "effort": l.ran["effort"]});
    let mut out = vec![str_of(&l.ran, "name").to_string()];
    let mut by_why = vec![(out[0].clone(), FULL)];
    let mut soonest = None::<u64>;
    let mut tries: Vec<(Value, bool)> = vec![(same, true)];
    tries.extend(
        list.into_iter()
            .skip(at.map_or(0, |i| i + 1))
            .filter(|e| !(e["agent"] == backend.as_str() && e["model"] == now.as_str()))
            .map(|e| (e, false)),
    );
    for (e, same) in tries {
        let (a, id) = (str_of(&e, "agent"), str_of(&e, "model"));
        let Ok(m) = allowed(data, &groups, &rules, a, id) else {
            if !same {
                by_why.push(unusable(data, &groups, &rules, a, id));
            }
            continue;
        };
        let Some(adapter) = adapters::get(a).filter(|_| !images || m["draws"] == true) else {
            continue;
        };
        // The same model only on another account, where its agent keeps several [D51, D182].
        if same && adapter.accounts().is_none() {
            continue;
        }
        let Ok((runs_at, capped)) = effort_of(&rules, a, m, e["effort"].as_str()) else {
            continue;
        };
        let base = account_for(data, &parent, &pf, a);
        let skip: &[&str] = if same { &[cur] } else { &[] };
        let placed = place(data, adapter, id, &base, &spec.cwd, wid, skip, true);
        // A move onto the login its Use pick fell back to says so, as a start does (proposed).
        let placed = placed.map(|(x, kept)| (fell_back(data, &parent, &pf, a, &x), x, kept));
        if let Ok((Err(_), ..)) = placed {
            let name = m.get("name").unwrap_or(&m["id"]).as_str().unwrap_or(id);
            by_why.push((name.into(), NO_LOGIN));
            continue;
        }
        match placed {
            Ok((why, account, kept)) => {
                let name = m.get("name").unwrap_or(&m["id"]).clone();
                let note = match same {
                    true => format!(
                        "{} hit its limit, so it went on with another account",
                        out[0]
                    ),
                    false if images => format!(
                        "{} had no account with room, so another model that makes images ran",
                        jobs::and(&out)
                    ),
                    false => format!(
                        "{}, so the next in {} ran",
                        jobs::reasons(&by_why),
                        job.as_deref().unwrap_or("")
                    ),
                };
                // Said outright, so another model never keeps the last one's effort.
                let effort = runs_at.or(m["default_effort"].as_str().map(String::from));
                let mut ran = json!({"agent": a, "model": id, "account": account, "job": job, "name": name,
                    "effort": effort, "label": kept["label"], "quota": kept["quota"], "capped": capped, "note": note});
                if images {
                    ran["images"] = true.into();
                }
                ran["fell_back"] = why.ok().flatten().into();
                return Ok(Ok(((adapter, account, Some(id.into()), effort), ran)));
            }
            Err(r) => {
                if !same && out.last().is_none_or(|x| x != id) {
                    let name = m.get("name").unwrap_or(&m["id"]).as_str().unwrap_or(id);
                    out.push(name.into());
                    by_why.push((name.into(), FULL));
                }
                soonest = r.map_or(soonest, |r| Some(soonest.map_or(r, |s| s.min(r))));
            }
        }
    }
    let why = match &job {
        Some(j) => format!("{j}'s models are at their limit"),
        None => format!("{} is at its limit", out[0]),
    };
    let resets = soonest.or(f.resets);
    let hold = json!({"job": job, "why": why, "out": jobs::and(&out), "resets": resets,
            "use": super::hold::other(data, &groups, &t, job.as_deref(), &parent, &pf)});
    Ok(Err(Some(hold)))
}
