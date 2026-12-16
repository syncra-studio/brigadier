use std::io;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::{ALPN, Shared, TICKET, lock};

/// TLS 1.3 with the one certificate, given only to a handshake naming an open ticket, which it uses up.
pub(super) fn server(
    der: Vec<u8>,
    key: Vec<u8>,
    shared: Arc<Mutex<Shared>>,
) -> io::Result<quinn::ServerConfig> {
    use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
    let provider = rustls::crypto::ring::default_provider();
    let signer = (provider.key_provider)
        .load_private_key(PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key)))
        .map_err(io::Error::other)?;
    let ck = Arc::new(rustls::sign::CertifiedKey::new(
        vec![CertificateDer::from(der)],
        signer,
    ));
    let mut tls = rustls::ServerConfig::builder_with_provider(Arc::new(provider))
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(io::Error::other)?
        .with_no_client_auth()
        .with_cert_resolver(Arc::new(Tickets { shared, ck }));
    tls.alpn_protocols = vec![ALPN.to_vec()];
    tls.max_early_data_size = 0;
    let qc = quinn::crypto::rustls::QuicServerConfig::try_from(tls).map_err(io::Error::other)?;
    let mut config = quinn::ServerConfig::with_crypto(Arc::new(qc));
    let mut t = quinn::TransportConfig::default();
    t.max_concurrent_bidi_streams(1u32.into())
        .max_concurrent_uni_streams(0u32.into())
        .datagram_receive_buffer_size(None)
        .max_idle_timeout(Some(
            Duration::from_secs(30)
                .try_into()
                .map_err(io::Error::other)?,
        ))
        // Keeps both NATs' mappings open while the phone is quiet.
        .keep_alive_interval(Some(Duration::from_secs(10)));
    // BBR, not quinn's default Cubic: on the owner's phone on cellular (42 ms, about 10% of packets
    // lost at any rate, 43 Mbit/s still arriving) Cubic gave 1.3 Mbit/s and BBR 14.3 (w28).
    t.congestion_controller_factory(Arc::new(quinn::congestion::BbrConfig::default()));
    config.transport_config(Arc::new(t));
    // A phone on a new network is introduced again (w26 plan §3): no migration.
    config.migration(false);
    Ok(config)
}

#[derive(Debug)]
struct Tickets {
    shared: Arc<Mutex<Shared>>,
    ck: Arc<rustls::sign::CertifiedKey>,
}

impl rustls::server::ResolvesServerCert for Tickets {
    fn resolve(
        &self,
        hello: rustls::server::ClientHello<'_>,
    ) -> Option<Arc<rustls::sign::CertifiedKey>> {
        let at = lock(&self.shared)
            .tickets
            .remove(ticket_of(hello.server_name()?)?)?;
        (at.elapsed() < TICKET).then(|| self.ck.clone())
    }
}

/// The ticket in a server name `t<ticket>.brigadier`: a name with a letter first and a dot, as
/// Apple's TLS sends one.
pub(super) fn ticket_of(name: &str) -> Option<&str> {
    name.strip_prefix('t')?.strip_suffix(".brigadier")
}
