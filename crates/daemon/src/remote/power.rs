//! Whether the Mac runs on mains power, read from IOKit for the phone's Keep this Mac awake
//! (remote design §4.6). Read each pass, so no `pmset` runs every tick. A Mac with no battery
//! reports mains power. Also how long the owner has been away from it, for push.

#[cfg(target_os = "macos")]
use std::ffi::{CStr, c_char, c_void};

#[cfg(target_os = "macos")]
#[link(name = "IOKit", kind = "framework")]
unsafe extern "C" {
    fn IOPSCopyPowerSourcesInfo() -> *const c_void;
    fn IOPSGetProvidingPowerSourceType(blob: *const c_void) -> *const c_void;
}

#[cfg(target_os = "macos")]
#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFStringGetCString(s: *const c_void, buf: *mut c_char, size: isize, encoding: u32) -> u8;
    fn CFRelease(cf: *const c_void);
}

#[cfg(target_os = "macos")]
const UTF8: u32 = 0x0800_0100;

/// Windows: on mains, or with no battery of its own (a desktop).
#[cfg(windows)]
pub(super) fn plugged_in() -> bool {
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut power: SYSTEM_POWER_STATUS = unsafe { std::mem::zeroed() };
    let read = unsafe { GetSystemPowerStatus(&mut power) } != 0;
    read && (power.ACLineStatus == 1 || power.BatteryFlag == 128)
}

/// Linux: an external supply online (mains, USB of any kind, wireless), or no battery of the
/// computer's own at all (a desktop, a VM; a mouse's battery is the device's, not the computer's).
#[cfg(target_os = "linux")]
pub(super) fn plugged_in() -> bool {
    let read =
        |p: &std::path::Path, f: &str| std::fs::read_to_string(p.join(f)).unwrap_or_default();
    let Ok(all) = std::fs::read_dir("/sys/class/power_supply") else {
        return true;
    };
    let mut battery = false;
    for supply in all.flatten().map(|e| e.path()) {
        let kind = read(&supply, "type");
        match kind.trim() {
            "Battery" => battery |= read(&supply, "scope").trim() != "Device",
            k if (k == "Mains" || k == "Wireless" || k.starts_with("USB"))
                // 2 is a USB-PD supply in programmable mode: online too.
                && !matches!(read(&supply, "online").trim(), "" | "0") =>
            {
                return true;
            }
            _ => {}
        }
    }
    !battery
}

/// Seconds since the owner last typed or moved the pointer, or None where this can't be read
/// (push then always goes, and Connections says so) [beat-competitors D113 D132].
#[cfg(target_os = "macos")]
pub(super) fn idle() -> Option<f64> {
    Some(brigadier::computer::idle(brigadier::computer::ANY)).filter(|s| *s < f64::MAX)
}

/// Windows: the last input in this daemon's session (none read in a service's: push then always goes).
#[cfg(windows)]
pub(super) fn idle() -> Option<f64> {
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let mut last = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    (unsafe { GetLastInputInfo(&mut last) } != 0)
        .then(|| f64::from(unsafe { GetTickCount() }.wrapping_sub(last.dwTime)) / 1000.0)
}

/// Linux: GNOME's idle monitor, else the freedesktop screensaver's (KDE and others), on the
/// session bus, sampled every 2 s off the remote state's lock (a stuck desktop service holds up
/// nothing) and counted on from the last sample.
#[cfg(target_os = "linux")]
pub(super) fn idle() -> Option<f64> {
    use std::sync::{Mutex, Once};
    use std::time::{Duration, Instant};
    static SEEN: Mutex<Option<(f64, Instant)>> = Mutex::new(None);
    static SAMPLER: Once = Once::new();
    SAMPLER.call_once(|| {
        std::thread::spawn(|| {
            let mut conn = None;
            loop {
                let seen = sample(&mut conn).map(|s| (s, Instant::now()));
                *super::lock(&SEEN) = seen;
                // Short, so an owner back at the keyboard holds pushes off within a moment.
                std::thread::sleep(Duration::from_secs(2));
            }
        });
    });
    let (idle, at) = (*super::lock(&SEEN))?;
    Some(idle + at.elapsed().as_secs_f64())
}

#[cfg(target_os = "linux")]
fn sample(conn: &mut Option<zbus::Connection>) -> Option<f64> {
    let wait = std::time::Duration::from_secs(2);
    if conn.is_none() {
        let built = zbus::connection::Builder::session().method_timeout(wait);
        *conn = zruntime::block_on(built.build()).ok();
    }
    let bus = conn.as_ref()?;
    let read = zruntime::block_on(async {
        let mutter = "org.gnome.Mutter.IdleMonitor";
        let core = "/org/gnome/Mutter/IdleMonitor/Core";
        if let Ok(reply) = bus
            .call_method(Some(mutter), core, Some(mutter), "GetIdletime", &())
            .await
            && let Ok(ms) = reply.body().deserialize::<u64>()
        {
            return Some(ms as f64 / 1000.0);
        }
        let saver = "org.freedesktop.ScreenSaver";
        let path = "/org/freedesktop/ScreenSaver";
        let reply = bus
            .call_method(Some(saver), path, Some(saver), "GetSessionIdleTime", &())
            .await
            .ok()?;
        reply.body().deserialize::<u32>().ok().map(f64::from)
    });
    if read.is_none() {
        // A bus that went (a logout) is dialled again next time.
        *conn = None;
    }
    read
}

#[cfg(target_os = "macos")]
pub(super) fn plugged_in() -> bool {
    let mut buf = [0 as c_char; 32];
    // The blob is ours to release; the type string belongs to it (the Get rule).
    let read = unsafe {
        let blob = IOPSCopyPowerSourcesInfo();
        if blob.is_null() {
            return false;
        }
        let kind = IOPSGetProvidingPowerSourceType(blob);
        let read = !kind.is_null() && CFStringGetCString(kind, buf.as_mut_ptr(), 32, UTF8) != 0;
        CFRelease(blob);
        read
    };
    read && unsafe { CStr::from_ptr(buf.as_ptr()) }.to_bytes() == b"AC Power"
}
