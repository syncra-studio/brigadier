//! An emulator's boot and shutdown: headless on the host GPU, with its gRPC behind a token for the
//! Device tab's frames (S.4).

use super::BootError;
use super::android::{adb, avd_folder, boot_done, exe, lock_pid, running, sdk};
use brigadier_frames::procs;
use std::fs;
use std::net::TcpListener;
use std::path::Path;
use std::process::Stdio;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

static PORTS: Mutex<()> = Mutex::new(());

fn free(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

/// Its virtual machine crashed while starting, nothing wrong with the device: a second start
/// usually boots.
const CRASHED: &str = "The emulator crashed while starting (its virtual machine stopped), not because of this phone. Boot it again: it usually starts the second time.";
const NO_GPU: &str = "The host GPU couldn't start the emulator's renderer.";
pub(super) const STOPPED: &str = "Stopped: the boot was cut short, so the device is shut down.";

/// Starts `avd` headless and waits until Android has booted; its serial. On the host GPU, else in
/// software where it has none to give, as in WSL: the software renderer costs cores.
/// A stop (`here` false) ends a start this call made, never one already under way.
pub(super) fn boot(data: &Path, here: &dyn Fn() -> bool, avd: &str) -> Result<String, BootError> {
    // One already starting it, as Android Studio checks: a second on its folder would fail.
    if let Some(pid) = avd_folder(avd).and_then(|at| lock_pid(&at)) {
        return starting(data, here, avd, pid);
    }
    super::sdk::main_keys(data, avd);
    match start(data, here, avd, "host") {
        Err(e) if e.reason == NO_GPU => start(data, here, avd, "swiftshader_indirect"),
        done => done,
    }
}

/// The emulator `pid` already starting `avd`, waited for till Android has booted. One that ends
/// first, shut down or crashed, isn't started again behind the owner's back.
fn starting(
    data: &Path,
    here: &dyn Fn() -> bool,
    avd: &str,
    pid: i32,
) -> Result<String, BootError> {
    let limit = Duration::from_secs(300);
    let until = Instant::now() + limit;
    loop {
        if let Some((serial, _)) = running().into_iter().find(|(_, n)| n == avd)
            && boot_done(&serial)
        {
            let _ = super::droid::grpc(data, &serial);
            return Ok(serial);
        }
        if !procs::info(pid).is_some_and(|p| !p.zombie) {
            return Err("The emulator already starting this phone stopped before Android finished starting. Boot it again to start it here.".to_string().into());
        }
        if !here() {
            return Err("Stopped.".into());
        }
        if Instant::now() > until {
            return Err(BootError::timeout(limit, false));
        }
        thread::sleep(Duration::from_secs(1));
    }
}

/// Seconds of quiet on its gRPC after which an emulator Brigadier started ends itself, so one a
/// crash left closes; `keep` talks to each while Brigadier runs.
const IDLE: &str = "300";

/// The daemon's, each minute: running emulator `d`, booted by Brigadier, hears from it.
pub(super) fn keep(data: &Path, d: &super::simctl::Device) {
    if let Ok(mut call) = super::droid::target(data, d) {
        call["op"] = "battery".into();
        let _ = super::helper::call(data, &|| true, call, Duration::from_secs(10));
    }
}

/// adb's server, started out of every job: started through `adb()`, Windows ends it with that
/// call's job, and each later call pays seconds to start another.
fn server(sdk: &Path) {
    let mut c = std::process::Command::new(sdk.join("platform-tools").join(exe("adb")));
    c.arg("start-server")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let Ok(mut child) = brigadier_frames::spawn::detached(&mut c) else {
        return;
    };
    let until = Instant::now() + Duration::from_secs(30);
    while matches!(child.try_wait(), Ok(None)) && Instant::now() < until {
        thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn start(data: &Path, here: &dyn Fn() -> bool, avd: &str, gpu: &str) -> Result<String, BootError> {
    let sdk = sdk().ok_or("Not sent: Android emulators need the Android SDK, which isn't installed. Ask the owner to install it in Extensions › Simulators, then run this again.")?;
    server(&sdk);
    // Ports are picked one boot at a time and held till this emulator has bound them: free()
    // lets go of each at once, so a second boot meanwhile would pick the same ones.
    let ports = super::lock(&PORTS);
    let taken: Vec<String> = running().into_iter().map(|(s, _)| s).collect();
    let port = (5554..5682u16)
        .step_by(2)
        .find(|p| !taken.contains(&format!("emulator-{p}")) && free(*p) && free(p + 1))
        .ok_or("No free emulator port.")?;
    let grpc = (8554..8654u16)
        .find(|p| free(*p))
        .ok_or("No free gRPC port.")?;
    let dir = data.join("sim-records");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let log_path = dir.join(format!("emulator-{avd}.log"));
    let log = fs::File::create(&log_path).map_err(|e| e.to_string())?;
    let mut c = brigadier_frames::spawn::windowless(sdk.join("emulator").join(exe("emulator")));
    let (console, grpc_port) = (port.to_string(), grpc.to_string());
    // Nobody sees the boot animation, and on two cores under Windows' hypervisor it starved
    // system_server till Android's watchdog restarted it, over and over.
    c.args([
        "-avd",
        avd,
        "-port",
        &console,
        "-no-window",
        "-no-boot-anim",
    ])
    // gRPC never runs without its token.
    .args(["-gpu", gpu, "-grpc", &grpc_port, "-grpc-use-token"])
    .args(["-idle-grpc-timeout", IDLE])
    .stdin(Stdio::null())
    .stdout(log.try_clone().map_err(|e| e.to_string())?)
    .stderr(log);
    // A Mac's host GPU gives Android only GLES 3.0, on which Chrome and every WebView abort seconds
    // after a page opens; ANGLE in Android, over the host's Vulkan, gives 3.1 on the same GPU.
    // VulkanNativeSwapchain is left off on headless Mac emulators: with it on, emulator 37.3
    // leaks uncomposited app frames into gRPC streamScreenshot over the notification shade and
    // corrupts the top ScreenDecorOverlay band into horizontal stripes.
    if cfg!(target_os = "macos") && gpu == "host" {
        c.args([
            "-feature",
            "GuestAngle",
            "-feature",
            "-VulkanNativeSwapchain",
        ]);
    }
    // Its own group: a daemon restart leaves it running, as simctl's devices.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut c, 0);
    let mut child = c
        .spawn()
        .map_err(|e| format!("The emulator didn't start: {e}"))?;
    let bound = Instant::now() + Duration::from_secs(60);
    while (free(port) || free(grpc))
        && Instant::now() < bound
        && matches!(child.try_wait(), Ok(None))
    {
        thread::sleep(Duration::from_millis(250));
    }
    drop(ports);
    let serial = format!("emulator-{port}");
    // Save the token once the emulator binds, while its discovery file is still available.
    let _ = super::droid::grpc(data, &serial);
    let limit = Duration::from_secs(300);
    let until = Instant::now() + limit;
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            let text = fs::read_to_string(&log_path).unwrap_or_default();
            if text.contains("Could not start renderer") {
                return Err(NO_GPU.into());
            }
            let said = (text.lines().rev()).find(|l| l.contains("ERROR") || l.contains("FATAL"));
            // Killed with nothing said: its virtual machine crashed, as emulator 37.3.10's first
            // boot on an Intel Mac did once (abort in hvf_vcpu_exec); its log's last line is noise.
            // shortcut: Unix's signals only; upgrade if a Windows crash shows the same way.
            #[cfg(unix)]
            let crashed = std::os::unix::process::ExitStatusExt::signal(&status).is_some();
            #[cfg(not(unix))]
            let crashed = {
                let _ = status;
                false
            };
            if crashed && said.is_none() {
                return Err(CRASHED.into());
            }
            let why = said
                .or(text.lines().rev().find(|l| !l.trim().is_empty()))
                .unwrap_or("no reason given");
            // Its own advice for the one that needs the user: hardware acceleration's.
            let fix = match text.contains("requires hardware acceleration") {
                true if cfg!(windows) => {
                    " Turn on Windows Hypervisor Platform in Windows Features, then restart."
                }
                true => {
                    " Let this user use KVM: `sudo gpasswd -a $USER kvm`, then log out and back in."
                }
                false => "",
            };
            return Err(format!("The emulator stopped while starting: {}{fix}", why.trim()).into());
        }
        if boot_done(&serial) {
            break;
        }
        // Without a renderer it runs on and never boots.
        let no_gpu = (fs::read_to_string(&log_path).unwrap_or_default())
            .contains("Could not start renderer");
        let stopped = !here();
        if no_gpu || stopped || Instant::now() > until {
            let _ = adb(&["-s", &serial, "emu", "kill"], 15);
            // On Windows the child is only the launcher: its qemu goes with its tree. Elsewhere
            // the launcher becomes qemu.
            #[cfg(windows)]
            let _ = brigadier_core::adapters::setup::run(
                std::process::Command::new("taskkill").args([
                    "/F",
                    "/T",
                    "/PID",
                    &child.id().to_string(),
                ]),
                15,
            );
            let _ = child.kill();
            let _ = child.wait();
            if stopped {
                super::records::unbooted(data, avd);
                return Err(STOPPED.into());
            }
            return Err(match no_gpu {
                true => NO_GPU.into(),
                false => BootError::timeout(limit, true),
            });
        }
        thread::sleep(Duration::from_secs(1));
    }
    // Reaped when it ends.
    thread::spawn(move || child.wait());
    // Its gRPC token kept now, in case its discovery ini goes while it runs (droid.rs).
    let _ = super::droid::grpc(data, &serial);
    Ok(serial)
}

/// An emulator still starting `avd`, before adb lists it: its process ends.
pub(super) fn end_starting(avd: &str) -> Result<(), String> {
    let pid = avd_folder(avd).and_then(|at| lock_pid(&at));
    if let Some(p) = pid.and_then(procs::info) {
        procs::kill_checked(p.pid, p.start_us);
    }
    let until = Instant::now() + Duration::from_secs(30);
    while pid.is_some_and(|pid| procs::info(pid).is_some_and(|p| !p.zombie)) {
        if Instant::now() > until {
            return Err("Asked the starting emulator to stop, and it's still running.".into());
        }
        thread::sleep(Duration::from_millis(500));
    }
    Ok(())
}

pub(super) fn shutdown(serial: &str) -> Result<(), String> {
    super::control::stop_for_shutdown(serial);
    // A route replays into the AVD it began on.
    if let Some(avd) = super::android::avd_name(serial) {
        super::control::stop_route(&avd);
    }
    adb(&["-s", serial, "emu", "kill"], 30)?;
    let until = Instant::now() + Duration::from_secs(30);
    while running().iter().any(|(s, _)| s == serial) {
        if Instant::now() > until {
            return Err("Asked the emulator to stop, and it's still running.".into());
        }
        thread::sleep(Duration::from_millis(500));
    }
    Ok(())
}
