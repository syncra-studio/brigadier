//! Windows: Windows Firewall lets phones in to the gateway only with a rule for it, which needs
//! the owner's yes through Windows' own elevation prompt, once [beat-competitors D132]. The rule
//! names the gateway's AppContainer (its package SID, the same across updates, where its program's
//! path is not), the Private profile, and only this network's own subnet and Tailscale's ranges
//! (the gateway's own `near` takes no one else). Brigadier's relay needs none. Turning Allow
//! connections off takes it away again, through the same prompt [beat-competitors D139].

use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

const RULE: &str = "Brigadier phone gateway";
/// One prompt at a time: a second Allow while one is up is turned down.
static ASKING: AtomicBool = AtomicBool::new(false);

/// Windows' own program in System32, by its full path: never one a folder searched first could plant.
fn system(name: &str) -> PathBuf {
    use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;
    let mut buf = [0u16; 260];
    let n = unsafe { GetSystemDirectoryW(buf.as_mut_ptr(), buf.len() as u32) } as usize;
    let dir = String::from_utf16_lossy(&buf[..n.min(buf.len())]);
    PathBuf::from(if n == 0 {
        r"C:\Windows\System32".into()
    } else {
        dir
    })
    .join(name)
}

/// Whether an enabled rule lets phones in to this gateway: inbound, allow, on the Private profile
/// (or every one), for the gateway's AppContainer, on a network that isn't Public. Read from the rules' fields, not words shown,
/// which are the system's language.
/// Its output is UTF-8, as it is read, whatever the system's code page. None when PowerShell
/// couldn't say: the last answer stands, so a slow or failed read never flips the page.
pub(super) fn allowed() -> Option<bool> {
    let script = format!(
        "[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; {PUBLIC} \
         Get-NetFirewallRule -DisplayName '{RULE}' -ErrorAction SilentlyContinue | Where-Object {{ \
         $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' -and \
         (([int]$_.Profile -eq 0) -or ([int]$_.Profile -band 2)) }} \
         | Get-NetFirewallApplicationFilter | ForEach-Object {{ $_.Package }}"
    );
    let (Ok(package), Ok(out)) = (
        super::container::package(),
        brigadier_frames::spawn::windowless(shell())
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .output(),
    ) else {
        return None;
    };
    if !out.status.success() {
        return None;
    }
    let package = package.to_lowercase();
    Some((String::from_utf8_lossy(&out.stdout).lines()).any(|p| p.trim().to_lowercase() == package))
}

/// Whether a rule of Brigadier's name is there at all, enabled or not: Off takes it away even when
/// the owner turned it off or changed it in Windows' own settings.
pub(super) fn present() -> bool {
    let script = format!(
        "if (Get-NetFirewallRule -DisplayName '{RULE}' -ErrorAction SilentlyContinue) {{ exit 0 }}; exit 1"
    );
    brigadier_frames::spawn::windowless(shell())
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .status()
        .is_ok_and(|s| s.success())
}

/// Exits 0 when the network carrying the internet is Public in Windows: the Private-only rule
/// [D132] doesn't cover it, so phones stay out whatever the rule says.
/// shortcut: only the internet-carrying network is read, upgrade if a phone's LAN has no internet.
const PUBLIC: &str = "if (Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { \
    [int]$_.NetworkCategory -eq 0 -and [int]$_.IPv4Connectivity -eq 4 }) { exit 0 };";

fn shell() -> PathBuf {
    system(r"WindowsPowerShell\v1.0\powershell.exe")
}

/// Adds the rule through the elevation prompt, waiting for the owner's answer and PowerShell's.
pub(super) fn allow() -> Result<(), String> {
    let public = brigadier_frames::spawn::windowless(shell())
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            &format!("{PUBLIC} exit 1"),
        ])
        .status()
        .is_ok_and(|s| s.success());
    if public {
        return Err("Windows calls this network Public: set it to Private in Settings › Network & internet.".into());
    }
    let package = super::container::package().map_err(|e| e.to_string())?;
    ask(&format!(
        "New-NetFirewallRule -DisplayName '{RULE}' -Direction Inbound -Action Allow -Enabled True \
         -Profile Private -Protocol TCP -Package '{package}' \
         -RemoteAddress LocalSubnet,100.64.0.0/10,fd7a:115c:a1e0::/48"
    ))
}

/// Takes the rule away through the same prompt (Allow connections turned off).
pub(super) fn remove() -> Result<(), String> {
    ask(&format!("Remove-NetFirewallRule -DisplayName '{RULE}'"))
}

/// Runs `command` in an elevated PowerShell, once the owner says yes, and waits for it.
fn ask(command: &str) -> Result<(), String> {
    if ASKING.swap(true, Ordering::SeqCst) {
        return Err("Windows is already asking: answer its prompt.".into());
    }
    let done = elevated(command);
    ASKING.store(false, Ordering::SeqCst);
    done
}

fn elevated(command: &str) -> Result<(), String> {
    use brigadier_frames::win::{handle, wide};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, INFINITE, WaitForSingleObject,
    };
    use windows_sys::Win32::UI::Shell::{
        SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW,
    };
    // Windows' own NetSecurity module, by its path: an elevated shell never loads one this user's
    // module folders could plant. Stop: any failure is the exit code.
    let module = system(r"WindowsPowerShell\v1.0\Modules\NetSecurity\NetSecurity.psd1");
    let params = wide(format!(
        "-NoProfile -NonInteractive -Command \"$ErrorActionPreference = 'Stop'; \
         Import-Module '{}'; {command}\"",
        module.display()
    ));
    let (verb, file) = (wide("runas"), wide(shell()));
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOCLOSEPROCESS;
    (info.lpVerb, info.lpFile, info.lpParameters) = (verb.as_ptr(), file.as_ptr(), params.as_ptr());
    // SW_HIDE: PowerShell's console isn't shown; the prompt is Windows' own.
    info.nShow = 0;
    if unsafe { ShellExecuteExW(&mut info) } == 0 {
        return Err(match io::Error::last_os_error().raw_os_error() {
            Some(1223) => "Windows Firewall wasn't changed: the prompt was cancelled.".into(),
            _ => "Windows Firewall couldn't be changed.".into(),
        });
    }
    let mut code = 1;
    if let Some(process) = handle(info.hProcess) {
        unsafe {
            WaitForSingleObject(process.0, INFINITE);
            GetExitCodeProcess(process.0, &mut code);
        }
    }
    match code {
        0 => Ok(()),
        _ => Err("Windows Firewall couldn't be changed.".into()),
    }
}
