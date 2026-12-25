//! The camera, microphone and location answers a browser keeps for each site. Only a lasting allow or block for
//! one exact site is brought; every other answer is counted with why it stayed.

use std::path::Path;

use serde_json::Value;

use crate::sqlite::{each_row, io_error, open_copy, text};
use crate::{
    APPLE_EPOCH_OFFSET_SECS, Error, Family, LeftOut, Profile, Readout, SiteDevice, SitePermission,
    WEBKIT_EPOCH_OFFSET_SECS, is_web, safari, webkit,
};

/// `now` is in Unix seconds.
pub(crate) fn read(profile: &Profile, now: i64) -> Result<Readout<SitePermission>, Error> {
    match profile.family {
        Family::Chromium => chromium(&profile.dir, now),
        Family::Firefox if webkit::is(profile) => Err(Error::NotReadable(
            "the permissions Orion and DuckDuckGo keep",
        )),
        Family::Firefox => firefox(&profile.dir, now),
        Family::Safari => apple(&safari::settings_folder(profile), now),
    }
}

/// Chromium and Firefox write an answer the same way.
enum Answer {
    Allow,
    Block,
    Ask,
}

fn answer(value: Option<i64>) -> Result<Answer, &'static str> {
    match value {
        Some(1) => Ok(Answer::Allow),
        Some(2) => Ok(Answer::Block),
        Some(3) => Ok(Answer::Ask),
        _ => Err("malformed"),
    }
}

/// Keeps the answer for `origins`, else counts why it stays.
fn add(
    out: &mut Readout<SitePermission>,
    origins: Vec<String>,
    device: SiteDevice,
    answer: Result<Answer, &'static str>,
) {
    let why = match answer {
        Err(why) => why,
        _ if !origins.iter().all(|origin| is_web(origin)) => "not_web",
        Ok(Answer::Ask) => "asks",
        // Brigadier hands a device to no site that isn't on https.
        Ok(Answer::Allow) if !origins.iter().all(|origin| origin.starts_with("https://")) => {
            "not_secure"
        }
        Ok(_)
            if (out.items.iter()).any(|kept| kept.device == device && kept.origins == origins) =>
        {
            "duplicate"
        }
        Ok(answer) => {
            out.items.push(SitePermission {
                origins,
                device,
                allow: matches!(answer, Answer::Allow),
            });
            return;
        }
    };
    out.left.add(why, 1);
}

/// In `Preferences`, by a pair of patterns: the site asking, and the page it asks from (`*`: any).
fn chromium(dir: &Path, now: i64) -> Result<Readout<SitePermission>, Error> {
    let path = dir.join("Preferences");
    let bytes = std::fs::read(&path).map_err(|err| io_error(&path, err))?;
    let prefs: Value =
        serde_json::from_slice(&bytes).map_err(|err| Error::Format(err.to_string()))?;
    let kept = &prefs["profile"]["content_settings"]["exceptions"];
    let mut out = Readout::default();
    for (name, device) in [
        ("media_stream_camera", SiteDevice::Camera),
        ("media_stream_mic", SiteDevice::Microphone),
        // Newer ones move the second to the first, which knows a precise place from a rough one.
        ("geolocation_with_options", SiteDevice::Location),
        ("geolocation", SiteDevice::Location),
    ] {
        for (pattern, rule) in kept[name].as_object().into_iter().flatten() {
            let (site, page) = pattern.split_once(',').unwrap_or((pattern, "*"));
            let answer = if site.contains('*') {
                Err("wildcard")
            } else if page != "*" && page != site {
                Err("embedded")
            } else {
                chromium_answer(rule, now)
            };
            add(&mut out, vec![site.to_owned()], device, answer);
        }
    }
    Ok(out)
}

fn chromium_answer(rule: &Value, now: i64) -> Result<Answer, &'static str> {
    // Microseconds since 1601, as text; 0 for never.
    let ends = rule["expiration"].as_str().and_then(|at| at.parse().ok());
    match ends.unwrap_or(0i64) {
        0 => {}
        at if at / 1_000_000 - WEBKIT_EPOCH_OFFSET_SECS <= now => return Err("expired"),
        _ => return Err("temporary"),
    }
    // For the session, or for one visit.
    if rule["model"].as_i64().unwrap_or(0) != 0 {
        return Err("temporary");
    }
    let setting = &rule["setting"];
    if !setting.is_object() {
        return answer(setting.as_i64());
    }
    match (setting["approximate"].as_i64(), setting["precise"].as_i64()) {
        (Some(rough), Some(precise)) if rough != precise => Err("approximate"),
        (_, precise) => answer(precise),
    }
}

/// In `permissions.sqlite`, by origin; one in a container, a private window or another site's page has that
/// after a `^`.
fn firefox(dir: &Path, now: i64) -> Result<Readout<SitePermission>, Error> {
    let conn = open_copy(&dir.join("permissions.sqlite"))?;
    let mut out = Readout::default();
    let mut left = LeftOut::default();
    let sql = "SELECT origin, type, permission, expireType, expireTime FROM moz_perms
               WHERE type IN ('camera', 'microphone', 'geo') ORDER BY id";
    each_row(&conn, sql, &mut left, |row, _| {
        let origin = text(row, 0)?;
        let device = match text(row, 1)?.as_str() {
            "camera" => SiteDevice::Camera,
            "microphone" => SiteDevice::Microphone,
            _ => SiteDevice::Location,
        };
        let (site, inside) = origin.split_once('^').unwrap_or((&origin, ""));
        // 0 never ends, 2 at a time in milliseconds, the others with the session or the tab.
        let (ends, at): (i64, i64) = (row.get(3)?, row.get(4)?);
        let answer = if inside.contains("partitionKey=") {
            Err("embedded")
        } else if inside.contains("privateBrowsingId=") {
            Err("private")
        } else if !inside.is_empty() {
            Err("container")
        } else if ends == 2 && at / 1000 <= now {
            Err("expired")
        } else if ends != 0 {
            Err("temporary")
        } else {
            answer(row.get(2)?)
        };
        add(&mut out, vec![site.to_owned()], device, answer);
        Ok(())
    })?;
    out.left.merge(&left);
    Ok(out)
}

/// Safari's, the same for all its profiles: location in one file, camera and microphone in another.
fn apple(dir: &Path, now: i64) -> Result<Readout<SitePermission>, Error> {
    let mut out = Readout::default();
    let places = places(dir, &mut out);
    let captures = captures(dir, now, &mut out);
    match (places, captures) {
        (Err(Error::NotFound(_)), captures) => captures?,
        (places, Err(Error::NotFound(_))) => places?,
        (Err(_), Ok(())) | (Ok(()), Err(_)) => out.error = Some("unreadable".to_owned()),
        (places, captures) => places.and(captures)?,
    }
    Ok(out)
}

/// Location answers, by host. The ones for a day have numbers of their own.
fn places(dir: &Path, out: &mut Readout<SitePermission>) -> Result<(), Error> {
    let conn = open_copy(&dir.join("PerSitePreferences.db"))?;
    let mut left = LeftOut::default();
    let sql = "SELECT domain, preference_value FROM preference_values
               WHERE preference = 'PerSitePreferencesGeolocation' ORDER BY id";
    each_row(&conn, sql, &mut left, |row, _| {
        let answer = match row.get(1)? {
            0 => Ok(Answer::Ask),
            1 => Ok(Answer::Block),
            2 => Ok(Answer::Allow),
            3 | 4 => Err("temporary"),
            _ => Err("malformed"),
        };
        let origin = format!("https://{}", text(row, 0)?);
        add(out, vec![origin], SiteDevice::Location, answer);
        Ok(())
    })?;
    out.left.merge(&left);
    Ok(())
}

/// Camera and microphone answers, a bit each. All of them end: the ones the user set in Safari's settings a
/// month after, the others in a day.
fn captures(dir: &Path, now: i64, out: &mut Readout<SitePermission>) -> Result<(), Error> {
    const DAY: f64 = 24.0 * 60.0 * 60.0;
    let path = dir.join("UserMediaPermissions.plist");
    let bytes = std::fs::read(&path).map_err(|err| io_error(&path, err))?;
    let plist = plist::Value::from_reader(std::io::Cursor::new(bytes))
        .map_err(|err| Error::Format(err.to_string()))?;
    let entries = plist
        .as_dictionary()
        .ok_or_else(|| Error::Format("the camera and microphone answers".to_owned()))?;
    for entry in entries.values() {
        let text = |name| entry.as_dictionary()?.get(name)?.as_string();
        let number = |name| {
            let value = entry.as_dictionary()?.get(name)?;
            (value.as_real()).or_else(|| value.as_signed_integer().map(|n| n as f64))
        };
        let (Some(bits), Some(origin)) = (number("permission"), text("origin")) else {
            out.left.add("malformed", 1);
            continue;
        };
        let ends = number("permissionExpirationDate").unwrap_or(0.0);
        let lasts = ends - number("permissionGrantDateKey").unwrap_or(ends);
        let stays = if text("topLevelOrigin").is_some_and(|page| page != origin) {
            Some("embedded")
        } else if ends + (APPLE_EPOCH_OFFSET_SECS as f64) <= now as f64 {
            Some("expired")
        } else if lasts <= DAY {
            Some("temporary")
        } else {
            None
        };
        // Set in its settings: a host, whose answer Safari gives its `www.` too.
        let origins = match origin.strip_prefix("mediacapture://") {
            Some(host) if host.matches('.').count() == 1 => {
                vec![format!("https://{host}"), format!("https://www.{host}")]
            }
            Some(host) => vec![format!("https://{host}")],
            None => vec![origin.to_owned()],
        };
        for (device, block, allow) in [(SiteDevice::Microphone, 2, 4), (SiteDevice::Camera, 16, 32)]
        {
            let answer = match (bits as i64 & block != 0, bits as i64 & allow != 0) {
                (false, false) => continue,
                (true, true) => Err("malformed"),
                (true, false) => Ok(Answer::Block),
                (false, true) => Ok(Answer::Allow),
            };
            let answer = stays.map_or(answer, Err);
            add(out, origins.clone(), device, answer);
        }
    }
    Ok(())
}
