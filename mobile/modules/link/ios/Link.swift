import Compression
import CryptoKit
import Foundation
import Network

/// One encrypted stream to a Mac: TCP or Direct's QUIC stream (`Direct`), each Noise message behind a 2-byte big-endian length, or the relay's WebSocket,
/// one binary message per Noise message (relay-wire). Above the handshake it carries plain bytes both ways; the frames
/// inside them are the shared client's (app/shared/client.ts).
final class Channel {
    /// `refused`: a Mac was reached but no message 2 opened (no open offer, another psk, an unknown device), or the
    /// relay refused this phone's token or invite. `removed`: the Mac said in plain that it doesn't know this phone, or the
    /// relay has no such token (the Mac's own list) [phone-polish D184]. `offline`: the relay has no computer; when it last had one (unix s).
    /// `paused`: the relay carries none of this Mac's streams now, until then (unix s; 0 with no date).
    private enum Restart: Error { case relay }
    enum Failure: Error { case unreachable, refused, removed, closed, limited, offline(Int), paused(Int) }
    /// What a Mac sends in place of message 2 to a phone it doesn't know; no Noise message 2 is this short.
    static let removed = Array(#"{"removed":1}"#.utf8)
    static let service = "_brigadier._tcp"

    let noise: BrigadierNoise
    let mac: [UInt8]
    let relayed: Bool
    /// Where this stream reached the Mac, as "ip:port", for signing in again when Bonjour can't find it.
    let address: String?
    /// Whether it is Direct's QUIC (D71).
    let direct: Bool
    /// How it reaches the Mac: "relay", "direct", "tailscale" (a tailnet address) or "wifi" (any other one).
    var via: String { relayed ? "relay" : direct ? "direct" : address.map(Self.isTailnet) == true ? "tailscale" : "wifi" }
    private let conn: NWConnection
    private let queue: DispatchQueue
    private let writeLock = NSLock()
    var onData: ((Data) -> Void)?
    /// With the relay's pause, until when (unix s; 0 with no date), when that is why the stream ended.
    var onClosed: ((Int?, NWConnection?) -> Void)?

    private init(_ conn: NWConnection, _ queue: DispatchQueue, _ noise: BrigadierNoise, _ mac: [UInt8], relayed: Bool, direct: Bool) {
        (self.conn, self.queue, self.noise, self.mac, self.relayed, self.direct) = (conn, queue, noise, mac, relayed, direct)
        // The relay's own address is no way to the Mac, nor a punched one, good only for its ticket.
        if !relayed, !direct, case let .hostPort(host, port) = conn.currentPath?.remoteEndpoint {
            address = "\(host):\(port)"
        } else {
            address = nil
        }
    }

    private enum DialOutcome { case opened(Channel), failed(Failure, Bool), timer, retry }

    /// Races direct targets concurrently (Happy Eyeballs) with a 300 ms head-start before any relay targets,
    /// or starts the relay immediately if all direct targets fail sooner. Short-circuits on `removed`.
    static func open(_ targets: [String], mac: [UInt8], psk: [UInt8], static key: Curve25519.KeyAgreement.PrivateKey,
                     payload: [UInt8], ticket: String, reuse: NWConnection?, recover: (@Sendable () async -> Bool)?) async throws -> Channel {
        let filtered = onTailnet() ? targets : targets.filter { !isTailnet($0) }
        let direct = filtered.filter { !isRelay($0) }
        let relays = filtered.filter { isRelay($0) }
        guard !direct.isEmpty || !relays.isEmpty else { reuse?.cancel(); throw Failure.unreachable }
        // A relay restart preserves only the WebSocket. Recheck the destination before sending a new ticket.
        let saved: NWConnection?
        if let reuse, case .url(let old) = reuse.endpoint, let target = relays.first,
           let new = URL(string: target), new.scheme == old.scheme, new.host == old.host, new.port == old.port, new.path == old.path {
            saved = reuse
        } else {
            reuse?.cancel()
            saved = nil
        }

        return try await withThrowingTaskGroup(of: DialOutcome.self) { group in
            var directLeft = direct.count
            var relaysStarted = relays.isEmpty
            var relayPending = 0
            var reached = false, limited = false
            var relayAttempts = 0
            let race = recover != nil && saved == nil && relays.count == 1 ? RelayRace() : nil
            let until = DispatchTime.now() + 60
            for target in direct {
                let wait: Double = (!relays.isEmpty && !isTailnet(target)) ? 2.5 : 3.0
                group.addTask {
                    await dial(target, wait: wait, mac: mac, psk: psk, static: key, payload: payload, ticket: ticket, isDirect: true)
                }
            }
            func startRelays() {
                relaysStarted = true
                for target in relays {
                    if saved == nil && !RelayRace.allow(target) {
                        if relayPending == 0 { limited = true }
                        continue
                    }
                    relayAttempts += 1
                    relayPending += 1
                    group.addTask {
                        await dial(target, wait: 8.0, mac: mac, psk: psk, static: key, payload: payload, ticket: ticket, isDirect: false, reuse: saved, race: race)
                    }
                }
                // A lost WebSocket upgrade can sit for the full deadline. Leave slow opens alive.
                if race != nil && relayPending > 0 {
                    let delay = RelayRace.delay(after: relayAttempts)
                    group.addTask {
                        try? await Task.sleep(nanoseconds: delay)
                        return .retry
                    }
                }
            }
            if direct.isEmpty || saved != nil {
                startRelays()
            } else if !relays.isEmpty {
                group.addTask {
                    try? await Task.sleep(nanoseconds: 300_000_000)
                    return .timer
                }
            }

            var seen: Int?, paused: Int?
            while let outcome = try await group.next() {
                switch outcome {
                case let .opened(channel):
                    group.cancelAll()
                    // Drain any concurrently completed losing channels so no open NWConnection leaks.
                    while let rest = try? await group.next() {
                        if case let .opened(extra) = rest { extra.close() }
                    }
                    return channel
                case let .failed(err, isDirect):
                    if isDirect { directLeft -= 1 } else { relayPending -= 1 }
                    switch err {
                    case .removed:
                        group.cancelAll()
                        throw Failure.removed
                    case .refused: reached = true
                    case .limited: limited = true
                    case let .offline(at): seen = at
                    case let .paused(until): paused = until
                    case .unreachable, .closed: break
                    }
                    if directLeft == 0 && !relaysStarted { startRelays() }
                    if race != nil && directLeft == 0 && (relayPending == 0 || limited || seen != nil || paused != nil) {
                        group.cancelAll()
                    }
                case .timer:
                    if !relaysStarted { startRelays() }
                case .retry:
                    guard let recover, !group.isCancelled, relayPending > 0, DispatchTime.now() < until,
                          await recover(), race?.answered == false else { continue }
                    startRelays()
                }
            }
            if reached { throw Failure.refused }
            if limited { throw Failure.limited }
            throw paused.map(Failure.paused) ?? seen.map(Failure.offline) ?? Failure.unreachable
        }
    }

    private static func dial(_ target: String, wait: Double, mac: [UInt8], psk: [UInt8],
                             static key: Curve25519.KeyAgreement.PrivateKey, payload: [UInt8],
                             ticket: String, isDirect: Bool, reuse: NWConnection? = nil, race: RelayRace? = nil) async -> DialOutcome {
        let relayed = isRelay(target)
        guard let conn = reuse ?? connection(target) else { return .failed(.unreachable, isDirect) }
        let queue = DispatchQueue(label: "sh.brigadier.link")
        let late = AtomicFlag()
        let deadline = DispatchWorkItem { late.set(); conn.cancel() }
        queue.asyncAfter(deadline: .now() + wait, execute: deadline)
        return await withTaskCancellationHandler {
            do {
                if Task.isCancelled || race?.join(conn) == false { throw Failure.unreachable }
                if reuse == nil { try await ready(conn, queue) }
                // Only the first open socket may send a ticket or begin the handshake.
                if let race, !race.claim(conn) { throw Failure.closed }
                if relayed { try await hello(conn, ticket) }
                let noise = try BrigadierNoise(staticKey: key, macKey: mac, psk: psk)
                put(conn, relayed, try noise.start(payload))
                let answer = try await message(conn, relayed)
                if answer == Self.removed { throw Failure.removed }
                do {
                    _ = try noise.finish(answer)
                } catch {
                    throw late.isSet ? Failure.unreachable : Failure.refused
                }
                deadline.cancel()
                if Task.isCancelled {
                    conn.cancel()
                    return .failed(.unreachable, isDirect)
                }
                return .opened(Channel(conn, queue, noise, mac, relayed: relayed, direct: target.hasPrefix("quic:")))
            } catch {
                deadline.cancel()
                conn.cancel()
                switch error {
                case let f as Failure: return .failed(f, isDirect)
                default: return .failed(.unreachable, isDirect)
                }
            }
        } onCancel: {
            deadline.cancel()
            conn.cancel()
        }
    }

    /// The typed code's offer at the first of `relays` (their "ws(s)://host" addresses) that holds it: the computer's Noise
    /// key `m` and the pass to its room, with `url` added; nil when none does.
    static func find(_ relays: [String], code: String) async -> [String: Any]? {
        let id = Derive.hex(Derive.lookup(code))
        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }
        for relay in relays {
            // "ws://…" and "wss://…" become "http://…" and "https://…".
            guard let url = URL(string: "http" + relay.dropFirst(2) + "/v1/lookup/" + id) else { continue }
            guard let (data, response) = try? await session.data(for: URLRequest(url: url, timeoutInterval: 5)),
                  (response as? HTTPURLResponse)?.statusCode == 200,
                  var found = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
            found["url"] = relay
            return found
        }
        return nil
    }

    /// Seals `plain` into transport messages and sends them, in order, serialized per channel so concurrent writes
    /// never race `Noise.CipherState` nonces.
    func write(_ plain: [UInt8]) throws {
        try writeLock.withLock {
            for at in stride(from: 0, to: plain.count, by: BrigadierNoise.maxPlain) {
                Self.put(conn, relayed, try noise.seal(Array(plain[at..<min(at + BrigadierNoise.maxPlain, plain.count)])))
            }
        }
    }

    func write(_ plain: Data) throws {
        try write(Array(plain))
    }

    private var report: NWConnection.PendingDataTransferReport?
    /// Bytes put on the network since the last call (0 at the first), resends left out. Not `.contentProcessed`: that is
    /// told as the socket's buffer takes bytes, so it stands still while a full buffer drains.
    func sent() async -> Int {
        let last = writeLock.withLock { () -> NWConnection.PendingDataTransferReport? in
            defer { report = conn.startDataTransferReport() }
            return report
        }
        guard let last else { return 0 }
        return await withCheckedContinuation { done in
            last.collect(queue: queue) {
                let path = $0.aggregatePathReport
                done.resume(returning: Int(clamping: path.sentTransportByteCount) - Int(clamping: path.retransmittedTransportByteCount))
            }
        }
    }

    func close() { conn.cancel() }

    /// Reads until the stream ends, once `onData` and `onClosed` are set; a failed write or `close` ends it too.
    func run() {
        Task {
            var paused: Int?
            var reuse: NWConnection?
            while true {
                let m: [UInt8]
                do { m = try await Self.message(conn, relayed) }
                catch Restart.relay { reuse = conn; break }
                catch let Failure.paused(until) { paused = until; break }
                catch { break }
                // A message that doesn't open means the stream can't be trusted any more.
                guard let plain = try? noise.open(m) else { break }
                if relayed && plain.first == 0xff {
                    guard let bytes = Self.inflate(plain) else { break }
                    onData?(bytes)
                } else {
                    onData?(Data(plain))
                }
            }
            if reuse == nil { close() }
            onClosed?(paused, reuse)
        }
    }

    /// Raw DEFLATE for a single authenticated chunk. One extra byte detects truncated output.
    private static func inflate(_ chunk: [UInt8]) -> Data? {
        guard chunk.count > 1 else { return nil }
        var out = [UInt8](repeating: 0, count: BrigadierNoise.maxPlain + 1)
        let n = chunk.withUnsafeBufferPointer { bytes in
            compression_decode_buffer(&out, BrigadierNoise.maxPlain + 1, bytes.baseAddress! + 1, bytes.count - 1, nil, COMPRESSION_ZLIB)
        }
        guard n > 0, n <= BrigadierNoise.maxPlain else { return nil }
        return Data(out.prefix(n))
    }

    private static func isRelay(_ target: String) -> Bool { target.hasPrefix("ws://") || target.hasPrefix("wss://") }

    /// Whether this phone has a Tailscale address (100.64/10) now.
    static func onTailnet() -> Bool {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0 else { return true }
        defer { freeifaddrs(list) }
        var at = list
        while let i = at {
            if let a = i.pointee.ifa_addr, a.pointee.sa_family == UInt8(AF_INET) {
                let ip = a.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
                if ip >> 24 == 100, (ip >> 16) & 0xc0 == 0x40 { return true }
            }
            at = i.pointee.ifa_next
        }
        return false
    }

    /// Tailscale's 100.64/10, as "ip:port".
    static func isTailnet(_ target: String) -> Bool {
        let octets = target.split(separator: ":").first?.split(separator: ".").compactMap { Int($0) } ?? []
        return octets.count == 4 && octets[0] == 100 && (64...127).contains(octets[1])
    }

    private static func connection(_ target: String) -> NWConnection? {
        if target.hasPrefix("quic:") { return Direct.connection(target) }
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        tcp.enableKeepalive = true
        tcp.keepaliveIdle = 15
        tcp.keepaliveInterval = 5
        tcp.keepaliveCount = 3
        guard isRelay(target) else {
            let params = NWParameters(tls: nil, tcp: tcp)
            return endpoint(target).map { NWConnection(to: $0, using: params) }
        }
        guard let url = URL(string: target) else { return nil }
        // TLS is Apple's own here too (D74); plain ws:// is only the local relay's.
        let parameters = NWParameters(tls: target.hasPrefix("wss://") ? NWProtocolTLS.Options() : nil, tcp: tcp)
        let ws = NWProtocolWebSocket.Options()
        ws.autoReplyPing = true
        parameters.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
        return NWConnection(to: .url(url), using: parameters)
    }

    private static func endpoint(_ target: String) -> NWEndpoint? {
        if target.hasPrefix("bonjour:") {
            return .service(name: String(target.dropFirst(8)), type: service, domain: "local.", interface: nil)
        }
        guard let colon = target.lastIndex(of: ":"), let port = NWEndpoint.Port(String(target[target.index(after: colon)...]))
        else { return nil }
        return .hostPort(host: NWEndpoint.Host(String(target[..<colon])), port: port)
    }

    private static func framed(_ m: [UInt8]) -> Data { Data([UInt8(m.count >> 8), UInt8(m.count & 0xff)] + m) }

    private static func put(_ conn: NWConnection, _ relayed: Bool, _ m: [UInt8], text: Bool = false) {
        let context = relayed ? NWConnection.ContentContext(identifier: "m", metadata: [NWProtocolWebSocket.Metadata(opcode: text ? .text : .binary)])
            : .defaultMessage
        conn.send(content: relayed ? Data(m) : framed(m), contentContext: context, isComplete: true, completion: .contentProcessed { [conn] error in
            if error != nil { conn.cancel() }
        })
    }

    /// The relay's first exchange: this phone's token or invite, then `ok`, or `offline` with when the computer was
    /// last there, or `paused` with until when; 4401 is a refusal, any other close a relay that can't carry it now.
    private static func hello(_ conn: NWConnection, _ ticket: String) async throws {
        put(conn, true, Array(#"{"t":"hello","restart":true,"v":"\#(ticket)"}"#.utf8), text: true)
        let (data, meta, _) = try await receive(conn)
        if meta?.opcode == .close {
            if meta?.closeCode == .privateCode(4401) { throw Failure.removed }
            if meta?.closeCode == .privateCode(4429) { throw Failure.limited }
            throw Failure.unreachable
        }
        let said = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        if said?["t"] as? String == "ok" { return }
        if said?["t"] as? String == "offline" { throw Failure.offline(said?["seen"] as? Int ?? 0) }
        if said?["t"] as? String == "paused" { throw Failure.paused(said?["until"] as? Int ?? 0) }
        throw Failure.unreachable
    }

    private static func receive(_ conn: NWConnection) async throws -> (Data, NWProtocolWebSocket.Metadata?, Bool) {
        try await withCheckedThrowingContinuation { done in
            conn.receiveMessage { data, context, isComplete, error in
                if let error { return done.resume(throwing: error) }
                done.resume(returning: (data ?? Data(), context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata, isComplete))
            }
        }
    }

    private static func ready(_ conn: NWConnection, _ queue: DispatchQueue) async throws {
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
            let answered = Flag()  // only touched on `queue`
            conn.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    guard !answered.set else { return }
                    answered.set = true
                    done.resume()
                case .failed, .cancelled:
                    if !answered.set {
                        answered.set = true
                        done.resume(throwing: Failure.unreachable)
                    } else {
                        conn.cancel()
                    }
                default: break
                }
            }
            conn.start(queue: queue)
        }
    }

    final class Flag: @unchecked Sendable { var set = false }
    final class AtomicFlag: @unchecked Sendable {
        private let lock = NSLock()
        private var value = false
        var isSet: Bool { lock.withLock { value } }
        func set() { lock.withLock { value = true } }
    }

    private static func read(_ conn: NWConnection, _ n: Int) async throws -> [UInt8] {
        try await withCheckedThrowingContinuation { done in
            conn.receive(minimumIncompleteLength: n, maximumLength: n) { data, _, _, error in
                if let data, data.count == n { done.resume(returning: Array(data)) } else { done.resume(throwing: error ?? Failure.closed) }
            }
        }
    }

    private static func message(_ conn: NWConnection, _ relayed: Bool) async throws -> [UInt8] {
        var until = 0
        var partial = Data()
        var collectingBinary = false
        while relayed {
            // Only the Mac's own close (1000, its stream's end) is its answer; 4404 is the computer gone, anything else
            // the relay's trouble: neither is a refusal. 4402 is the relay's pause, told until when just before.
            guard let (data, meta, isComplete) = try? await receive(conn) else { throw Failure.unreachable }
            switch meta?.opcode {
            case .binary?:
                if !isComplete {
                    collectingBinary = true
                    partial.append(data)
                    continue
                }
                if collectingBinary {
                    partial.append(data)
                    let full = Array(partial)
                    partial.removeAll(keepingCapacity: false)
                    collectingBinary = false
                    if !full.isEmpty { return full }
                    throw Failure.closed
                }
                if !data.isEmpty { return Array(data) } else { throw Failure.closed }
            case .cont?:
                guard collectingBinary else { continue }
                partial.append(data)
                if isComplete {
                    let full = Array(partial)
                    partial.removeAll(keepingCapacity: false)
                    collectingBinary = false
                    if !full.isEmpty { return full }
                    throw Failure.closed
                }
            case .text?:
                let said = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
                if said?["t"] as? String == "restart" { throw Restart.relay }
                if said?["t"] as? String == "paused" { until = said?["until"] as? Int ?? 0 }
            case .ping?, .pong?: continue
            case .close?:
                if meta?.closeCode == .privateCode(4404) { throw Failure.offline(0) }
                if meta?.closeCode == .privateCode(4402) { throw Failure.paused(until) }
                throw meta?.closeCode == .protocolCode(.normalClosure) ? Failure.closed : Failure.unreachable
            default: throw Failure.unreachable
            }
        }
        let length = try await read(conn, 2)
        let n = Int(length[0]) << 8 | Int(length[1])
        guard n > 0 else { throw Failure.closed }
        return try await read(conn, n)
    }

    /// The Macs offering themselves on this network after `ms`: their service name, `pk` and whether an offer is open;
    /// `denied` when this phone may not use the local network.
    static func browse(_ ms: Int) async -> [String: Any] {
        let queue = DispatchQueue(label: "sh.brigadier.browse")
        let browser = NWBrowser(for: .bonjourWithTXTRecord(type: service, domain: nil), using: .tcp)
        let denied = Flag()  // only touched on `queue`
        browser.stateUpdateHandler = { state in
            switch state {
            case .waiting(.dns(let e)), .failed(.dns(let e)): denied.set = denied.set || e == DNSServiceErrorType(kDNSServiceErr_PolicyDenied)
            default: break
            }
        }
        browser.start(queue: queue)
        try? await Task.sleep(nanoseconds: UInt64(ms) * 1_000_000)
        let found = queue.sync { browser.browseResults }.compactMap { result -> [String: String]? in
            guard case let .service(name, _, _, _) = result.endpoint, case let .bonjour(txt) = result.metadata,
                  let pk = txt["pk"] else { return nil }
            return ["name": name, "pk": pk, "open": txt["o"] == "1" ? "1" : "0"]
        }
        browser.cancel()
        return ["found": found, "denied": queue.sync { denied.set }]
    }
}
