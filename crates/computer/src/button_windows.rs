//! UI Automation metadata for a native Windows push button.

use serde_json::Value;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
};
use windows::Win32::UI::Accessibility::{CUIAutomation8, IUIAutomation2, UIA_ButtonControlTypeId};
use windows_sys::Win32::Foundation::HWND;

/// Check the native button's role, identity and enabled state without asking UIA to invoke it.
/// Some providers invoke by focusing the control first.
pub(super) fn check(child: HWND, target: &Value) -> Result<(), &'static str> {
    const CONNECTION: &str =
        "Windows could not establish a bounded UI Automation connection. No click was sent.";
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED)
            .ok()
            .map_err(|_| CONNECTION)?;
        let result = (|| {
            let ua =
                CoCreateInstance::<_, IUIAutomation2>(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)
                    .map_err(|_| CONNECTION)?;
            ua.SetConnectionTimeout(1000).map_err(|_| CONNECTION)?;
            ua.SetTransactionTimeout(1000).map_err(|_| CONNECTION)?;
            let control = ua
                .ElementFromHandle(windows::Win32::Foundation::HWND(child))
                .map_err(|_| "The target could not be found through UI Automation. Read the window again.")?;
            let label = target["label"].as_str();
            let bounds = target["frame"].as_array();
            let same_frame = bounds.is_none_or(|expected| {
                control.CurrentBoundingRectangle().is_ok_and(|r| {
                    [r.left, r.top, r.right - r.left, r.bottom - r.top]
                        .into_iter()
                        .zip(expected)
                        .all(|(old, new)| {
                            new.as_f64()
                                .is_some_and(|v| (v - f64::from(old)).abs() <= 2.0)
                        })
                })
            });
            if !control
                .CurrentControlType()
                .is_ok_and(|role| role == UIA_ButtonControlTypeId)
            {
                return Err("This control has no supported background click. Ask the user.");
            }
            if !same_frame
                || label
                    .is_some_and(|name| !control.CurrentName().is_ok_and(|actual| actual == name))
                || !control
                    .CurrentIsEnabled()
                    .is_ok_and(|enabled| enabled.as_bool())
            {
                return Err("The target changed or is disabled. Read the window again.");
            }
            Ok(())
        })();
        CoUninitialize();
        result
    }
}
