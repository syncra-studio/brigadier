import Compression
import Foundation
import Network

/// A SOCKS5 listener on 127.0.0.1 that the preview's web view sends its one stand-in host through
/// (a preview tunnel's approach, written our way). It never connects anywhere itself: each
/// CONNECT becomes a connection `cid` that JS carries over the phone's link to the computer
/// (`open`, `data`, `close` events; `deliver` and `end` back), where the daemon reaches the session's
/// port on loopback (crates/daemon/src/remote/site.rs) [D5, D9, D12, D16]. A user name and password
/// made at launch keep other apps on this phone out.
final class Proxy {
    static let shared = Proxy()
    /// The page's host: as long as "localhost", so swapping one for the other keeps every length.
    static let host = "brig.test"
    let user = UUID().uuidString
    let password = UUID().uuidString

    var emit: (String, [String: Any]) -> Void = { _, _ in }
    /// Told the listener's port each time it is ready (it can change after iOS took the socket).
    var onPort: (UInt16) -> Void = { _ in }
    private(set) var port: UInt16?

    /// Everything here, and every connection, runs on it.
    fileprivate let queue = DispatchQueue(label: "sh.brigadier.site")
    private var listener: NWListener?
    private var waiters: [(UInt16) -> Void] = []
    private var conns: [Int: Conn] = [:]
    private var made = 0
    private var retryCount = 0

    /// Starts listening if it isn't; `ready` gets the port. Coalesces concurrent callers.
    func start(_ ready: @escaping (UInt16) -> Void) {
        queue.async {
            if let port = self.port, self.listener?.state == .ready { return ready(port) }
            self.waiters.append(ready)
            if self.listener == nil {
                self.listen(self.port)
            }
        }
    }

    private func listen(_ wanted: UInt16?) {
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: wanted.flatMap(NWEndpoint.Port.init(rawValue:)) ?? .any)
        guard let listener = try? NWListener(using: params) else {
            if wanted != nil { self.listen(nil) }
            return
        }
        self.listener?.cancel()
        self.listener = listener
        listener.stateUpdateHandler = { [weak self, weak listener] state in
            guard let self, let listener, listener === self.listener else { return }
            switch state {
            case .ready:
                guard let port = listener.port?.rawValue else { return }
                self.port = port
                self.retryCount = 0
                let pending = self.waiters
                self.waiters.removeAll()
                pending.forEach { $0(port) }
                self.onPort(port)
            case .failed:
                self.listener = nil
                self.retryCount += 1
                // Fall back to any free port if the previous port is busy; cap background retries.
                let nextPort = self.retryCount >= 2 ? nil : self.port
                let delay = min(5.0, 0.5 * Double(self.retryCount))
                if self.retryCount <= 5 {
                    self.queue.asyncAfter(deadline: .now() + delay) {
                        if self.listener == nil { self.listen(nextPort) }
                    }
                }
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
        listener.start(queue: queue)
    }

    private func accept(_ connection: NWConnection) {
        made += 1
        let conn = Conn(cid: made, connection: connection, proxy: self)
        conns[made] = conn
        conn.start()
    }

    fileprivate func forget(_ cid: Int, tell: Bool) {
        guard conns.removeValue(forKey: cid) != nil else { return }
        if tell { emit("close", ["cid": cid]) }
    }

    /// The site's bytes for connection `cid`, base64, raw deflate when `packed`. Decoded off the JS thread.
    func deliver(_ cid: Int, _ b64: String, _ packed: Bool) {
        queue.async {
            guard var data = Data(base64Encoded: b64) else { return }
            if packed {
                guard let plain = try? (data as NSData).decompressed(using: .zlib) as Data else {
                    self.conns[cid]?.finish()
                    return
                }
                data = plain
            }
            self.conns[cid]?.write(swap(data, from: "localhost", to: Proxy.host))
        }
    }

    /// The computer ended connection `cid` (or refused it).
    func end(_ cid: Int) {
        queue.async { self.conns[cid]?.finish() }
    }
}

/// `from` replaced by `to`, the same length, everywhere in `data`.
private func swap(_ data: Data, from: String, to: String) -> Data {
    let (f, t) = (Array(from.utf8), Array(to.utf8))
    var bytes = [UInt8](data)
    var i = 0
    while i + f.count <= bytes.count {
        if bytes[i] == f[0] && bytes[i..<(i + f.count)].elementsEqual(f) {
            bytes.replaceSubrange(i..<(i + f.count), with: t)
            i += f.count
        } else {
            i += 1
        }
    }
    return Data(bytes)
}

/// One SOCKS5 connection from the web view: greeting, user and password, CONNECT, then bytes.
private final class Conn {
    let cid: Int
    let connection: NWConnection
    unowned let proxy: Proxy
    private var held: [UInt8] = []
    private var step = 0
    private var closed = false

    init(cid: Int, connection: NWConnection, proxy: Proxy) {
        (self.cid, self.connection, self.proxy) = (cid, connection, proxy)
    }

    func start() {
        connection.stateUpdateHandler = { [weak self] state in
            if case .failed = state { self?.close(tell: true) }
            if case .cancelled = state { self?.close(tell: true) }
        }
        connection.start(queue: proxy.queue)
        read()
    }

    private func read() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 48 * 1024) { [weak self] data, _, done, error in
            guard let self, !self.closed else { return }
            if let data, !data.isEmpty { self.took(data) }
            if done || error != nil { return self.close(tell: true) }
            self.read()
        }
    }

    private func took(_ data: Data) {
        if step == 3 {
            // shortcut: swaps the name in every byte, bodies too (a form field holding "brig.test" arrives as "localhost"), and misses one split across two reads; parse HTTP headers if a site trips on it.
            proxy.emit("data", ["cid": cid, "b": swap(data, from: Proxy.host, to: "localhost").base64EncodedString()])
            return
        }
        held += data
        while step < 3, let used = handshake() {
            held.removeFirst(used)
        }
        if step == 3 && !held.isEmpty {
            let rest = Data(held)
            held = []
            took(rest)
        }
    }

    /// The next handshake message, if whole: how many bytes it used. Refusals close.
    private func handshake() -> Int? {
        let b = held
        switch step {
        case 0:
            guard b.count >= 2, b.count >= 2 + Int(b[1]) else { return nil }
            // Only a user name and password (method 2): another app on this phone has neither.
            guard b[0] == 5, b[2..<(2 + Int(b[1]))].contains(2) else {
                send([5, 0xFF])
                close(tell: false)
                return nil
            }
            send([5, 2])
            step = 1
            return 2 + Int(b[1])
        case 1:
            guard b.count >= 2 else { return nil }
            let ulen = Int(b[1])
            guard b.count >= 3 + ulen else { return nil }
            let plen = Int(b[2 + ulen])
            guard b.count >= 3 + ulen + plen else { return nil }
            let user = String(decoding: b[2..<(2 + ulen)], as: UTF8.self)
            let password = String(decoding: b[(3 + ulen)..<(3 + ulen + plen)], as: UTF8.self)
            guard user == proxy.user && password == proxy.password else {
                send([1, 1])
                close(tell: false)
                return nil
            }
            send([1, 0])
            step = 2
            return 3 + ulen + plen
        default:
            guard b.count >= 5 else { return nil }
            guard b[0] == 5, b[1] == 1, b[3] == 3 else { return refuse() }
            let n = Int(b[4])
            guard b.count >= 5 + n + 2 else { return nil }
            let host = String(decoding: b[5..<(5 + n)], as: UTF8.self).lowercased()
            let port = Int(b[5 + n]) << 8 | Int(b[6 + n])
            guard host == Proxy.host else { return refuse() }
            send([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])
            step = 3
            proxy.emit("open", ["cid": cid, "port": port])
            return 7 + n
        }
    }

    private func refuse() -> Int? {
        send([5, 2, 0, 1, 0, 0, 0, 0, 0, 0])
        close(tell: false)
        return nil
    }

    private func send(_ bytes: [UInt8]) {
        connection.send(content: Data(bytes), completion: .contentProcessed { _ in })
    }

    func write(_ data: Data) {
        guard !closed else { return }
        connection.send(content: data, completion: .contentProcessed { _ in })
    }

    /// The computer's side ended: what was written goes first.
    func finish() {
        guard !closed else { return }
        connection.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { [weak self] _ in
            self?.close(tell: false)
        })
    }

    func close(tell: Bool) {
        guard !closed else { return }
        closed = true
        connection.cancel()
        proxy.forget(cid, tell: tell)
    }
}

