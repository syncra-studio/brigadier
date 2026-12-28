//! Cisco's optional Linux codec (D87): a separate, checked download, never part of a package.

use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use std::process::Command;

pub(super) fn system() -> Option<&'static str> {
    for (name, soname) in [
        ("libopenh264.so.8", c"libopenh264.so.8"),
        ("libopenh264.so.7", c"libopenh264.so.7"),
    ] {
        // A soname fixes the ABI; only load from the system dynamic linker's search path.
        unsafe {
            let lib = libc::dlopen(soname.as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL);
            if !lib.is_null() {
                let encoder = !libc::dlsym(lib, c"WelsCreateSVCEncoder".as_ptr()).is_null();
                libc::dlclose(lib);
                if encoder {
                    return Some(name);
                }
            }
        }
    }
    None
}

pub(super) fn status(data: &Path) -> Value {
    let own = data.join("openh264/libopenh264.so.8");
    let line = match system() {
        Some(name) => format!("Using the system's {name}"),
        None if own.is_file() => format!(
            "Cisco OpenH264 2.7.0 · {} bytes",
            fs::metadata(own).map_or(0, |m| m.len())
        ),
        None => return json!({"kind": "absent"}),
    };
    json!({"kind": "ready", "line": line})
}

pub(super) fn install(
    data: &Path,
    progress: &dyn Fn(&'static str, u64, u64),
) -> Result<(), String> {
    let (arch, size, sha256) = match std::env::consts::ARCH {
        "x86_64" => (
            "linux64",
            628667,
            "44ad0dd2c5af2bac84d26f89f2eb4e268708b8739323d15d33837f7221ce4980",
        ),
        "aarch64" => (
            "linux-arm64",
            629040,
            "74c7a1d02003d80daf2b4bc7bbb02f73e5548debd4c158b495e1f83d80ebd136",
        ),
        _ => return Err("Cisco has no OpenH264 download for this computer.".into()),
    };
    let dir = data.join("openh264");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let part = dir.join(".download.bz2");
    let url = format!("https://ciscobinary.openh264.org/libopenh264-2.7.0-{arch}.8.so.bz2");
    let done = (|| {
        let zip = crate::download::Zip {
            name: "Cisco OpenH264",
            url: &url,
            size,
            sha256,
            offline: "Couldn't download from Cisco. Check that this computer is online, then try again.",
            mismatch: "Cisco's OpenH264 download didn't match its pinned checksum. Try again.",
            no_space: "No room for Cisco OpenH264. Free some space and try again.",
        };
        crate::download::zip(&zip, &part, &|n| progress("", n, size))?;
        let unpack = brigadier_frames::system::run(Command::new("bzip2").arg("-dc").arg(&part), 30)
            .map_err(|e| format!("Couldn't unpack OpenH264 (bzip2 is required): {e}"))?;
        if !unpack.status.success() {
            return Err("Couldn't unpack Cisco OpenH264. Try again.".into());
        }
        brigadier_core::write_atomic(&dir.join("libopenh264.so.8"), &unpack.stdout)
            .map_err(|e| e.to_string())?;
        super::live::codec_changed(data);
        Ok(())
    })();
    let _ = fs::remove_file(part);
    done
}

pub(super) fn remove(data: &Path) -> Result<(), String> {
    match fs::remove_dir_all(data.join("openh264")) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
        _ => {}
    }
    super::live::codec_changed(data);
    Ok(())
}
