//! One review job per change [D18]: every trigger (the switch, `--reviewing`, a held plan,
//! Overnight's) reserves it by the change's key under `review.lock`, and a second trigger of the
//! same change joins the job instead of starting another reviewer. Each one that asked is a
//! consumer and gets the batch once. `reviews/<key>.json` under the data folder is the review's
//! record: `{"key", "of", "find": <reviewer wid>, "consumers": [{"to", "how": switch|agent|plan,
//! "sent"}], "batch", "line", "verdict": findings|nothing|incomplete, "findings": [{"id", "path",
//! "line", "title", "outcome", "reason"}], "checks", "spent", "fixed", "rejected", "answer"}`.

use super::*;
use sha2::{Digest, Sha256};

fn path(data: &Path, key: &str) -> std::path::PathBuf {
    data.join("reviews").join(format!("{key}.json"))
}

pub(super) fn load(data: &Path, key: &str) -> Option<Value> {
    super::super::read_json(&path(data, key))
}

pub(super) fn store(data: &Path, job: &Value) {
    let Some(key) = job["key"].as_str() else {
        return;
    };
    let _ = fs::create_dir_all(data.join("reviews"));
    let _ = write_json(&path(data, key), job);
}

/// The job a reviewer works in, by its own record's key.
pub(super) fn of(data: &Path, l: &Link) -> Option<Value> {
    load(data, l.review["key"].as_str()?)
}

/// Review `key` ended unfinished, `why`, after `spent`: its record says incomplete, unless its
/// reviewer's answer already gave it a verdict.
pub(super) fn ended(data: &Path, key: &str, why: &str, spent: &Value) {
    let Some(mut j) = load(data, key).filter(|j| j["verdict"].is_null()) else {
        return;
    };
    (j["verdict"], j["spent"]) = ("incomplete".into(), spent.clone());
    j["line"] = format!("Review incomplete: {why}").into();
    store(data, &j);
}

/// `git` with its output as bytes, a diff's whitespace and binary parts kept.
fn bytes(dir: &str, args: &[&str]) -> Option<Vec<u8>> {
    let mut cmd = core::git::command(Path::new(dir));
    // Long, for a huge diff: running out reads as no duplicate.
    let out = brigadier_frames::system::run(cmd.args(args), 300).ok()?;
    out.status.success().then_some(out.stdout)
}

/// The key of a change: its kind and scope, then by repository its identity and the exact bytes
/// of its counted diff, whitespace kept (`--binary`, no patch-id normalising), then each file it
/// edited outside its folders with its contents (#923). Not its commit range: the same change on
/// another range is the same job. None where git can't read it, which is never a duplicate.
pub(super) fn key(kind: &str, scope: &str, spans: &[task::Span], out: &[String]) -> Option<String> {
    let mut h = Sha256::new();
    for part in [kind, scope] {
        h.update(part.as_bytes());
        h.update([0]);
    }
    for s in spans {
        let common = git(
            &s.at,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )?;
        let common = fs::canonicalize(&common).map_or(common, |p| p.display().to_string());
        let names = bytes(&s.at, &["diff", "--name-only", "-z", &s.base, &s.head])?;
        let counted: Vec<String> = (names.split(|b| *b == 0))
            .filter(|n| !n.is_empty())
            .map(|n| String::from_utf8_lossy(n).into_owned())
            .filter(|n| core::git::needs::counts(&s.at, n))
            .collect();
        h.update(s.repo.as_bytes());
        h.update([0]);
        h.update(common.as_bytes());
        h.update([0]);
        // Its base and head too: the same edit on other trees has other callers [plan NH-5.1].
        for part in [&s.base, &s.head] {
            h.update(part.as_bytes());
            h.update([0]);
        }
        if !counted.is_empty() {
            let mut args = vec![
                "diff",
                "--binary",
                "--no-color",
                "--no-ext-diff",
                &s.base,
                &s.head,
                "--",
            ];
            args.extend(counted.iter().map(String::as_str));
            h.update(bytes(&s.at, &args)?);
        }
        h.update([0]);
    }
    for p in out {
        h.update(p.as_bytes());
        h.update([0]);
        h.update(fs::read(p).unwrap_or_else(|_| b"\0gone".to_vec()));
        h.update([0]);
    }
    Some(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// A key of words alone: a session's review of its plan or merged work by what it was asked and
/// where its checkouts were; a held plan's by its request.
pub(super) fn key_of(parts: &[&str]) -> String {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p.as_bytes());
        h.update([0]);
    }
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// The change's job, once [D18]: a live one with this key is joined by `me` (the worker itself
/// for the switch's), its reply in the refusal's place; else the plan, keyed, to be reserved.
/// `again`, the user's own ask for another review: a job of its own, which later triggers of the
/// change don't join [D168].
pub(super) fn reserve(
    data: &Path,
    me: &str,
    mut p: Plan,
    mut key: String,
    how: &str,
    wants: Vec<Value>,
    again: bool,
) -> Result<Plan, Value> {
    let to = match how {
        "switch" => p.mark["of"].as_str().unwrap_or(me).to_string(),
        "plan" => p.mark["plan_of"].as_str().unwrap_or(me).to_string(),
        _ => me.to_string(),
    };
    if again {
        let at = brigadier_frames::log::now_ms().to_string();
        key = key_of(&[&key, "again", &at]);
        p.mark["again"] = true.into();
    } else if let Some(mut job) = load(data, &key).filter(|j| live(data, j)) {
        consume(data, &mut job, &to, how);
        for w in wants.iter().filter_map(Value::as_str) {
            consume(data, &mut job, w, "agent");
        }
        return Err(joined(data, &mut job, &to));
    }
    (p.mark["key"], p.mark["authors"]) = (key.into(), p.authors.clone().into());
    p.mark["at"] = p.base.clone().into();
    let mut consumers = vec![json!({"to": to, "how": how, "sent": false})];
    consumers.extend(
        (wants.iter().filter(|w| *w != to.as_str()))
            .map(|w| json!({"to": w, "how": "agent", "sent": false})),
    );
    p.mark["consumers"] = consumers.into();
    Ok(p)
}

/// A job that still stands: its discovery reviewer reserved and not stopped or failed for good, or
/// finished with its batch. One that didn't run is no job: a new trigger starts it again.
pub(super) fn live(data: &Path, job: &Value) -> bool {
    // One from before verdicts that didn't finish ("Review didn't run", "didn't finish") too.
    let legacy = |l: &str| job["verdict"].is_null() && l.starts_with("Review didn't");
    if job["verdict"] == "incomplete" || job["line"].as_str().is_some_and(legacy) {
        return false;
    }
    let Some(find) = job["find"].as_str() else {
        return false;
    };
    match link(data, find) {
        Some(l) => {
            let how = l.last["how"].as_str().unwrap_or("");
            job["batch"].is_string() || l.last.is_null() || how == "finished"
        }
        // Reserved, its session still being made: its start's record stands for it, never one
        // that failed or was stopped before its session was, which no batch will come from.
        None => (job["parent"].as_str())
            .and_then(|p| super::super::record(data, p, find))
            .is_some_and(|r| !matches!(r.state.as_str(), "failed" | "stopped")),
    }
}

/// Deletes each job no session of it is left for, with its findings and receipt (ARCHITECTURE:
/// a session's data goes with it): after a session's delete.
pub(crate) fn prune(data: &Path) {
    let gone = |id: &str| !core::session_dir(data, id).join("session.json").exists();
    for e in fs::read_dir(data.join("reviews"))
        .into_iter()
        .flatten()
        .flatten()
    {
        let Some(job) = super::super::read_json::<Value>(&e.path()) else {
            continue;
        };
        let mut ids = vec![&job["find"], &job["of"], &job["parent"]];
        ids.extend(
            job["consumers"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|c| &c["to"]),
        );
        if ids
            .iter()
            .filter_map(|v| v.as_str())
            .filter(|id| *id != "session")
            .all(gone)
        {
            let _ = fs::remove_file(e.path());
            // A version before kept its dropped candidates beside it.
            let _ = fs::remove_file(e.path().with_extension("candidates.md"));
        }
    }
}

/// Records `to` as a consumer of `job` once, and saves it.
pub(super) fn consume(data: &Path, job: &mut Value, to: &str, how: &str) {
    let list = job["consumers"].as_array().cloned().unwrap_or_default();
    if list.iter().any(|c| c["to"] == to) {
        return;
    }
    let mut list = list;
    list.push(json!({"to": to, "how": how, "sent": false}));
    job["consumers"] = list.into();
    store(data, job);
}

/// What a second trigger of `job` is told: where its reviewer is, and when its batch comes; a
/// finished one's batch at once. It's never a second reviewer [D18].
pub(super) fn joined(data: &Path, job: &mut Value, me: &str) -> Value {
    let find = job["find"].as_str().unwrap_or("").to_string();
    let text = match job["batch"].as_str().map(String::from) {
        Some(batch) => {
            mark_sent(job, me);
            store(data, job);
            format!(
                "This change was reviewed already ({find}), so it isn't reviewed again. Its findings:\n\n{batch}"
            )
        }
        None => format!(
            "This change is being reviewed already ({find}), so no second reviewer starts. Its findings come to you when it ends; end your turn."
        ),
    };
    json!({"ok": true, "id": find, "existing": true, "text": text})
}

pub(super) fn mark_sent(job: &mut Value, to: &str) {
    for c in job["consumers"].as_array_mut().into_iter().flatten() {
        if c["to"] == to {
            c["sent"] = true.into();
        }
    }
}

/// Under the lock, once `rid` is reserved for `mark`: its reviewer is its change's job, with those
/// who asked so far.
pub(crate) fn reserved(data: &Path, me: &str, mark: &Value, rid: &str) {
    let Some(key) = mark["key"].as_str() else {
        return;
    };
    // One whose reviewer failed starts again under the same key: who asked stays, each owed the
    // new attempt's batch.
    let mut job = job::load(data, key).unwrap_or_else(|| json!({"key": key, "consumers": []}));
    for c in job["consumers"].as_array_mut().into_iter().flatten() {
        c["sent"] = false.into();
    }
    (job["of"], job["find"]) = (mark["of"].clone(), rid.into());
    (job["parent"], job["again"]) = (me.into(), mark["again"].clone());
    for k in ["batch", "line", "verdict", "findings", "spent"] {
        job[k] = Value::Null;
    }
    job::store(data, &job);
    for c in mark["consumers"].as_array().into_iter().flatten() {
        job::consume(
            data,
            &mut job,
            c["to"].as_str().unwrap_or(""),
            c["how"].as_str().unwrap_or("agent"),
        );
    }
}

/// A reviewer's review record for `brigadier read`: its verdict and line, then each finding with
/// how its author answered, and its time and cost. None for a session that isn't a reviewer.
pub(crate) fn record(data: &Path, rid: &str) -> Option<String> {
    let l = link(data, rid).filter(|l| l.review["key"].is_string())?;
    let job = of(data, &l).filter(|j| j["find"] == rid)?;
    let mut out = format!(
        "Review record of {rid}: {}{}.\n",
        job["line"].as_str().unwrap_or("not finished"),
        super::line::spent(&job["spent"])
    );
    for f in job["findings"].as_array().into_iter().flatten() {
        let answer = match (f["outcome"].as_str(), f["reason"].as_str()) {
            (Some("rejected"), Some(why)) if !why.is_empty() => format!("rejected: {why}"),
            (Some(how), _) => how.to_string(),
            (None, _) => "not answered".into(),
        };
        out += &format!(
            "- {} · {}:{} — {} · {answer}\n",
            f["id"].as_str().unwrap_or(""),
            f["path"].as_str().unwrap_or(""),
            f["line"],
            f["title"].as_str().unwrap_or("")
        );
    }
    // Dropped unread, never sent [D13].
    for d in job["dropped"].as_array().into_iter().flatten() {
        out += &format!(
            "- dropped · {}:{} — {} · {}\n",
            d["path"].as_str().unwrap_or(""),
            d["line"],
            d["title"].as_str().unwrap_or(""),
            d["why"].as_str().unwrap_or("")
        );
    }
    if let Some(batch) = job["batch"].as_str() {
        out += &format!("\nAs delivered:\n{}\n", batch.trim_end());
    }
    Some(out)
}
