//! The ways a phone reaches this computer [beat-competitors D128]: on the same network always, and
//! away from home through Brigadier's relay, the user's own Tailscale, or both, each its own switch
//! [D2, D11]. Over Tailscale nothing of ours is in between: the gateway listens on every interface, the
//! QR and each phone's `route` carry the tailnet address after the local ones, and a tailnet phone is
//! let in only while Tailscale is on; turning it off ends its streams at once.

use super::link::{self, Step};
use super::{State, devices, gateway, relay};
use serde_json::{Value, json};
use std::net::{IpAddr, Ipv4Addr};
use std::path::Path;

/// Where Tailscale's program usually is besides PATH: macOS's app and Homebrew, Linux's packages,
/// Windows' installer [beat-competitors D131].
const PLACES: &[&str] = &[
    "/Applications/Tailscale.app",
    "/opt/homebrew/bin/tailscale",
    "/usr/local/bin/tailscale",
    "/usr/bin/tailscale",
    "/usr/sbin/tailscale",
    r"C:\Program Files\Tailscale\tailscale.exe",
];

/// Debug builds only, as `relay::dev`: this address stands in for a tailnet one in a demo.
fn dev() -> Option<IpAddr> {
    let ip = std::env::var("BRIGADIER_TAILSCALE_DEV")
        .ok()?
        .parse()
        .ok()?;
    cfg!(debug_assertions).then_some(ip)
}

/// Tailscale's 100.64/10 and fd7a:115c:a1e0::/48, given as an address or a gateway source
/// (`[::ffff:…]` from the dual-stack listener too).
pub(super) fn tailnet(source: &str) -> bool {
    let Ok(ip) = (source.trim_start_matches('[').trim_end_matches(']')).parse::<IpAddr>() else {
        return false;
    };
    let ip = match ip {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map_or(ip, IpAddr::V4),
        v4 => v4,
    };
    dev() == Some(ip)
        || match ip {
            IpAddr::V4(v4) => v4.octets()[0] == 100 && v4.octets()[1] & 0xc0 == 64,
            IpAddr::V6(v6) => v6.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0],
        }
}

/// This computer's IPv4 addresses: each up adapter's unicast ones.
#[cfg(windows)]
fn mine() -> Vec<Ipv4Addr> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST,
        GetAdaptersAddresses, IP_ADAPTER_ADDRESSES_LH,
    };
    use windows_sys::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    use windows_sys::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};
    let flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
    let mut size = 16 * 1024u32;
    let mut buf = vec![0u64; size as usize / 8];
    for _ in 0..3 {
        buf.resize(size as usize / 8 + 1, 0);
        let at = buf.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        let got = unsafe {
            GetAdaptersAddresses(u32::from(AF_INET), flags, std::ptr::null(), at, &mut size)
        };
        // ERROR_BUFFER_OVERFLOW: `size` now says how much it needs.
        if got == 111 {
            continue;
        }
        let mut found = vec![];
        let mut adapter = if got == 0 {
            at.cast_const()
        } else {
            std::ptr::null()
        };
        while let Some(a) = unsafe { adapter.as_ref() } {
            let mut addr = a.FirstUnicastAddress.cast_const();
            while let Some(u) = unsafe { addr.as_ref() }.filter(|_| a.OperStatus == IfOperStatusUp)
            {
                let sa = u.Address.lpSockaddr;
                if !sa.is_null() && unsafe { (*sa).sa_family } == AF_INET {
                    let v4 = unsafe { &*sa.cast::<SOCKADDR_IN>() };
                    let raw = unsafe { v4.sin_addr.S_un.S_addr };
                    found.push(Ipv4Addr::from(u32::from_be(raw)));
                }
                addr = u.Next;
            }
            adapter = a.Next;
        }
        return found;
    }
    vec![]
}

/// This computer's IPv4 addresses.
#[cfg(unix)]
fn mine() -> Vec<Ipv4Addr> {
    let mut found = vec![];
    let mut list = std::ptr::null_mut();
    if unsafe { libc::getifaddrs(&mut list) } != 0 {
        return found;
    }
    let mut at = list;
    while let Some(ifa) = unsafe { at.as_ref() } {
        let addr = unsafe { ifa.ifa_addr.as_ref() };
        // A loopback interface can hold a private alias (WSL's 10.255.255.254 on lo) no phone reaches.
        let lo = ifa.ifa_flags & libc::IFF_LOOPBACK as u32 != 0;
        if !lo && addr.is_some_and(|a| a.sa_family as i32 == libc::AF_INET) {
            let v4 = unsafe { &*(ifa.ifa_addr as *const libc::sockaddr_in) };
            found.push(Ipv4Addr::from(u32::from_be(v4.sin_addr.s_addr)));
        }
        at = ifa.ifa_next;
    }
    unsafe { libc::freeifaddrs(list) };
    found
}

/// Where a phone finds this computer: each private or link-local address, then the tailnet one only
/// while Tailscale is on (else it would be refused). The phone tries them in this order: the same
/// network before the tailnet [D11].
pub(super) fn addresses(port: u16, data: &Path) -> Vec<String> {
    let away = relay::tailscale_on(data);
    let near = |ip: &Ipv4Addr| match tailnet(&ip.to_string()) {
        true => away,
        false => ip.is_private() || ip.is_link_local(),
    };
    let mut ips: Vec<Ipv4Addr> = mine().into_iter().filter(near).collect();
    ips.sort_by_key(|ip| tailnet(&ip.to_string()));
    let mut all: Vec<String> = ips.iter().map(|ip| format!("{ip}:{port}")).collect();
    all.dedup();
    all
}

/// For `remote status`: whether Tailscale's program is here, and this computer's tailnet address.
pub(super) fn tailscale() -> Value {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let on_path = std::env::split_paths(&path)
        .any(|dir| dir.join("tailscale").exists() || dir.join("tailscale.exe").exists());
    let placed = PLACES.iter().any(|p| Path::new(p).exists());
    let address = (mine().into_iter().map(|ip| ip.to_string())).find(|ip| tailnet(ip));
    json!({"installed": on_path || placed || dev().is_some(), "address": address})
}

/// What a signed-in phone keeps of the way here: `hello`'s `route`, and pushed again when it changes,
/// with a fresh relay pass while the relay carries this computer.
pub(super) fn now(s: &State) -> Value {
    let mut route = told(s);
    // A relay just left is still ready until its next pass: no pass for it then.
    let hosted = relay::relay_on(&s.data);
    route["relay"] = relay::hello(s).filter(|_| hosted).unwrap_or(Value::Null);
    route
}

/// The route as compared from pass to pass: the pass itself is new each second, its relay's
/// readiness isn't. `away` as older phones read it; `relay` and `tailscale` each switch, and `usage`
/// the relay's count this month, which the phone shows [D11].
fn told(s: &State) -> Value {
    let port = s.live.as_ref().map_or(0, |l| l.0);
    let on = relay::relay_on(&s.data);
    json!({"away": relay::mode(&s.data), "addresses": addresses(port, &s.data),
        "ready": s.relay.ready, "relay_on": on, "tailscale": relay::tailscale_on(&s.data),
        "usage": if on { relay::shown(s, &s.data)["usage"].clone() } else { Value::Null }})
}

/// How a signed-in `device` reaches this computer now: `relay`, `direct`, `tailscale` or `wifi`; null with no
/// stream signed in. The newest stream counts, as the phone keeps one.
pub(super) fn via(s: &State, device: &str) -> Value {
    let live = (s.streams.iter())
        .filter(|(_, st)| st.device == device && st.step == Step::Device { hello: true })
        .max_by_key(|(id, _)| **id & !gateway::TOP);
    match live {
        Some((id, _)) if id & gateway::TOP != 0 => "relay".into(),
        Some((_, st))
            if st.source.starts_with("direct:") || super::site::link_local(&st.source) =>
        {
            "direct".into()
        }
        Some((_, st)) if tailnet(&st.source) => "tailscale".into(),
        Some(_) => "wifi".into(),
        None => Value::Null,
    }
}

/// Each pass: a tailnet stream ends once Tailscale is off, and a changed route goes to every phone
/// signed in, so one paired before its tailnet address existed learns it before it leaves.
pub(super) fn pass(s: &mut State) {
    let away = relay::tailscale_on(&s.data);
    // Direct is the relay's [D82]: off with it.
    let hosted = relay::relay_on(&s.data);
    let cut: Vec<u32> = (s.streams.iter())
        .filter(|(_, st)| {
            (!away && tailnet(&st.source)) || (!hosted && st.source.starts_with("direct:"))
        })
        .map(|(id, _)| *id)
        .collect();
    for id in cut {
        link::close(s, id);
    }
    let route = told(s);
    if route == s.route {
        return;
    }
    let sent = now(s);
    // A relayed stream ends with the relay just left (`relay::pass`, next), maybe before the gateway
    // sends what it queued: still sent, its one chance, but only its pass is taken as gone, so the
    // page asks until the phone shows it learned the new way in.
    let ending = relay::chosen(&s.data).is_none();
    let told: Vec<(u32, String)> = (s.streams.iter())
        .filter(|(_, st)| st.step == Step::Device { hello: true })
        .map(|(id, st)| (*id, st.device.clone()))
        .collect();
    for (id, device) in told {
        if link::reply(s, id, &json!({ "route": sent })).is_ok() {
            // Recorded as told no address and holding no pass.
            let unproven = json!({"away": "off"});
            let dying = ending && id & gateway::TOP != 0;
            kept(s, &device, if dying { &unproven } else { &sent });
        }
    }
    s.route = route;
}

/// The addresses `device` was last told and the relay room of the pass it keeps (as `keepRoute`
/// keeps one), in its record: the page warns about a phone that would have no way in from away.
pub(super) fn kept(s: &State, device: &str, route: &Value) {
    let Ok(mut all) = devices::list(&s.data) else {
        return;
    };
    let Some(d) = all.iter_mut().find(|d| d["id"] == device) else {
        return;
    };
    let was = d.clone();
    d["told"] = route["addresses"].clone();
    if route["away"] != "hosted" {
        d["room"] = Value::Null;
    } else if !route["relay"].is_null() {
        d["room"] = route["relay"]["room"].clone();
    }
    if *d != was {
        let _ = devices::save(&s.data, &all);
    }
}

/// For `remote status`: false only while `device` would have no way in from away: the relay carries
/// this computer and it holds no pass to this room, or (the relay off) Tailscale is on, this computer
/// is on its tailnet, and it hasn't been told that address.
pub(super) fn learned(s: &State, device: &Value) -> bool {
    if relay::relay_on(&s.data) {
        return !s.relay.ready || device["room"] == relay::shown(s, &s.data)["room"];
    }
    if !relay::tailscale_on(&s.data) {
        return true;
    }
    let port = s.live.as_ref().map_or(0, |l| l.0);
    let Some(address) = (tailscale()["address"].as_str()).map(|a| format!("{a}:{port}")) else {
        return true;
    };
    let told = device["told"].as_array().into_iter().flatten();
    port == 0 || told.filter_map(Value::as_str).any(|a| a == address)
}
