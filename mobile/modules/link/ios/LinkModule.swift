import CryptoKit
import ExpoModulesCore
import LocalAuthentication
import Network
import QuickLook
import UIKit

public class LinkModule: Module {
    /// The stream open to each paired computer, by its key, and its number: events carry both, so JS drops a
    /// superseded stream's. All only under `lock` (JS calls come on several executors; the stream's own on its queue).
    private var channels: [String: Channel] = [:]
    private var streams: [String: Int] = [:]
    private var restarting: [String: NWConnection] = [:]
    /// A second stream on a better way to the same computer, opened beside the one in use and signed in before it takes
    /// its place (`probe`, then `promote`), so a way that fails never costs the one that works [D11]. Its number is
    /// `probing`'s; every stream's number comes from `serial`. All under `lock`.
    private var candidates: [String: Channel] = [:]
    private var probing: [String: Int] = [:]
    private var serial = 0
    private let lock = NSLock()
    private static let macsLock = NSLock()
    private static let keyLock = NSLock()
    private let monitor = NWPathMonitor()
    /// Meaningful primary-route fingerprint (satisfied + primary interface + gateways + expensive/constrained).
    private var pathSignature: String?

    public func definition() -> ModuleDefinition {
        Name("Link")
        Events("data", "closed", "path", "unlockTap", "speech", "pastedImage")

        // A network change (joining Wi-Fi, leaving it): JS then tries the Mac again, the direct path first.
        OnCreate {
            self.monitor.pathUpdateHandler = { [weak self] path in
                guard let self else { return }
                let primary = path.availableInterfaces.first(where: { $0.type != .loopback }).map { "\($0.type):\($0.name)" } ?? ""
                let gateways = path.gateways.map { "\($0)" }.sorted().joined(separator: ",")
                let sig = path.status == .satisfied ? "\(primary)|\(gateways)|\(path.isExpensive)|\(path.isConstrained)" : ""
                if let was = self.pathSignature, was != sig, !sig.isEmpty { self.sendEvent("path", [:]) }
                self.pathSignature = sig
            }
            self.monitor.start(queue: DispatchQueue(label: "sh.brigadier.path"))
            Cover.watch()
            Away.watch()
            Cover.onUnlock = { [weak self] in self?.sendEvent("unlockTap", [:]) }
            SpeechEngine.shared.emit = { [weak self] name, body in self?.sendEvent(name, body) }
            ImagePaste.onImage = { [weak self] uri, mime, name, size in
                self?.sendEvent("pastedImage", ["uri": uri, "mime": mime, "name": name, "size": size])
            }
            DispatchQueue.main.async { ImagePaste.install() }
        }
        OnDestroy {
            self.monitor.cancel()
            Cover.onUnlock = {}
        }

        Constant("screen") { UserDefaults.standard.string(forKey: "screen") }
        Constant("deflate") { true }
        Constant("raceRelay") { true }
        Constant("build") { Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "" }
        // TestFlight (and Xcode) installs carry a sandbox receipt; the App Store's is "receipt".
        Constant("store") { Bundle.main.appStoreReceiptURL?.lastPathComponent == "sandboxReceipt" ? "TestFlight" : "App Store" }
        // biometryType is only set once canEvaluatePolicy has run.
        Constant("biometry") { () -> String in
            let c = LAContext()
            _ = c.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
            return c.biometryType == .touchID ? "Touch ID" : "Face ID"
        }

        AsyncFunction("feedbackScreenshot") { () async throws -> [String: Any] in
            try await FeedbackScreenshot.take()
        }

        AsyncFunction("unlock") { (reason: String, promise: Promise) in
            LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in promise.resolve(ok) }
        }

        // iOS's QuickLook over the app, read only, for a file on the phone (`file://…`), done once it's closed [D146].
        AsyncFunction("preview") { (uri: String, promise: Promise) in
            guard let url = URL(string: uri), url.isFileURL else { return promise.resolve(false) }
            Preview.show(url) { promise.resolve($0) }
        }.runOnQueue(.main)

        Function("cover") { (shown: Bool, armed: Bool) in
            DispatchQueue.main.async {
                Cover.armed = armed
                Cover.show(shown)
            }
        }

        AsyncFunction("browse") { (ms: Int) in await Channel.browse(ms) }

        // Direct (D71): a fresh local port and this phone's public addresses from it, for one computer's `direct` ask.
        AsyncFunction("gather") { () -> [String: Any] in
            let (port, cands) = await Direct.gather()
            return ["port": Int(port), "cands": cands]
        }

        // mode "qr" (secret: the QR's `s`), "code" (secret: the normalised code) or "device" (the saved psk). Returns
        // `check`, the 6 digits, and `stream`, or `error`: "unreachable", "refused" (a Mac answered, but not with this
        // psk, or the relay refused it), "removed" (a device sign-in the Mac or its relay said it doesn't know), "closed" (`close` or another `connect` came first), with `seen` when the relay
        // knows when the Mac was last online, or `paused` (until, unix s; 0 with no date) when it carries none now.
        AsyncFunction("connect") { (mode: String, mac: String, targets: [String], secret: String?, recover: Bool?) -> [String: Any] in
            let saved = self.lock.withLock { self.restarting.removeValue(forKey: mac) }
            let n = self.drop(mac)
            let (opened, failed) = try await self.open(mode, mac, targets, secret, saved, recover == true ? n : nil)
            guard let channel = opened else { return failed }
            self.wire(channel, n, mac)
            let mine = self.lock.withLock { () -> Bool in
                guard self.streams[mac] == n else { return false }
                self.channels[mac] = channel
                return true
            }
            guard mine else {
                channel.close()
                return ["error": "closed"]
            }
            channel.run()
            return ["check": Derive.check(channel.noise.h), "stream": n, "via": channel.via]
        }

        // A candidate stream to computer `mac`, signed in as a device, beside its open one: `stream` and `via`, or
        // `error` as `connect` says it. Its events carry its own number.
        AsyncFunction("probe") { (mac: String, targets: [String]) -> [String: Any] in
            let n = self.lock.withLock { () -> Int in
                self.dropCandidate(mac)
                self.serial += 1
                self.probing[mac] = self.serial
                return self.serial
            }
            let (opened, failed) = try await self.open("device", mac, targets, nil)
            guard let channel = opened else { return failed }
            self.wire(channel, n, mac)
            let mine = self.lock.withLock { () -> Bool in
                guard self.probing[mac] == n else { return false }
                self.candidates[mac] = channel
                return true
            }
            guard mine else {
                channel.close()
                return ["error": "closed"]
            }
            channel.run()
            return ["stream": n, "via": channel.via]
        }

        Function("probeWrite") { (mac: String, b64: String) in
            guard let channel = self.lock.withLock({ self.candidates[mac] }), let plain = Data(base64Encoded: b64) else {
                throw Exception(name: "Mac", description: "no candidate")
            }
            try channel.write(plain)
        }

        Function("probeWriteBytes") { (mac: String, plain: Data) in
            guard let channel = self.lock.withLock({ self.candidates[mac] }) else {
                throw Exception(name: "Mac", description: "no candidate")
            }
            try channel.write(plain)
        }

        // The candidate becomes `mac`'s open stream, and the one it replaces closes; false with no candidate.
        Function("promote") { (mac: String) -> Bool in
            self.lock.withLock {
                guard let next = self.candidates[mac], let n = self.probing[mac] else { return false }
                self.channels[mac]?.close()
                (self.channels[mac], self.streams[mac], self.candidates[mac], self.probing[mac]) = (next, n, nil, nil)
                return true
            }
        }

        Function("dropProbe") { (mac: String) in self.lock.withLock { self.dropCandidate(mac) } }

        // Synchronous, so writes keep the order JS made them in.
        Function("write") { (mac: String, b64: String) in
            guard let channel = self.current(mac), let plain = Data(base64Encoded: b64) else { throw Exception(name: "Mac", description: "not connected") }
            try channel.write(plain)
        }

        Function("writeBytes") { (mac: String, plain: Data) in
            guard let channel = self.current(mac) else { throw Exception(name: "Mac", description: "not connected") }
            try channel.write(plain)
        }

        Function("close") { (mac: String) in _ = self.drop(mac) }

        // Bytes `mac`'s stream really put on the network since the last call.
        AsyncFunction("sent") { (mac: String) -> Int in await self.current(mac)?.sent() ?? 0 }

        // U's public key, which a Mac holding the old U is handed on signing in (`signOld`).
        AsyncFunction("key") { () -> String in try Enclave.publicKey().base64EncodedString() }

        // U's signature over this stream's handshake hash: the `sig` of pairing and signing in.
        AsyncFunction("sign") { (mac: String) -> String in
            guard let channel = self.current(mac) else { throw Exception(name: "Mac", description: "not connected") }
            return try Enclave.sign("brigadier/hello/v1", Data(channel.noise.h)).base64EncodedString()
        }

        // The old U's signature over this stream's handshake hash (Face ID, once per Mac that still holds it), or nil
        // when this phone has none.
        AsyncFunction("signOld") { (mac: String) -> String? in
            guard let channel = self.current(mac) else { throw Exception(name: "Mac", description: "not connected") }
            return try Enclave.signOld("brigadier/hello/v1", Data(channel.noise.h))?.base64EncodedString()
        }

        // A fresh signature for one action, with no prompt: over the Mac's nonce, the names it was asked for and the
        // command's argv as JS sends it (its compact JSON, hashed byte for byte).
        AsyncFunction("act") { (mac: String, nonce: String, session: String, request: String, action: String, argv: String) -> String in
            guard let channel = self.current(mac) else { throw Exception(name: "Mac", description: "not connected") }
            guard let n = Data(base64Encoded: nonce), n.count == 32 else { throw Exception(name: "Mac", description: "bad nonce") }
            let signed = Derive.act(h: channel.noise.h, nonce: Array(n), names: [session, request, action], argv: argv)
            return try Enclave.sign("brigadier/act/v1", Data(signed)).base64EncodedString()
        }

        // Keeps the Mac this stream paired with: its psk from the handshake hash, and its record in the list.
        AsyncFunction("save") { (mac: String, name: String, device: String, addresses: [String]) -> String in
            guard let channel = self.current(mac) else { throw Exception(name: "Mac", description: "not connected") }
            let pk = Self.base64url(channel.mac)
            try Keys.put("psk:" + pk, Data(Derive.device(channel.noise.h)))
            let entry: [String: Any] = ["pk": pk, "name": name, "device": device,
                                        "addresses": ([channel.address].compactMap { $0 } + addresses).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }]
            try Self.macsLock.withLock {
                try Self.putMacs(try Self.macs().filter { $0["pk"] as? String != pk } + [entry])
            }
            return pk
        }

        AsyncFunction("macs") { () -> [[String: Any]] in
            try Self.macsLock.withLock {
                try Self.macs().map { mac in
                    var out = mac
                    if let pk = mac["pk"] as? String, let raw = Derive.base64url(pk) {
                        let hash = SHA256.hash(data: Data(raw)).map { String(format: "%02x", $0) }.joined()
                        out["id"] = String(hash.prefix(16))
                    }
                    return out
                }
            }
        }

        AsyncFunction("find") { (relays: [String], code: String) in await Channel.find(relays, code: code) }

        // The relay pass `hello` handed out, kept with its Mac for signing in away from home; nil drops it.
        AsyncFunction("relay") { (pk: String, relay: [String: Any]?) in try Self.keep(pk, "relay", relay) }

        // The Mac's own addresses (LAN, and its tailnet's while Tailscale is its way), as its last `route` named them.
        AsyncFunction("addresses") { (pk: String, addresses: [String]) in try Self.keep(pk, "addresses", addresses) }

        AsyncFunction("forget") { (pk: String) in
            try Self.macsLock.withLock {
                try Self.putMacs(try Self.macs().filter { $0["pk"] as? String != pk })
            }
            Keys.drop("psk:" + pk)
        }

        // Simulator hardware video decoder (VideoToolbox AVSampleBufferDisplayLayer + PNG fallback).
        // Base64 decoding runs off the JS thread on SimView's decodeQueue.
        Function("simFrame") { (watch: String, codec: String, b64: String, rot: Int, turn: Int) in
            SimRegistry.shared.pushBase64(watch: watch, codec: codec, b64: b64, rot: rot, turn: turn)
        }
        Function("simReset") { (watch: String) in SimRegistry.shared.reset(watch: watch) }

        // Low-latency native PCM16 audio playback for live computer browser tabs.
        Function("tabAudioFeed") { (b64: String, sampleRate: Int, channels: Int) in
            TabAudio.shared.feed(b64: b64, sampleRate: sampleRate, channels: channels)
        }
        Function("tabAudioMute") { (muted: Bool) in
            TabAudio.shared.setMuted(muted)
        }
        Function("tabAudioStop") { () in TabAudio.shared.stop() }

        // Native on-device Apple Speech dictation.
        Function("speechSupported") { () -> Bool in SpeechEngine.shared.supported() }
        AsyncFunction("speechStart") { () -> [String: Any] in await SpeechEngine.shared.start() }
        Function("speechStop") { () in SpeechEngine.shared.stop() }
        Function("speechCancel") { () in SpeechEngine.shared.cancel() }
        Function("setImagePasteEnabled") { (enabled: Bool) in
            DispatchQueue.main.async { ImagePaste.enabled = enabled }
        }

        View(SimView.self) {
            Events("onNeedKeyframe")
            Prop("watch") { (view: SimView, watch: String) in view.watch = watch }
        }
    }

    /// Ends `mac`'s open stream and voids any `connect` to it still running; returns its next stream's number. The
    /// old stream's callbacks stay (they are set once, before it reads): its events carry its own number, which JS drops.
    private func drop(_ mac: String) -> Int {
        lock.withLock {
            restarting.removeValue(forKey: mac)?.cancel()
            channels.removeValue(forKey: mac)?.close()
            dropCandidate(mac)
            serial += 1
            streams[mac] = serial
            return serial
        }
    }

    /// Only under `lock`.
    private func dropCandidate(_ mac: String) {
        candidates.removeValue(forKey: mac)?.close()
        probing[mac] = nil
    }

    /// Sends a stream's bytes and its end to JS with its number `n` and its computer `mac`. Strong: the stream's read
    /// task ends when it closes, and nothing else keeps the stream. Passes raw `Data` over JSI (no base64).
    private func wire(_ channel: Channel, _ n: Int, _ mac: String) {
        channel.onData = { data in self.sendEvent("data", ["d": data, "n": n, "mac": mac]) }
        channel.onClosed = { paused, reuse in
            self.lock.withLock {
                if self.streams[mac] == n {
                    self.channels[mac] = nil
                    if let reuse {
                        self.restarting[mac] = reuse
                        DispatchQueue.global().asyncAfter(deadline: .now() + 5) {
                            self.lock.withLock {
                                if self.restarting[mac] === reuse {
                                    self.restarting.removeValue(forKey: mac)?.cancel()
                                }
                            }
                        }
                    }
                } else { reuse?.cancel() }
                if self.probing[mac] == n { (self.candidates[mac], self.probing[mac]) = (nil, nil) }
            }
            self.sendEvent("closed", paused.map { ["n": n, "mac": mac, "paused": $0] } ?? ["n": n, "mac": mac])
        }
    }

    /// Opens a stream to `mac` (base64url) for `connect` or `probe`, or says why not, as they return it.
    private func open(_ mode: String, _ mac: String, _ targets: [String], _ secret: String?, _ reuse: NWConnection? = nil, _ recover: Int? = nil) async throws -> (Channel?, [String: Any]) {
        var transferred = false
        defer { if !transferred { reuse?.cancel() } }
        guard let macKey = Derive.base64url(mac), macKey.count == 32 else { throw Exception(name: "Mac", description: "bad key") }
        let psk: [UInt8], ticket: [UInt8]
        var payload: [String: Any] = ["mode": mode]
        switch mode {
        case "qr":
            guard let s = secret.flatMap(Derive.base64url) else { throw Exception(name: "Mac", description: "bad secret") }
            (psk, ticket) = (Derive.qr(s), Derive.invite(s))
        case "code":
            (psk, ticket) = (Derive.code(secret ?? ""), Derive.invite(code: secret ?? ""))
        default:
            guard let saved = try Keys.get("psk:" + mac) else { throw Exception(name: "Mac", description: "not paired") }
            (psk, ticket) = (Array(saved), Derive.token(Array(saved)))
        }
        if mode != "device" {
            // `name` is just "iPhone" since iOS 16; the Mac shows it in its Allow question.
            let (name, model, os) = await MainActor.run { () -> (String, String, String) in
                let d = UIDevice.current
                return (d.name, d.model, "iOS " + d.systemVersion)
            }
            (payload["name"], payload["model"], payload["os"]) = (name, model, os)
            payload["u"] = try Enclave.publicKey().base64EncodedString()
        }
        let channel: Channel
        do {
            let current: @Sendable () async -> Bool = {
                guard self.monitor.currentPath.status == .satisfied, await UIApplication.shared.applicationState == .active else { return false }
                return self.lock.withLock { self.streams[mac] == recover }
            }
            channel = try await Channel.open(targets, mac: macKey, psk: psk, static: try Self.staticKey(),
                                             payload: Array(try JSONSerialization.data(withJSONObject: payload)),
                                             ticket: Derive.hex(ticket), reuse: mode == "device" ? reuse : nil, recover: recover == nil ? nil : current)
            transferred = mode == "device"
        } catch Channel.Failure.refused {
            return (nil, ["error": "refused"])
        } catch Channel.Failure.removed {
            // Pairing's refusals (an invite the relay doesn't hold) stay what they were.
            return (nil, ["error": mode == "device" ? "removed" : "refused"])
        } catch Channel.Failure.limited {
            return (nil, ["error": "limited"])
        } catch Channel.Failure.unreachable {
            return (nil, ["error": "unreachable"])
        } catch let Channel.Failure.offline(seen) {
            return (nil, ["error": "unreachable", "seen": seen])
        } catch let Channel.Failure.paused(until) {
            return (nil, ["error": "unreachable", "paused": until])
        }
        return (channel, [:])
    }

    private func current(_ mac: String) -> Channel? { lock.withLock { channels[mac] } }

    /// The phone's Noise static key, made once.
    private static func staticKey() throws -> Curve25519.KeyAgreement.PrivateKey {
        try keyLock.withLock {
            if let raw = try Keys.get("x") { return try .init(rawRepresentation: raw) }
            let key = Curve25519.KeyAgreement.PrivateKey()
            try Keys.put("x", key.rawRepresentation)
            return key
        }
    }

    private static func macs() throws -> [[String: Any]] {
        guard let data = try Keys.get("macs") else { return [] }
        return try JSONSerialization.jsonObject(with: data) as? [[String: Any]] ?? []
    }

    private static func keep(_ pk: String, _ key: String, _ value: Any?) throws {
        try macsLock.withLock {
            try putMacs(try macs().map { mac in
                guard mac["pk"] as? String == pk else { return mac }
                var kept = mac
                kept[key] = value
                return kept
            })
        }
    }

    private static func putMacs(_ macs: [[String: Any]]) throws {
        try Keys.put("macs", try JSONSerialization.data(withJSONObject: macs))
    }

    private static func base64url(_ b: [UInt8]) -> String {
        Data(b).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

/// Leaving the app: a finishing task keeps the streams read for the time iOS gives one (about 30 s); once suspended,
/// iOS cuts their sockets and JS signs in again quietly on the way back. No background mode, which this app isn't.
enum Away {
    private static var task = UIBackgroundTaskIdentifier.invalid
    private static var watching = false

    static func watch() {
        guard !watching else { return }
        watching = true
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            guard task == .invalid else { return }
            task = UIApplication.shared.beginBackgroundTask(withName: "streams") { end() }
        }
        NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in end() }
    }

    private static func end() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }
}

/// iOS's own viewer (QuickLook) over the app, read only: a PDF, or any file it can show, from a file on the phone [D146].
/// It sits in the app's own window, so Face ID's cover (its own window above every other) still covers it.
final class Preview: NSObject, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
    /// The one shown: the controller holds its data source weakly.
    private static var shown: Preview?
    private let url: URL
    private let done: (Bool) -> Void
    private weak var controller: QLPreviewController?
    private var over = false
    /// Presented once: a controller not presented any more after that was closed.
    private var up = false

    private init(_ url: URL, done: @escaping (Bool) -> Void) {
        self.url = url
        self.done = done
    }

    /// `done(true)` once it is closed; `done(false)` when there is no window to show it over, or one is still shown.
    static func show(_ url: URL, done: @escaping (Bool) -> Void) {
        // One closed without its delegate hearing (its presenter went first) no longer holds the place.
        if let old = shown, old.up, old.controller?.presentingViewController == nil { old.finish(true) }
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        guard shown == nil, var top = windows.first(where: { $0.windowLevel == .normal && $0.isKeyWindow })?.rootViewController
            ?? windows.first(where: { $0.windowLevel == .normal })?.rootViewController else { return done(false) }
        while let next = top.presentedViewController, !next.isBeingDismissed { top = next }
        let preview = Preview(url, done: done)
        let controller = QLPreviewController()
        controller.dataSource = preview
        controller.delegate = preview
        preview.controller = controller
        shown = preview
        let present = { [top] in
            top.present(controller, animated: true) { preview.up = true }
            // UIKit refuses a presenter that isn't in the window, only logging it, and may hold one till a transition
            // ends: one not up in 2 s was refused, and nothing would close it.
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                if !preview.up, controller.presentingViewController == nil { preview.finish(false) }
            }
        }
        // A sheet still coming up (the one this opens from) takes it once it's in.
        if let coming = top.transitionCoordinator { coming.animate(alongsideTransition: nil) { _ in present() } } else { present() }
    }

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { url as NSURL }
    /// Read only: no markup on a copy of the Mac's file.
    func previewController(_ controller: QLPreviewController, editingModeFor previewItem: QLPreviewItem) -> QLPreviewItemEditingMode { .disabled }
    func previewControllerDidDismiss(_ controller: QLPreviewController) { finish(true) }

    /// Once only: the place is given up and the caller told.
    private func finish(_ shown: Bool) {
        guard !over else { return }
        over = true
        if Preview.shown === self { Preview.shown = nil }
        done(shown)
    }
}
