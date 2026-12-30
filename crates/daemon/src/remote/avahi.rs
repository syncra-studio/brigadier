//! Linux's announce: `_brigadier._tcp` through Avahi's D-Bus API on the system bus, under the
//! computer's name. The entry group lives as long as our connection, so dropping it takes the
//! computer off however the daemon ends. Without Avahi nothing is announced and the daemon says
//! so: the QR still carries the address, and the typed code goes through the relay [beat-competitors D132].

use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use zbus::{Connection, OwnedObjectPath};

const AVAHI: &str = "org.freedesktop.Avahi";
const GROUP: &str = "org.freedesktop.Avahi.EntryGroup";
/// Any interface, any protocol.
const ANY: i32 = -1;
/// The entry group's states: established, collision.
const ESTABLISHED: i32 = 2;
const COLLISION: i32 = 3;
/// A call waits this long at most: a record update is sent with the remote state held.
const WAIT: Duration = Duration::from_secs(1);

static ANNOUNCED: AtomicBool = AtomicBool::new(false);

pub(in super::super) fn announced() -> bool {
    ANNOUNCED.load(Ordering::SeqCst)
}

pub(in super::super) struct Registration(Option<(Connection, OwnedObjectPath, String)>);

/// The TXT record's entries, from its wire form (each a length byte, then the entry).
fn entries(txt: &[u8]) -> Vec<Vec<u8>> {
    let (mut out, mut at) = (vec![], 0);
    while let Some(&n) = txt.get(at) {
        out.extend(txt.get(at + 1..at + 1 + n as usize).map(<[u8]>::to_vec));
        at += 1 + n as usize;
    }
    out
}

fn call<B>(
    conn: &Connection,
    path: &str,
    iface: &str,
    method: &str,
    body: &B,
) -> zbus::Result<zbus::Message>
where
    B: zbus::export::serde::Serialize + zbus::zvariant::DynamicType,
{
    zbus::block_on(conn.call_method(Some(AVAHI), path, Some(iface), method, body))
}

/// Announces under the computer's name, or "name (2)" and on while another holds it, once Avahi
/// has probed the network and says it is established.
// shortcut: a collision after it is established (a namesake joining later) isn't followed; that
// needs Avahi's StateChanged signal watched for the gateway's life.
fn announce(port: u16, txt: &[u8]) -> zbus::Result<(Connection, OwnedObjectPath, String)> {
    let conn = zbus::block_on(
        zbus::connection::Builder::system()
            .method_timeout(WAIT)
            .build(),
    )?;
    let reply = call(
        &conn,
        "/",
        "org.freedesktop.Avahi.Server",
        "EntryGroupNew",
        &(),
    )?;
    let group: OwnedObjectPath = reply.body().deserialize()?;
    let base = super::super::name();
    for n in 1..=5 {
        let name = if n == 1 {
            base.clone()
        } else {
            format!("{base} ({n})")
        };
        let args = (
            ANY,
            ANY,
            0u32,
            name.as_str(),
            "_brigadier._tcp",
            "",
            "",
            port,
            entries(txt),
        );
        match call(&conn, &group, GROUP, "AddService", &args) {
            Err(e) if e.to_string().contains("Collision") => continue,
            added => added?,
        };
        call(&conn, &group, GROUP, "Commit", &())?;
        for _ in 0..30 {
            match call(&conn, &group, GROUP, "GetState", &())?
                .body()
                .deserialize::<i32>()?
            {
                ESTABLISHED => return Ok((conn, group, name)),
                COLLISION => break,
                _ => std::thread::sleep(Duration::from_millis(100)),
            }
        }
        call(&conn, &group, GROUP, "Reset", &())?;
    }
    Err(zbus::Error::Failure(
        "no free name, or never established".into(),
    ))
}

pub(in super::super) fn register(port: u16, txt: &[u8]) -> io::Result<Registration> {
    let held = announce(port, txt)
        .inspect_err(|e| eprintln!("brigadierd: not announced on this network (Avahi): {e}"))
        .ok();
    ANNOUNCED.store(held.is_some(), Ordering::SeqCst);
    Ok(Registration(held))
}

impl Registration {
    pub(in super::super) fn update(&self, txt: &[u8]) -> bool {
        let Some((conn, group, name)) = &self.0 else {
            return true;
        };
        let args = (
            ANY,
            ANY,
            0u32,
            name.as_str(),
            "_brigadier._tcp",
            "",
            entries(txt),
        );
        let updated = call(conn, group, GROUP, "UpdateServiceTxt", &args);
        if let Err(e) = &updated {
            eprintln!("brigadierd: the announce's record: {e}");
        }
        updated.is_ok()
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        if self.0.take().is_some() {
            ANNOUNCED.store(false, Ordering::SeqCst);
        }
    }
}
