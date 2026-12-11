//! The macOS native watch converts the emulator's RGB888 into a BGRA IOSurface
//! shared with all the app windows showing this device.

use crate::frames::{capped_side, next_frame, stream, update_view, valid_rgb};
use crate::{Emu, ImgFormat, evict, line, lock};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::ffi::{CString, c_char, c_void};
use std::ptr::NonNull;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::watch;
use tokio::task::AbortHandle;

unsafe extern "C" {
    fn android_screen_port(service: *const c_char) -> u32;
    fn android_screen_close(port: u32);
    fn android_surface_create(w: u32, h: u32) -> *mut c_void;
    fn android_surface_write(surface: NonNull<c_void>, pixels: *const u8, len: usize) -> bool;
    fn android_surface_drop(surface: NonNull<c_void>);
    fn android_screen_send(port: u32, device: *const c_char, surface: *mut c_void) -> i32;
}

struct Surface(NonNull<c_void>);
// The watch task alone writes the IOSurface. Core Animation reads it in the app.
unsafe impl Send for Surface {}
impl Drop for Surface {
    fn drop(&mut self) {
        unsafe { android_surface_drop(self.0) };
    }
}

struct Port {
    name: u32,
    handed: bool,
}
impl Drop for Port {
    fn drop(&mut self) {
        unsafe { android_screen_close(self.name) };
    }
}

struct Settings {
    side: u32,
    services: Vec<String>,
}

type Watch = (AbortHandle, watch::Sender<Settings>);
static WATCHES: Mutex<Option<HashMap<String, Watch>>> = Mutex::new(None);

fn services(req: &Value) -> Vec<String> {
    req["services"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(String::from))
        .collect()
}

pub fn start(id: &str, emu: &Arc<Emu>, side: u32, req: &Value) -> Result<bool, String> {
    if req["encode"] != false {
        return Ok(false);
    }
    let device = req["device"]
        .as_str()
        .and_then(|device| CString::new(device).ok())
        .ok_or("No device given for native display.")?;
    let (settings, changed) = watch::channel(Settings {
        side,
        services: services(req),
    });
    let (watch_id, emu) = (id.to_string(), emu.clone());
    let mut watches = lock(&WATCHES);
    let task = tokio::spawn(async move {
        let (error, native_failed) = render(&watch_id, &device, &emu, changed).await;
        if lock(&WATCHES)
            .get_or_insert_default()
            .remove(&watch_id)
            .is_some()
        {
            line(
                &json!({"ev": "ended", "watch": watch_id, "error": error, "native": native_failed}),
            );
        }
    });
    watches
        .get_or_insert_default()
        .insert(id.to_string(), (task.abort_handle(), settings));
    Ok(true)
}

pub fn update(op: &str, req: &Value) -> bool {
    let id = req["watch"].as_str().unwrap_or_default();
    let mut all = lock(&WATCHES);
    let all = all.get_or_insert_default();
    let Some((task, settings)) = all.get(id) else {
        return false;
    };
    match op {
        "unwatch" => {
            task.abort();
            all.remove(id);
        }
        "size" => settings.send_modify(|s| s.side = req["side"].as_u64().unwrap_or(0) as u32),
        "share" => settings.send_modify(|s| s.services = services(req)),
        "keyframe" => {}
        _ => return false,
    }
    true
}

fn refused(id: &str, service: &str, error: &str) {
    eprintln!("Native screen {id}: {error}");
    line(&json!({"ev": "refused", "watch": id, "service": service, "error": error}));
}

async fn render(
    id: &str,
    device: &CString,
    emu: &Arc<Emu>,
    mut changed: watch::Receiver<Settings>,
) -> (String, bool) {
    let mut ports: HashMap<String, Port> = HashMap::new();
    let mut capture = None;
    let mut surface: Option<Surface> = None;
    let mut shown = 0;
    let mut shape = (0, 0, 0);
    loop {
        let (side, services) = {
            let s = changed.borrow_and_update();
            (capped_side(emu, s.side), s.services.clone())
        };
        ports.retain(|name, _| services.contains(name));
        for service in services {
            if ports.contains_key(&service) {
                continue;
            }
            let port = CString::new(service.as_str())
                .ok()
                .map_or(0, |name| unsafe { android_screen_port(name.as_ptr()) });
            if port == 0 {
                refused(id, &service, "The app's screens port wasn't found.");
            } else {
                ports.insert(
                    service,
                    Port {
                        name: port,
                        handed: false,
                    },
                );
            }
        }
        if ports.is_empty() {
            capture = None;
            surface = None;
            if changed.changed().await.is_err() {
                return ("The native watch ended.".into(), false);
            }
            continue;
        }
        if capture.is_none() || shown != side {
            shown = side;
            match stream(emu, ImgFormat::Rgb888, shown).await {
                Ok(frames) => capture = Some(frames),
                Err(error) => return (error, false),
            }
        }
        let frames = capture.as_mut().expect("active capture");
        loop {
            if let Some(surface) = &surface {
                ports.retain(|service, port| {
                    if port.handed {
                        return true;
                    }
                    match unsafe {
                        android_screen_send(port.name, device.as_ptr(), surface.0.as_ptr())
                    } {
                        1 => port.handed = true,
                        0 => {}
                        _ => {
                            refused(id, service, "The app's screens port went.");
                            return false;
                        }
                    }
                    true
                });
            }
            if ports.is_empty() {
                capture = None;
                surface = None;
                if changed.changed().await.is_err() {
                    return ("The native watch ended.".into(), false);
                }
                break;
            }
            let retry = surface.is_some() && ports.values().any(|p| !p.handed);
            let image = tokio::select! {
                result = changed.changed() => {
                    if result.is_err() { return ("The native watch ended.".into(), false); }
                    break;
                }
                () = tokio::time::sleep(Duration::from_millis(16)), if retry => continue,
                next = next_frame(frames) => match next {
                    Ok(Some(image)) => image,
                    Ok(None) => return ("The emulator ended the native stream.".into(), false),
                    Err(error) => {
                        evict(emu);
                        return (crate::words(error), false);
                    }
                },
            };
            let format = image.format.unwrap_or_default();
            let (w, h) = (format.width, format.height);
            if !valid_rgb(w, h, &image.image) {
                continue;
            }
            let rot = format.rotation.map_or(0, |r| r.rotation);
            let resized = surface.is_none() || (w, h) != (shape.0, shape.1);
            if resized {
                surface = NonNull::new(unsafe { android_surface_create(w, h) }).map(Surface);
                ports.values_mut().for_each(|port| port.handed = false);
            }
            let Some(pixels) = &surface else {
                return ("macOS couldn't allocate the emulator screen.".into(), true);
            };
            if !unsafe { android_surface_write(pixels.0, image.image.as_ptr(), image.image.len()) }
            {
                return (
                    "The emulator's frame couldn't be written to its screen.".into(),
                    true,
                );
            }
            if resized || shape != (w, h, rot) {
                shape = (w, h, rot);
                line(
                    &json!({"ev": "frame", "watch": id, "codec": "native", "w": w, "h": h, "rot": rot}),
                );
                update_view(emu, shape);
            }
            ports.retain(|service, port| {
                if port.handed
                    && unsafe {
                        android_screen_send(port.name, device.as_ptr(), std::ptr::null_mut())
                    } < 0
                {
                    refused(id, service, "The app's screens port went.");
                    return false;
                }
                true
            });
        }
    }
}
