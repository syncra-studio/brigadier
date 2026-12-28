//! GitHub (`gh`), GitLab (`glab`), and Bitbucket (Brigadier Keychain API token + `bkt` fallback)
//! forge management [D616, D624, D625, D1030].

use super::{close, in_terminal, run_state, still_running};
use crate::flag;
use brigadier_core::adapters::{self, setup as tools};
use brigadier_core::host::{
    self,
    accounts::{self, Cli},
};
use brigadier_core::{Run, SETUP, Spec, session_dir};
use brigadier_frames::log::{self, Reader};
use brigadier_frames::system;
use serde_json::{Value, json};
use std::io::Read;
use std::path::Path;
use std::{io, iter, thread};

struct Forge {
    name: &'static str,
    label: &'static str,
    cli: &'static str,
    auth: &'static str,
    multi_account: bool,
    docs: &'static str,
    /// Its config file, and the host its logins are kept under there.
    config: &'static Cli,
    host: &'static str,
    sign_in: &'static [&'static str],
}

const FORGES: [Forge; 3] = [
    Forge {
        name: "github",
        label: "GitHub",
        cli: "gh",
        auth: "cli",
        multi_account: true,
        docs: "https://cli.github.com/manual/",
        config: &accounts::GH,
        host: "github.com",
        sign_in: &[
            "auth",
            "login",
            "--hostname",
            "github.com",
            "--web",
            "--git-protocol",
            "https",
            "--skip-ssh-key",
        ],
    },
    Forge {
        name: "gitlab",
        label: "GitLab",
        cli: "glab",
        auth: "cli",
        multi_account: false,
        docs: "https://gitlab.com/gitlab-org/cli",
        config: &accounts::GLAB,
        host: "gitlab.com",
        sign_in: &[
            "auth",
            "login",
            "--hostname",
            "gitlab.com",
            "--device",
            "--git-protocol",
            "https",
        ],
    },
    Forge {
        name: "bitbucket",
        label: "Bitbucket",
        cli: "bkt",
        auth: "token",
        multi_account: true,
        docs: "https://support.atlassian.com/bitbucket-cloud/docs/api-tokens/",
        config: &accounts::BKT,
        host: "bitbucket.org",
        sign_in: &["auth", "login", "--web"],
    },
];

pub(super) fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let Some(name) = args.get(1) else {
        let forges = thread::scope(|s| {
            let all = FORGES.each_ref().map(|f| s.spawn(move || card(data, f)));
            all.map(|t| t.join().unwrap_or_default())
        });
        return Ok(json!({"ok": true, "forges": forges}));
    };
    let f = (FORGES.iter().find(|f| f.name == name))
        .ok_or_else(|| io::Error::other(format!("unknown forge {name}")))?;
    let id = format!("{SETUP}forge-{}", f.name);
    if f.name == "bitbucket" {
        return match args.get(2).map(String::as_str) {
            Some("sign-in") => bitbucket_sign_in(data, args),
            Some("sign-out") => {
                let account = flag(args, "--account");
                host::bitbucket_sign_out(data, account)?;
                Ok(json!({"ok": true}))
            }
            Some("bkt-sign-in") => sign_in(data, f, &id),
            Some("close") => close(data, &id).map(|()| json!({"ok": true})),
            _ => Err(io::Error::other(
                "usage: brigadier forges bitbucket sign-in --email <email> [--token <token>] | sign-out [--account <login>] | bkt-sign-in | close",
            )),
        };
    }
    match args.get(2).map(String::as_str) {
        Some("sign-in") => sign_in(data, f, &id),
        Some("close") => close(data, &id).map(|()| json!({"ok": true})),
        _ => Err(io::Error::other(
            "usage: brigadier forges [github|gitlab sign-in|close | bitbucket sign-in|sign-out|bkt-sign-in|close]",
        )),
    }
}

fn bitbucket_sign_in(data: &Path, args: &[String]) -> io::Result<Value> {
    let email = flag(args, "--email").unwrap_or("");
    let token = match flag(args, "--token") {
        Some(t) => t.to_string(),
        None => {
            let mut buf = String::new();
            io::stdin().read_to_string(&mut buf)?;
            buf.trim().to_string()
        }
    };
    if token.is_empty() {
        return Err(io::Error::other(
            "Pass --token <token> or provide the Bitbucket API token on stdin.",
        ));
    }
    let mut info = host::bitbucket_sign_in(data, email, &token)?;
    info["ok"] = true.into();
    Ok(info)
}

fn card(data: &Path, f: &Forge) -> Value {
    let exe = tools::find(f.cli, &[]);
    let has_cli = exe.is_some();
    let logins = if f.name == "bitbucket" {
        host::bitbucket_logins(data)
    } else if has_cli {
        accounts::logins(f.config, f.host)
    } else {
        vec![]
    };
    if f.name == "github" && !logins.is_empty() {
        host::keep_github_logins(&data.join("avatars"), &logins);
    }
    let mut out = json!({
        "name": f.name,
        "label": f.label,
        "cli": has_cli,
        "cli_name": f.cli,
        "auth": f.auth,
        "multi_account": f.multi_account,
        "logins": logins,
        "docs": f.docs,
        "setup": state(data, &format!("{SETUP}forge-{}", f.name)),
    });
    if f.name == "bitbucket" {
        out["bkt"] = host::bitbucket_has_bkt().into();
        let token_logins: Vec<String> = host::bitbucket_accounts(data)
            .into_iter()
            .map(|a| a.login)
            .collect();
        out["token_logins"] = token_logins.into();
    }
    out
}

/// Its sign-in's state, with the one-time code and its page while it waits for them.
fn state(data: &Path, id: &str) -> Value {
    let mut state = run_state(data, id, None);
    if state["running"] != true {
        return state;
    }
    let mut out = vec![];
    if let Ok(mut r) = Reader::open(&session_dir(data, id).join("log"), 0, 0) {
        while let Ok(Some(f)) = r.next_with(|k| k == log::PTY) {
            out.extend_from_slice(&f.data);
        }
    }
    let text = String::from_utf8_lossy(&out);
    if let Some(code) = device_code(&text) {
        state["device_code"] = code.into();
        // Its page is the link after the code: gh prints a tip with a link of its own before it.
        let at = text.to_ascii_lowercase().find("one-time code").unwrap_or(0);
        state["code_page"] = system::code_page(text[at..].as_bytes()).into();
    }
    state
}

/// gh and glab both print "First copy your one-time code: XXXX-XXXX"; gh, once it copied it,
/// "One-time code (XXXX-XXXX) copied to clipboard".
fn device_code(text: &str) -> Option<String> {
    let at = text.to_ascii_lowercase().find("one-time code")? + "one-time code".len();
    let code: String = (text[at..].trim_start_matches([':', ' ', '(']).chars())
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    (code.len() >= 4).then_some(code)
}

fn sign_in(data: &Path, f: &Forge, id: &str) -> io::Result<Value> {
    if let Some(running) = still_running(data, id)? {
        return Ok(running);
    }
    let exe = tools::find(f.cli, &[])
        .ok_or_else(|| io::Error::other(format!("{} ({}) isn't installed.", f.label, f.cli)))?;
    let spec = Spec {
        id: id.into(),
        backend: f.name.into(),
        mode: "pty".into(),
        cwd: system::home_path("").display().to_string(),
        opts: [("setup".to_string(), "sign-in".to_string())].into(),
        created: log::now_ms(),
        ..Default::default()
    };
    let mut env = adapters::base_env(&Run::own_login(&spec), &exe, &[]);
    // No questions in its own prompt, no colours or terminal queries: its code and page print at once.
    let quiet = [
        ("GH_PROMPT_DISABLED", "1"),
        ("GLAB_NO_PROMPT", "1"),
        ("NO_PROMPT", "1"),
        ("NO_COLOR", "1"),
        ("TERM", "dumb"),
    ];
    env.extend(quiet.map(|(k, v)| (k.to_string(), v.to_string())));
    let argv = iter::once(exe.display().to_string()).chain(f.sign_in.iter().map(|w| w.to_string()));
    in_terminal(data, &spec, argv.collect(), env, Some(500), Some(10))
}
