import CryptoKit
import Foundation
import Network

/// Direct (D71): QUIC straight to a computer over a hole-punched UDP path, the relay only introducing it. Per computer
/// link a local port of its own: `gather` learns its public addresses there (STUN at Cloudflare), the computer is asked
/// over the stream it has (`direct`), and the answer's candidates are dialled from that same port, so the NAT mapping
/// STUN saw is the one QUIC uses (the w26 spike: iOS keeps the port). The computer's certificate is checked by its pin;
/// its one-time ticket is the TLS server name. Inside runs the same Noise stream as over TCP, 2-byte framed.
enum Direct {
    static let alpn = "brigadier/direct/1"
    private static let queue = DispatchQueue(label: "sh.brigadier.direct")
    private static let portLock = NSLock()
    private static var nextPort = UInt16.random(in: 20000...59000)

    private static func pickPort() -> UInt16 {
        portLock.withLock {
            let p = nextPort
            nextPort = nextPort >= 60000 ? 20000 : nextPort + 1
            return p
        }
    }

    /// A fresh local port and this phone's public addresses from it, as "ip:port" (IPv6 bracketed): IPv6 first.
    static func gather() async -> (port: UInt16, cands: [String]) {
        let port = pickPort()
        async let v6 = stun(port: port, v6: true)
        async let v4 = stun(port: port, v6: false)
        return (port, [await v6, await v4].compactMap { $0 })
    }

    /// The target `quic:<port>:<ticket>:<pin>@<ip:port>` as a connection, or nil when it doesn't read.
    static func connection(_ target: String) -> NWConnection? {
        guard target.hasPrefix("quic:"), let at = target.firstIndex(of: "@") else { return nil }
        let head = target[target.index(target.startIndex, offsetBy: 5)..<at].split(separator: ":").map(String.init)
        guard head.count == 3, let port = UInt16(head[0]), let to = endpoint(String(target[target.index(after: at)...]))
        else { return nil }
        let (ticket, pin) = (head[1], head[2])
        let o = NWProtocolQUIC.Options(alpn: [alpn])
        o.direction = .bidirectional
        o.idleTimeout = 30_000
        sec_protocol_options_set_tls_server_name(o.securityProtocolOptions, "t\(ticket).brigadier")
        sec_protocol_options_set_verify_block(o.securityProtocolOptions, { _, trust, complete in
            let t = sec_trust_copy_ref(trust).takeRetainedValue()
            let leaf = (SecTrustCopyCertificateChain(t) as? [SecCertificate])?.first
            let der = leaf.map { SecCertificateCopyData($0) as Data } ?? Data()
            complete(SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined() == pin)
        }, queue)
        guard case let .hostPort(host, _) = to else { return nil }
        let v6: Bool = if case .ipv6 = host { true } else { false }
        return NWConnection(to: to, using: bound(NWParameters(quic: o), port: port, v6: v6))
    }

    private static func bound(_ p: NWParameters, port: UInt16, v6: Bool) -> NWParameters {
        p.requiredLocalEndpoint = .hostPort(host: v6 ? "::" : "0.0.0.0", port: NWEndpoint.Port(rawValue: port)!)
        p.allowLocalEndpointReuse = true
        if let ip = p.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options { ip.version = v6 ? .v6 : .v4 }
        return p
    }

    private static func endpoint(_ s: String) -> NWEndpoint? {
        guard let i = s.lastIndex(of: ":"), let port = NWEndpoint.Port(String(s[s.index(after: i)...])) else { return nil }
        let host = s[..<i].trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        guard let ip: NWEndpoint.Host = IPv4Address(host).map({ .ipv4($0) }) ?? IPv6Address(host).map({ .ipv6($0) }) else { return nil }
        return .hostPort(host: ip, port: port)
    }

    final class Once<T>: @unchecked Sendable {
        let lock = NSLock()
        var done = false
        let k: CheckedContinuation<T, Never>
        init(_ k: CheckedContinuation<T, Never>) { self.k = k }
        func resume(_ v: T) {
            lock.lock()
            defer { lock.unlock() }
            if done { return }
            done = true
            k.resume(returning: v)
        }
    }

    /// This phone's public address in one family from local `port`, by a STUN binding (RFC 5389), or nil.
    private static func stun(port: UInt16, v6: Bool) async -> String? {
        let c = NWConnection(host: "stun.cloudflare.com", port: 3478, using: bound(NWParameters(dtls: nil, udp: .init()), port: port, v6: v6))
        defer { c.cancel() }
        var txn = Data(count: 12)
        txn.withUnsafeMutableBytes { _ = SecRandomCopyBytes(kSecRandomDefault, 12, $0.baseAddress!) }
        let req = Data([0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]) + txn
        let answer: Data? = await withCheckedContinuation { k in
            let once = Once<Data?>(k)
            var retries: [DispatchWorkItem] = []
            let finish: (Data?) -> Void = { value in
                retries.forEach { $0.cancel() }
                retries.removeAll()
                once.resume(value)
            }
            c.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    for i in 0..<3 {
                        let work = DispatchWorkItem { [weak c] in c?.send(content: req, completion: .idempotent) }
                        retries.append(work)
                        queue.asyncAfter(deadline: .now() + Double(i) * 0.5, execute: work)
                    }
                    func next() {
                        c.receiveMessage { d, _, _, e in
                            if let d, d.count >= 20, d[d.startIndex + 8..<d.startIndex + 20] == txn { finish(d) } else if e == nil { next() } else { finish(nil) }
                        }
                    }
                    next()
                case .failed, .cancelled: finish(nil)
                default: break
                }
            }
            queue.async {
                let timeout = DispatchWorkItem { finish(nil) }
                retries.append(timeout)
                queue.asyncAfter(deadline: .now() + 2, execute: timeout)
                c.start(queue: queue)
            }
        }
        guard let answer else { return nil }
        let b = [UInt8](answer), mask = [0x21, 0x12, 0xa4, 0x42] + [UInt8](txn)
        var i = 20
        while i + 4 <= b.count {
            let t = Int(b[i]) << 8 | Int(b[i + 1]), l = Int(b[i + 2]) << 8 | Int(b[i + 3])
            if t == 0x20, l >= 8, i + 4 + l <= b.count {
                let v = Array(b[(i + 4)..<(i + 4 + l)])
                let port = (Int(v[2]) << 8 | Int(v[3])) ^ 0x2112
                let raw = zip(v[4...], mask).map { $0 ^ $1 }
                if v[1] == 1 { return raw.prefix(4).map(String.init).joined(separator: ".") + ":\(port)" }
                guard raw.count >= 16 else { return nil }
                let groups = stride(from: 0, to: 16, by: 2).map { String(Int(raw[$0]) << 8 | Int(raw[$0 + 1]), radix: 16) }
                return "[\(groups.joined(separator: ":"))]:\(port)"
            }
            i += 4 + ((l + 3) & ~3)
        }
        return nil
    }
}
