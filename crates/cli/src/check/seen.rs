//! The environment part of a check's key [D152].

use super::hex;
use std::env;
use std::path::Path;

/// The environment part of the key [D152], by a hash: the caller's values of the variables
/// Brigadier starts every agent with (`setup::base_env`), but TMPDIR (one per session), its marks and
/// a CLI's sign-in home; the build settings the caller exported; and, for PATH, the file each of the
/// command's programs runs. What a CLI sets for itself in its shell (its markers, locale, pager)
/// isn't there.
pub(super) fn seen(cmd: &str) -> String {
    use brigadier_core::adapters::all;
    use brigadier_frames::system::system_env;
    // Not LANG: Brigadier starts every agent with one value, and Codex's shell sets its own (C.UTF-8),
    // so it would only part a Codex reviewer from its Claude author [D149].
    let mut names: Vec<String> = ["HOME", "USER"].map(String::from).into();
    names.extend(system_env().into_iter().map(|(k, _)| k));
    // Not a CLI's home (CODEX_HOME): an account's differs per session.
    let homes: Vec<&str> = all()
        .iter()
        .filter_map(|a| Some(a.accounts()?.var))
        .collect();
    names.extend(
        all()
            .iter()
            .flat_map(|a| a.keys())
            .filter(|k| !homes.contains(&k.as_str())),
    );
    // And the build and test settings the caller exported (`RUSTFLAGS=-Dwarnings`, `NODE_ENV`): a
    // result under others isn't this check's. No CLI sets these in its shell, so sharing holds.
    names.extend(env::vars_os().filter_map(|(k, _)| k.into_string().ok().filter(|k| build(k))));
    names.sort();
    names.dedup();
    let vars = names.iter().map(|k| {
        let val = env::var_os(k).and_then(|v| {
            let s = v.to_string_lossy().into_owned();
            let wrapper = k.eq_ignore_ascii_case("RUSTC_WRAPPER")
                || k.eq_ignore_ascii_case("CARGO_BUILD_RUSTC_WRAPPER");
            if wrapper && brigadier_core::agent::budget::is_brigadier_wrapper(&s) {
                env::var_os(brigadier_core::agent::budget::INNER_WRAPPER)
                    .map(|inner| inner.to_string_lossy().into_owned())
            } else if k.eq_ignore_ascii_case("MAKEFLAGS")
                || k.eq_ignore_ascii_case("MFLAGS")
                || k.eq_ignore_ascii_case("CARGO_MAKEFLAGS")
            {
                strip_make_scheduling(&s)
            } else {
                Some(s)
            }
        });
        match val {
            Some(v) => format!("{k}={v}\0"),
            // Unset counts as nothing: the list of names grows as the agent check finds more (OpenCode's
            // keys), so a name alone would part two runs in one environment.
            None => String::new(),
        }
    });
    let path = env::var_os("PATH").unwrap_or_default();
    let programs = (brigadier_frames::commands::programs(cmd).into_iter())
        // Past wrappers and their options (`env A=1`, `timeout 60`), as `programs` reads them.
        .filter_map(|part| {
            let wrapper = |w: &str| {
                let name = Path::new(w)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(w);
                matches!(
                    name,
                    "timeout" | "env" | "nice" | "nohup" | "time" | "exec" | "command"
                ) || w.starts_with(['-', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'])
                    || w.contains('=')
            };
            part.split_whitespace()
                .find(|w| !wrapper(w))
                .map(String::from)
        })
        .map(|w| {
            let found = match w.contains('/') {
                true => brigadier_frames::canonical(&w).ok(),
                false => env::split_paths(&path)
                    .map(|d| d.join(&w))
                    .find(|f| f.is_file())
                    .and_then(|f| brigadier_frames::canonical(f).ok()),
            };
            found.map_or(w, |f| f.to_string_lossy().into_owned()) + "\0"
        });
    let all: String = vars.chain(programs).collect();
    hex([all.as_bytes()])
}

/// Whether a variable is a build or test setting that can change a check's result.
fn build(k: &str) -> bool {
    let k = k.to_ascii_uppercase();
    // Job counts and our own rustc wrapper only schedule work, never change a check's result:
    // ignoring them keeps leads and workers sharing the same check cache on the same commit.
    if matches!(
        &*k,
        "CARGO_BUILD_JOBS"
            | "RAYON_NUM_THREADS"
            | "BRIGADIER_BUDGET_HELD"
            | "BRIGADIER_RUSTC_INNER"
    ) {
        return false;
    }
    ["FLAGS", "_OPTIONS", "_OPTS", "_ENV"]
        .iter()
        .any(|s| k.ends_with(s))
        || [
            "CARGO_",
            "RUST",
            "NODE_",
            "NPM_CONFIG_",
            "PNPM_",
            "YARN_",
            "PYTHON",
            "PIP_",
            "GO",
            "JAVA_",
            "GRADLE_",
            "MAVEN_",
            "CC",
            "CXX",
            "CI",
            "SDKROOT",
            "DEVELOPER_DIR",
            "MACOSX_DEPLOYMENT_TARGET",
        ]
        .iter()
        .any(|p| k.starts_with(p))
}

/// Whether the caller exported a build setting that names a file in its own temp folder, such as a
/// compiler it wrote there for another system (`CC_x86_64_unknown_linux_gnu`): the same command
/// without it isn't this check. Where the output goes (`CARGO_TARGET_DIR`) changes no result.
/// shortcut: one it exported that names nothing there goes unseen; compare with its agent's own
/// environment if one shows up.
pub(super) fn own() -> bool {
    let tmp = env::var("TMPDIR").unwrap_or_default();
    let tmp = tmp.trim_end_matches('/');
    !tmp.is_empty()
        && env::vars_os().any(|(k, v)| {
            let k = k.to_string_lossy();
            build(&k) && k != "CARGO_TARGET_DIR" && v.to_string_lossy().contains(tmp)
        })
}

/// Drops only standalone job/jobserver flags from `MAKEFLAGS`/`MFLAGS`/`CARGO_MAKEFLAGS`,
/// keeping semantic flags like `-n` (dry run) and variable overrides in the check key.
fn strip_make_scheduling(val: &str) -> Option<String> {
    let mut out = Vec::new();
    let mut skip_num = false;
    let mut after_sep = false;
    for tok in val.split_whitespace() {
        if after_sep {
            out.push(tok);
            continue;
        }
        if skip_num {
            skip_num = false;
            if tok.bytes().all(|b| b.is_ascii_digit()) {
                continue;
            }
        }
        if tok == "--" {
            after_sep = true;
            out.push(tok);
            continue;
        }
        if tok == "-j" || tok == "--jobs" {
            skip_num = true;
            continue;
        }
        let is_jobs = tok
            .strip_prefix("-j")
            .or_else(|| tok.strip_prefix("--jobs="))
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        if is_jobs || tok.starts_with("--jobserver-auth=") || tok.starts_with("--jobserver-fds=") {
            continue;
        }
        out.push(tok);
    }
    (!out.is_empty()).then(|| out.join(" "))
}
