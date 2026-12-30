use super::{run_state, still_running};
use crate::{accounts, owner};
use brigadier_core::adapters::{self, Adapter};
use brigadier_core::{self as core, Run, SETUP, Spec, session_dir};
use brigadier_frames::log;
use brigadier_frames::system;
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::Path;

/// The agent's setup run: which, whether it still runs, and how it ended.
pub(super) fn setup_state(data: &Path, a: &dyn Adapter) -> Value {
    run_state(data, &format!("{SETUP}{}", a.name()), Some(a))
}

/// Types a code pasted from the sign-in's code page into the sign-in, as its adapter takes it.
pub(super) fn send_code(data: &Path, a: &dyn Adapter, id: &str, code: &str) -> io::Result<Value> {
    let code = a.sign_in_code(code).map_err(io::Error::other)?;
    let ping = owner::call(data, id, json!({"op": "ping"})).unwrap_or_default();
    if ping["child"].is_null() || !a.code_page() {
        let label = a.label();
        return Err(io::Error::other(format!(
            "{label}'s sign-in isn't waiting for a code. Sign in again."
        )));
    }
    let reply = owner::call(
        data,
        id,
        json!({"op": "keys", "spawn": ping["spawn"], "bytes": format!("{code}\r")}),
    )?;
    if reply["ok"] != true {
        return Err(io::Error::other(
            reply["error"]
                .as_str()
                .unwrap_or("The sign-in didn't take the code.")
                .to_string(),
        ));
    }
    Ok(json!({"ok": true}))
}

/// Runs the vendor's installer, or the CLI's own sign-in or updater (else its installer again), in a
/// terminal on a host [D45, D60, D2082]. The setup run's action names which; an added account's
/// sign-in is its CLI's own, with its home variable on the account.
/// `browser`: a sign-in on this computer, by its own browser where the agent's `sign_in` gives a code.
/// A run still going is shown again, unless the code is asked for in place of the browser; an ended
/// one is replaced. One sign-in per agent at a time, on whichever account: a second browser one would
/// end the first.
pub(crate) fn start(
    data: &Path,
    a: &dyn Adapter,
    id: &str,
    action: &str,
    account: Option<&str>,
    (cols, rows): (Option<u16>, Option<u16>),
) -> io::Result<Value> {
    let browser = action == "browser" && account.is_none() && a.onboarding().code_minutes.is_some();
    let action = if action == "browser" {
        "sign-in"
    } else {
        action
    };
    if let Some(running) = still_running(data, id)? {
        let by_browser = |s: Spec| s.opts.contains_key("browser");
        if browser || action != "sign-in" || !core::load(data, id).is_ok_and(by_browser) {
            return Ok(running);
        }
        close(data, id)?;
    }
    if action == "sign-in" {
        no_other_sign_in(data, a, id)?;
    }
    let mut run = Run::own_login(&setup_spec(a, id, action));
    if browser {
        run.opts.insert("browser".into(), String::new());
    }
    let home = account.zip(a.accounts());
    if let Some((acc, x)) = &home {
        run.starts_on = Some((*acc).into());
        run.account = Some((x.var.into(), core::account_home(data, acc)));
    }
    let words = match (action, home) {
        ("sign-in", Some((_, x))) => Some(x.sign_in),
        ("sign-in", None) if browser => a.accounts().map(|x| x.sign_in),
        ("sign-in", None) => Some(a.sign_in().ok_or_else(|| io::Error::other("no sign-in"))?.1),
        ("update", _) => a.update(a.exe().as_deref()),
        _ => None,
    };
    let open_page = browser && a.browser_helper();
    let (argv, env) = if let Some(words) = words {
        let exe = a
            .exe()
            .ok_or_else(|| io::Error::other(format!("{} is not installed", a.label())))?;
        let mut argv: Vec<String> = std::iter::once(exe.display().to_string())
            .chain(words.iter().map(|w| w.to_string()))
            .collect();
        let env = if action == "sign-in" {
            if open_page {
                argv = vec![
                    brigadier_frames::beside("brigadier").display().to_string(),
                    "helper".into(),
                    a.name().into(),
                    "sign-in".into(),
                    exe.display().to_string(),
                ];
            } else {
                argv.extend(a.sign_in_args(&run));
            }
            a.sign_in_env(&run, &exe)
        } else {
            adapters::base_env(&run, &exe, &a.login_keys(&run))
        };
        (argv, env)
    } else {
        let line = a
            .install()
            .ok_or_else(|| io::Error::other("no installer"))?;
        let argv = system::install_argv(line);
        let env = adapters::base_env(&run, Path::new(&argv[0]), &[]);
        (argv, env)
    };
    let mut reply = in_terminal(data, &run, argv, env, cols, rows)?;
    if open_page {
        reply["open_page"] = true.into();
    }
    Ok(reply)
}

/// Refuses while a sign-in of this agent other than `id` is open, on whichever account.
pub(crate) fn no_other_sign_in(data: &Path, a: &dyn Adapter, id: &str) -> io::Result<()> {
    let own = format!("{SETUP}{}", a.name());
    let open = accounts::accounts_of(&accounts::load(data), a.name())
        .into_iter()
        .filter(|(acc, _)| !acc.is_empty())
        .map(|(acc, _)| accounts::sign_in_id(a.name(), &acc))
        .chain([own])
        .filter(|other| other != id)
        .map(|other| run_state(data, &other, None))
        .any(|s| s["running"] == true && s["action"] == "sign-in");
    if open {
        return Err(io::Error::other(format!(
            "Another {} sign-in is still open. Finish or cancel it first.",
            a.label()
        )));
    }
    Ok(())
}

fn setup_spec(a: &dyn Adapter, id: &str, action: &str) -> Spec {
    Spec {
        id: id.into(),
        backend: a.name().into(),
        mode: "pty".into(),
        cwd: system::home_path("").display().to_string(),
        opts: [("setup".to_string(), action.to_string())].into(),
        created: log::now_ms(),
        ..Default::default()
    }
}

/// Starts `argv` in a terminal on the setup run's own host [D45, D60].
pub fn in_terminal(
    data: &Path,
    spec: &Spec,
    argv: Vec<String>,
    env: Vec<(String, String)>,
    cols: Option<u16>,
    rows: Option<u16>,
) -> io::Result<Value> {
    let spec = core::create(data, spec)?;
    owner::ensure(data, &spec)?;
    let env: serde_json::Map<String, Value> = env.into_iter().map(|(k, v)| (k, v.into())).collect();
    // The environment reaches the host over its socket only: the log records the argv, never it.
    let mut req = json!({"op": "spawn", "argv": argv, "env": env, "cwd": spec.cwd, "pty": true, "keep_stdin": true,
        "cols": cols.unwrap_or(100), "rows": rows.unwrap_or(30), "backend": spec.backend});
    if browser_sign_in(&spec).is_some() {
        req["browsers"] = json!(adapters::guard::browser::PROGRAMS);
        #[cfg(windows)]
        if let Some(exe) = default_browser() {
            req["browsers"].as_array_mut().unwrap().push(exe.into());
        }
    }
    let mut reply = owner::call(data, &spec.id, req)?;
    reply["id"] = spec.id.clone().into();
    Ok(reply)
}

/// Added accounts run the CLI directly, even when onboarding uses a browser helper.
/// Interactive prompts on Linux still need a controlling terminal.
fn browser_sign_in(spec: &Spec) -> Option<&'static dyn Adapter> {
    adapters::get(&spec.backend).filter(|a| {
        spec.opts
            .get("setup")
            .is_some_and(|action| action == "sign-in")
            && (spec.starts_on.is_some() || !a.browser_helper())
            && (cfg!(windows) || cfg!(target_os = "linux") && !a.sign_in_prompts())
    })
}

/// The registered https handler can be a browser we don't know by name.
#[cfg(windows)]
fn default_browser() -> Option<String> {
    use windows_sys::Win32::UI::Shell::{
        ASSOCF_IS_PROTOCOL, ASSOCF_NOFIXUPS, ASSOCSTR_EXECUTABLE, AssocQueryStringW,
    };
    let mut path = vec![0; 32768];
    let mut len = path.len() as u32;
    let result = unsafe {
        AssocQueryStringW(
            ASSOCF_IS_PROTOCOL | ASSOCF_NOFIXUPS,
            ASSOCSTR_EXECUTABLE,
            windows_sys::w!("https"),
            windows_sys::w!("open"),
            path.as_mut_ptr(),
            &mut len,
        )
    };
    (result == 0 && len > 1).then(|| String::from_utf16_lossy(&path[..len as usize - 1]))
}

/// Stops a setup run and removes its folder: nothing of it stays [D35].
pub fn close(data: &Path, id: &str) -> io::Result<()> {
    let _ = owner::call(data, id, json!({"op": "stop", "by": "user"}));
    owner::release(data, id)?;
    match fs::remove_dir_all(session_dir(data, id)) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// The app's quit: each ended setup run's host goes, its folder kept so a failed one still says why
/// when the app opens again. Cancel waiting sign-ins too, but never cut an install short.
pub(crate) fn release_ended(data: &Path) {
    for entry in (fs::read_dir(data.join("setup")).into_iter().flatten()).flatten() {
        let id = format!("{SETUP}{}", entry.file_name().to_string_lossy());
        if !super::state::runs(data, &id).0 {
            let _ = owner::release(data, &id);
        } else if let Ok(spec) = core::load(data, &id)
            && let Some(a) = browser_sign_in(&spec)
            && close(data, &id).is_ok()
            && let Some(account) = spec.starts_on
        {
            let _ = accounts::settle(data, a, &account, true);
        }
    }
}
