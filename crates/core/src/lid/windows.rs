//! Windows: the active power plan's lid action (LIDACTION), AC and DC, set to 0, Do nothing, while
//! wanted (D1 of #868). The plan's own ACL lets Users write it, so no administrator. The marker
//! records the plan, both old values and the guard's token before anything is written. The guard
//! is a hidden PowerShell started outside the daemon's job and process tree, so ending either
//! doesn't end it; it puts the values back with powercfg once the daemon is gone.

use super::{Battery, dry_run, marker, read_note};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::Once;
use std::sync::atomic::{AtomicU8, Ordering};
use std::time::{Duration, Instant};
use std::{fs, io, ptr, thread};
use windows_sys::Win32::Foundation::{CloseHandle, LocalFree};
use windows_sys::Win32::Security::{
    AdjustTokenPrivileges, LookupPrivilegeValueW, SE_PRIVILEGE_ENABLED, SE_SHUTDOWN_NAME,
    TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES,
};
use windows_sys::Win32::System::Power::*;
use windows_sys::Win32::System::Registry::KEY_WRITE;
use windows_sys::Win32::System::Threading::{
    CREATE_BREAKAWAY_FROM_JOB, CREATE_NO_WINDOW, GetCurrentProcess, OpenProcessToken,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::core::GUID;

const SUB_BUTTONS: GUID = GUID::from_u128(0x4f971e89_eebd_4455_a8de_9e59040e7347);
const LIDACTION: GUID = GUID::from_u128(0x5ca83367_6e45_459f_a27b_476b1d01c936);
const LIDSWITCH_STATE_CHANGE: GUID = GUID::from_u128(0xba3e0f4d_b817_4094_a2d1_d56379e6a0f3);
const DEVICE_NOTIFY_CALLBACK: u32 = 2;
const PBT_POWERSETTINGCHANGE: u32 = 0x8013;
/// How long a guard has to say it is watching before the hold is refused.
const GUARD_READY: Duration = Duration::from_secs(15);

/// The lid as Windows last said: 0 closed, 1 open, 2 not known yet.
static LID: AtomicU8 = AtomicU8::new(2);

fn check(code: u32) -> io::Result<()> {
    match code {
        0 => Ok(()),
        c => Err(io::Error::from_raw_os_error(c as i32)),
    }
}

fn text(g: &GUID) -> String {
    let n = (u128::from(g.data1) << 96)
        | (u128::from(g.data2) << 80)
        | (u128::from(g.data3) << 64)
        | u128::from(u64::from_be_bytes(g.data4));
    let h = format!("{n:032x}");
    format!(
        "{}-{}-{}-{}-{}",
        &h[..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..]
    )
}

fn active() -> io::Result<GUID> {
    let mut p = ptr::null_mut();
    check(unsafe { PowerGetActiveScheme(ptr::null_mut(), &mut p) })?;
    let g = unsafe { *p };
    unsafe { LocalFree(p.cast()) };
    Ok(g)
}

/// The plan's lid action, AC and DC.
fn read(scheme: &GUID) -> io::Result<(u32, u32)> {
    let (mut ac, mut dc) = (0, 0);
    check(unsafe {
        PowerReadACValueIndex(ptr::null_mut(), scheme, &SUB_BUTTONS, &LIDACTION, &mut ac)
    })?;
    check(unsafe {
        PowerReadDCValueIndex(ptr::null_mut(), scheme, &SUB_BUTTONS, &LIDACTION, &mut dc)
    })?;
    Ok((ac, dc))
}

/// Writes both, then applies the active plan again: a plan's change takes effect only then. It
/// stays the active one, so a write to another plan never switches to it.
fn write(scheme: &GUID, ac: u32, dc: u32) -> io::Result<()> {
    check(unsafe {
        PowerWriteACValueIndex(ptr::null_mut(), scheme, &SUB_BUTTONS, &LIDACTION, ac)
    })?;
    check(unsafe {
        PowerWriteDCValueIndex(ptr::null_mut(), scheme, &SUB_BUTTONS, &LIDACTION, dc)
    })?;
    check(unsafe { PowerSetActiveScheme(ptr::null_mut(), &active()?) })
}

/// The marker's plan and old values.
fn record(data: &Path) -> io::Result<(Value, GUID, u32, u32)> {
    let note = read_note(&marker(data));
    let unreadable = || io::Error::other("the lid's marker can't be read");
    let scheme = note["scheme"]
        .as_str()
        .ok_or_else(unreadable)?
        .replace('-', "");
    let scheme = u128::from_str_radix(&scheme, 16).map_err(|_| unreadable())?;
    let value = |k: &str| note[k].as_u64().map(|v| v as u32).ok_or_else(unreadable);
    let (ac, dc) = (value("ac")?, value("dc")?);
    Ok((note, GUID::from_u128(scheme), ac, dc))
}

/// Shown only where Windows reports a lid (D4 of #868) and neither the plan's ACL nor a policy
/// keeps this user from writing the lid action. Changes nothing.
pub fn shown() -> bool {
    let mut caps: SYSTEM_POWER_CAPABILITIES = unsafe { std::mem::zeroed() };
    let lid = unsafe { GetPwrCapabilities(&mut caps) } && caps.LidPresent;
    lid && [ACCESS_AC_POWER_SETTING_INDEX, ACCESS_DC_POWER_SETTING_INDEX]
        .iter()
        .all(|&a| unsafe { PowerSettingAccessCheckEx(a, &LIDACTION, KEY_WRITE) } == 0)
}

/// Nothing to set up: Users may write the plan.
pub fn install() -> io::Result<()> {
    Ok(())
}

pub fn authorized() -> bool {
    true
}

/// Do nothing on power and on battery, in the active plan.
pub fn sleep_disabled() -> Option<bool> {
    let (ac, dc) = read(&active().ok()?).ok()?;
    Some(ac == 0 && dc == 0)
}

/// Records the active plan's values, starts the guard and waits until it watches, then sets both
/// to Do nothing. A write that fails part way keeps the marker and guard: the next try restores it.
pub fn take(data: &Path) -> io::Result<Option<Child>> {
    listen();
    let scheme = active()?;
    let (ac, dc) = read(&scheme)?;
    let me = brigadier_frames::win::open(std::process::id(), PROCESS_QUERY_LIMITED_INFORMATION);
    let start = me
        .as_ref()
        .and_then(brigadier_frames::win::start_us)
        .ok_or_else(|| io::Error::other("can't read the daemon's start time"))?;
    let token = now_ms();
    let note = json!({"pid": std::process::id(), "start": start, "guard": token,
        "scheme": text(&scheme), "ac": ac, "dc": dc});
    crate::write_atomic(&marker(data), note.to_string().as_bytes())?;
    if dry_run() {
        return Ok(None);
    }
    if let Err(e) = guard(data, start, token) {
        let _ = fs::remove_file(marker(data));
        return Err(e);
    }
    write(&scheme, 0, 0)?;
    Ok(None)
}

/// Writes the marker's values back on its plan.
pub fn restore(data: &Path) -> io::Result<()> {
    if dry_run() {
        eprintln!("brigadierd: dry run: would restore the lid action");
        return Ok(());
    }
    let (_, scheme, ac, dc) = record(data)?;
    write(&scheme, ac, dc)
}

/// The user switched plans while held: the old plan gets its values back, then the new one is
/// recorded, the marker before the write, and taken. The guard follows the marker by its token.
pub fn follow(data: &Path) -> io::Result<()> {
    let now = active()?;
    let (mut note, scheme, ac, dc) = record(data)?;
    if text(&scheme) == text(&now) {
        // A write that failed after the marker moved here, or one undone while held, is done again.
        return match read(&now)? {
            (0, 0) => Ok(()),
            _ => write(&now, 0, 0),
        };
    }
    write(&scheme, ac, dc)?;
    let (ac, dc) = read(&now)?;
    note["scheme"] = text(&now).into();
    note["ac"] = ac.into();
    note["dc"] = dc.into();
    crate::write_atomic(&marker(data), note.to_string().as_bytes())?;
    write(&now, 0, 0)
}

/// From GetSystemPowerStatus; none without a system battery.
pub fn battery() -> Option<Battery> {
    let mut s: SYSTEM_POWER_STATUS = unsafe { std::mem::zeroed() };
    if unsafe { GetSystemPowerStatus(&mut s) } == 0
        || s.BatteryFlag & 128 != 0
        || s.BatteryLifePercent > 100
    {
        return None;
    }
    Some(Battery {
        percent: s.BatteryLifePercent.into(),
        used: s.ACLineStatus == 0,
    })
}

/// A PowerShell that waits on the daemon's process, by pid and start time so a reused pid isn't
/// taken for it, and puts the marker's values back once it is gone, if the marker is still its
/// own. It leaves once the marker isn't. It is started by a first PowerShell that exits, outside
/// the daemon's job (refused if the job won't let it out) and process tree, and writes `ready`
/// with its token once it has the daemon's handle.
fn guard(data: &Path, start: u64, token: u64) -> io::Result<()> {
    let ready = data.join("sleep-guard-ready");
    let _ = fs::remove_file(&ready);
    let quote = |p: &Path| p.display().to_string().replace('\'', "''");
    let (m, r, pid) = (quote(&marker(data)), quote(&ready), std::process::id());
    let read =
        "$n = Get-Content -Raw -LiteralPath $m -ErrorAction SilentlyContinue | ConvertFrom-Json";
    let script = [
        format!("$m = '{m}'"),
        format!("$p = Get-Process -Id {pid} -ErrorAction SilentlyContinue"),
        format!(
            "if ($p -and [math]::Abs(([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds() * 1000 - {start}) -lt 1000000) \
             {{ $null = $p.Handle; Set-Content -LiteralPath '{r}' -Value {token} }} else {{ $p = $null }}"
        ),
        format!(
            "while ($p -and -not $p.WaitForExit(5000)) {{ if (-not (Test-Path -LiteralPath $m)) {{ exit }}; {read}; \
             if ($n -and $n.guard -ne {token}) {{ exit }} }}"
        ),
        read.to_string(),
        format!(
            "if ($n.guard -eq {token}) {{ powercfg /setacvalueindex $n.scheme SUB_BUTTONS LIDACTION $n.ac; \
             if (!$LASTEXITCODE) {{ powercfg /setdcvalueindex $n.scheme SUB_BUTTONS LIDACTION $n.dc }}; \
             if (!$LASTEXITCODE) {{ powercfg /setactive SCHEME_CURRENT }}; \
             if (!$LASTEXITCODE) {{ Remove-Item -LiteralPath $m }} }}"
        ),
    ]
    .join("; ")
    .replace('\'', "''");
    let launch = format!(
        "$e = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes('{script}')); \
         Start-Process powershell.exe -NoNewWindow -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand',$e"
    );
    Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &launch])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB)
        .spawn()
        .map_err(|e| {
            io::Error::other(format!(
                "can't start the lid's guard outside the daemon's job: {e}"
            ))
        })?
        .wait()?;
    let by = Instant::now() + GUARD_READY;
    while Instant::now() < by {
        if fs::read_to_string(&ready).is_ok_and(|t| t.trim() == token.to_string()) {
            let _ = fs::remove_file(&ready);
            return Ok(());
        }
        thread::sleep(Duration::from_millis(100));
    }
    Err(io::Error::other("the lid's guard didn't start"))
}

/// Listens for the lid from the first hold on; Windows says its state at once.
fn listen() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        unsafe extern "system" fn lid(
            _: *const core::ffi::c_void,
            kind: u32,
            s: *const core::ffi::c_void,
        ) -> u32 {
            let s = s.cast::<POWERBROADCAST_SETTING>();
            if kind == PBT_POWERSETTINGCHANGE && !s.is_null() && unsafe { (*s).DataLength } >= 1 {
                LID.store(unsafe { (*s).Data[0] }, Ordering::Relaxed);
            }
            0
        }
        // Kept for the daemon's life: it is never unregistered.
        let params = Box::leak(Box::new(DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS {
            Callback: Some(lid),
            Context: ptr::null_mut(),
        }));
        let mut handle = ptr::null_mut();
        let code = unsafe {
            PowerSettingRegisterNotification(
                &LIDSWITCH_STATE_CHANGE,
                DEVICE_NOTIFY_CALLBACK,
                ptr::from_mut(params).cast(),
                &mut handle,
            )
        };
        if code != 0 {
            eprintln!(
                "brigadierd: can't listen for the lid: {}",
                io::Error::from_raw_os_error(code as i32)
            );
        }
    });
}

/// Sleeps or hibernates now if the lid is closed and the restored action says so for the power in
/// use. Says when it asked.
pub fn sleep_if_lid_closed() -> Option<u64> {
    if LID.load(Ordering::Relaxed) != 0 {
        return None;
    }
    let (ac, dc) = read(&active().ok()?).ok()?;
    let on_power = battery().is_none_or(|b| !b.used);
    let action = if on_power { ac } else { dc };
    // 1 sleep, 2 hibernate; shutting down is left to the user.
    if !matches!(action, 1 | 2) {
        return None;
    }
    may_shut_down();
    let at = now_ms();
    unsafe { SetSuspendState(action == 2, false, false) }.then_some(at)
}

/// SetSuspendState needs the shutdown privilege enabled, which every user has but not enabled.
fn may_shut_down() {
    unsafe {
        let mut token = ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES, &mut token) == 0 {
            return;
        }
        let mut p: TOKEN_PRIVILEGES = std::mem::zeroed();
        p.PrivilegeCount = 1;
        p.Privileges[0].Attributes = SE_PRIVILEGE_ENABLED;
        if LookupPrivilegeValueW(ptr::null(), SE_SHUTDOWN_NAME, &mut p.Privileges[0].Luid) != 0 {
            AdjustTokenPrivileges(token, 0, &p, 0, ptr::null_mut(), ptr::null_mut());
        }
        CloseHandle(token);
    }
}
