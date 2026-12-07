//! The emulator's keys.

/// The verbs' key names as the W3C key values the emulator takes (android.rs `keycode`'s list).
pub(crate) fn w3c(name: &str) -> Option<String> {
    let k = match name.to_lowercase().as_str() {
        "return" | "enter" => "Enter",
        "escape" | "esc" => "Escape",
        "delete" | "backspace" => "Backspace",
        "tab" => "Tab",
        "space" => " ",
        "up" => "ArrowUp",
        "down" => "ArrowDown",
        "left" => "ArrowLeft",
        "right" => "ArrowRight",
        "home" => "GoHome",
        "back" => "GoBack",
        "menu" => "ContextMenu",
        "recents" | "apps" | "switcher" => "AppSwitch",
        "power" | "lock" => "Power",
        "volume_up" | "volumeup" | "volume-up" => "AudioVolumeUp",
        "volume_down" | "volumedown" | "volume-down" => "AudioVolumeDown",
        "cmd" | "ctrl" | "control" => "Control",
        "shift" => "Shift",
        "alt" | "option" => "Alt",
        k if k.len() == 1 && k.chars().all(|c| c.is_ascii_alphanumeric()) => return Some(k.into()),
        _ => return None,
    };
    Some(k.into())
}
