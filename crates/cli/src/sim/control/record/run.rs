//! The recorders' processes: started once they say they record, and an Android one stopped whole.

use crate::sim::android;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

pub(super) fn wait_child(child: &mut Child, limit: Duration) {
    let until = Instant::now() + limit;
    while Instant::now() < until {
        if matches!(child.try_wait(), Ok(Some(_)) | Err(_)) {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Spawns `cmd`, waits up to `timeout` for a line containing `ready` on its piped stream,
/// and keeps draining that stream in the background so the child never blocks on a full pipe.
pub(super) fn spawn_ready(
    mut cmd: Command,
    ready: &str,
    timeout: Duration,
    read_stdout: bool,
) -> Result<Child, String> {
    if read_stdout {
        cmd.stdout(Stdio::piped()).stderr(Stdio::null());
    } else {
        cmd.stdout(Stdio::null()).stderr(Stdio::piped());
    }
    cmd.stdin(Stdio::null());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Couldn't start recording: {e}"))?;
    let (tx, rx) = mpsc::channel::<String>();
    let pipe: Option<Box<dyn std::io::Read + Send>> = match read_stdout {
        true => child.stdout.take().map(|p| Box::new(p) as _),
        false => child.stderr.take().map(|p| Box::new(p) as _),
    };
    let pipe = pipe.ok_or("Couldn't read recorder output.")?;
    std::thread::spawn(move || {
        for line in BufReader::new(pipe).lines().map_while(Result::ok) {
            let _ = tx.send(line);
        }
    });
    let deadline = Instant::now() + timeout;
    // The recorder's last line says why it stopped ("A recording is already in progress").
    let mut last = String::new();
    while let Some(left) = deadline.checked_duration_since(Instant::now()) {
        match rx.recv_timeout(left) {
            Ok(line) => {
                if line.contains(ready) {
                    // Keep draining so the writer never blocks on a full pipe.
                    std::thread::spawn(move || while rx.recv().is_ok() {});
                    return Ok(child);
                }
                let trimmed = line.trim().trim_end_matches('.');
                if !trimmed.is_empty() {
                    last = trimmed.to_string();
                }
            }
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(if last.is_empty() {
        "The recorder didn't start in time.".into()
    } else {
        format!("The recording didn't start: {last}.")
    })
}

pub(super) fn pull_android(serial: &str, remote: &str, dest: &PathBuf) -> Result<(), String> {
    let q = android::quote(remote);
    // Interrupt only this file's screenrecord cleanly, bounding the wait to 10 s; it fails if it
    // still runs. Found by its pid: `pkill -f` would match this script's own shell, whose line
    // names the file. One line for the device's shell: `shell` would quote it as one word.
    let pid = format!(
        "p=; for x in $(pidof screenrecord); do grep -qF {q} /proc/$x/cmdline 2>/dev/null && p=$x; done"
    );
    let stop_cmd = format!(
        "{pid}; [ -z \"$p\" ] || {{ kill -INT $p; i=0; \
         while [ -d /proc/$p ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done; [ ! -d /proc/$p ]; }}"
    );
    let remove = || android::adb(&["-s", serial, "shell", &format!("rm -f {q}")], 10);
    if let Err(e) = android::adb(&["-s", serial, "shell", &stop_cmd], 20) {
        let kill = format!("{pid}; [ -z \"$p\" ] || kill -KILL $p");
        let _ = android::adb(&["-s", serial, "shell", &kill], 10);
        let _ = remove();
        return Err(format!(
            "The recording didn't stop cleanly, so it wasn't saved: {e}"
        ));
    }
    let part = dest.with_extension("mp4.part");
    let pull = android::adb(
        &["-s", serial, "pull", remote, &part.to_string_lossy()],
        120,
    );
    let _ = remove();
    if let Err(e) = pull {
        let _ = fs::remove_file(&part);
        return Err(e);
    }
    if fs::metadata(&part).map_or(0, |m| m.len()) == 0 {
        let _ = fs::remove_file(&part);
        return Err("The recording was empty or lost.".into());
    }
    fs::rename(&part, dest).map_err(|e| {
        let _ = fs::remove_file(&part);
        format!("Couldn't save recording: {e}")
    })
}
