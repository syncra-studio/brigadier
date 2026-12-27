//! Bench L1 only, never shipped: copied to `crates/cli/examples/` of the build under test, so the
//! text a lead gets comes from that build's own code.
//!   bench_l1 standing <data> <session id> claude|codex   the standing text that agent's lead launches with
//!   bench_l1 result < facts.json                        a result's Measured line, and its Checks and Not checked lines
use serde_json::{Value, json};
use std::io::Read;
use std::path::Path;

// Not every helper of measured.rs is used here.
#[allow(dead_code)]
#[path = "../src/workers/result/measured.rs"]
mod measured;

/// `measured.rs` filters calls by `crate::computer::VERBS`, private to the CLI: read from the build's file.
mod computer {
    pub static VERBS: std::sync::LazyLock<Vec<&'static str>> = std::sync::LazyLock::new(|| {
        let src = include_str!("../src/computer/verbs.rs");
        let at = src.find("VERBS").expect("VERBS in verbs.rs");
        let list = &src[at..];
        let list = &list[list.find("= [").expect("VERBS list") + 3..];
        let list = &list[..list.find("];").expect("VERBS end")];
        list.split('"').skip(1).step_by(2).collect()
    });
}

// What else `measured.rs` reads from the CLI. A replayed result's folder holds none of it, so each finds nothing.
mod workers {
    pub fn read_json(_: &std::path::Path) -> Option<serde_json::Value> {
        None
    }
}
mod routing {
    pub fn job_for(_: &std::path::Path, _: &[&str]) -> Option<String> {
        None
    }
}
mod answers {
    pub fn read(_: &std::path::Path) -> std::io::Result<brigadier_core::thread::Thread> {
        Err(std::io::ErrorKind::NotFound.into())
    }
}
mod check {
    pub fn recorded(_: &std::path::Path, _: &[String], _: u64, _: u64) -> Option<i64> {
        None
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("standing") => standing(Path::new(&args[1]), &args[2], &args[3]),
        Some("result") => result(),
        _ => panic!("usage: bench_l1 standing <data> <sid> claude|codex | result"),
    }
}

/// What the adapter's own launch hands the agent: Claude's `--append-system-prompt`, Codex's
/// thread `developerInstructions`.
fn standing(data: &Path, sid: &str, agent: &str) {
    let spec = brigadier_core::load(data, sid).expect("session loads");
    let a = brigadier_core::adapters::get(agent).expect("adapter");
    let l = a.launch(&spec, None, None);
    let text = match agent {
        "claude" => {
            let at = l.argv.iter().position(|x| x == "--append-system-prompt").expect("--append-system-prompt");
            l.argv[at + 1].clone()
        }
        _ => {
            let first = l.input.as_deref().and_then(|i| i.lines().next()).expect("first line");
            let v: Value = serde_json::from_str(first).expect("json");
            v["open"]["developerInstructions"].as_str().expect("developerInstructions").to_string()
        }
    };
    print!("{text}");
}

/// facts: {began, end, waited, run: {command, exit, ago, after: [..]} | null, calls: [[ms, verb]..], last}
fn result() {
    let mut s = String::new();
    std::io::stdin().read_to_string(&mut s).unwrap();
    let x: Value = serde_json::from_str(&s).unwrap();
    let n = |k: &str| x[k].as_u64().unwrap_or(0);
    let (began, end) = (n("began"), n("end"));
    let dir = std::env::temp_dir().join(format!("bench-l1-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("computer")).unwrap();
    let calls: Vec<String> = (x["calls"].as_array().into_iter().flatten())
        .map(|c| format!("{} {}", c[0], c[1].as_str().unwrap_or("")))
        .collect();
    std::fs::write(dir.join("computer").join("calls"), calls.join("\n")).unwrap();
    let mut f = brigadier_core::fold::Fold::default();
    if let Some(r) = x["run"].as_object() {
        f.runs.last = Some(brigadier_core::fold::runs::Run {
            command: r["command"].as_str().unwrap_or("").into(),
            exit: r["exit"].as_i64(),
            began,
            at: end - r["ago"].as_u64().unwrap_or(0),
            after: (r["after"].as_array().into_iter().flatten())
                .filter_map(|p| p.as_str().map(String::from))
                .collect(),
        });
    }
    let ended = json!({"id": "t", "began_at": began, "ts": end, "waited": n("waited")});
    let (said, checks) = measured::measured(&dir, &f, "t", Some(&ended));
    let _ = std::fs::remove_dir_all(&dir);
    println!("{}", json!({"said": said, "checks": checks}));
}
