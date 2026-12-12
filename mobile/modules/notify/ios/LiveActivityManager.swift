import Foundation
import UIKit
import WebKit
#if canImport(ActivityKit)
import ActivityKit
#endif

final class LiveActivityManager {
    static let shared = LiveActivityManager()

    private let lock = NSLock()
    private var emitter: ((String, [String: Any]) -> Void)?
    private var observers: [String: (Task<Void, Never>, Task<Void, Never>)] = [:]

    var emit: ((String, [String: Any]) -> Void)? {
        get {
            lock.lock()
            defer { lock.unlock() }
            return emitter
        }
        set {
            lock.lock()
            emitter = newValue
            lock.unlock()
        }
    }

    private init() {}

    private func send(_ name: String, _ body: [String: Any]) {
        emit?(name, body)
    }

    private func hex(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }

    func isSupported() -> Bool {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            return ActivityAuthorizationInfo().areActivitiesEnabled
        }
        #endif
        return false
    }

    func list() -> [[String: Any]] {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            return Activity<BrigadierSessionAttributes>.activities.map { activity in
                if activity.activityState == .active || activity.activityState == .stale {
                    observe(activity)
                }
                return [
                    "id": activity.id,
                    "mac": activity.attributes.mac,
                    "session": activity.attributes.session,
                    "project": activity.attributes.project,
                    "title": activity.attributes.title,
                    "projectIcon": activity.attributes.projectIcon,
                    "hasProjectIcon": activity.attributes.projectIconData != nil,
                    "state": activity.content.state.state,
                    "detail": activity.content.state.detail,
                    "startedAt": activity.content.state.startedAt,
                    "pendingCount": activity.content.state.pendingCount,
                    "activityState": stateName(activity.activityState),
                    "token": activity.pushToken.map(hex) ?? "",
                ]
            }
        }
        #endif
        return []
    }

    func start(attrs: [String: Any], state: [String: Any]) async throws -> [String: Any] {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            let mac = (attrs["mac"] as? String) ?? ""
            let session = (attrs["session"] as? String) ?? ""
            let project = (attrs["project"] as? String) ?? ""
            let title = (attrs["title"] as? String) ?? ""
            let projectIcon = (attrs["projectIcon"] as? String) ?? ""
            let projectIconData = await ProjectIconThumb.make(uri: (attrs["projectIconUri"] as? String) ?? "", kind: (attrs["projectIconKind"] as? String) ?? "")
            guard !session.isEmpty else {
                throw NSError(domain: "BrigadierLiveActivity", code: 1, userInfo: [NSLocalizedDescriptionKey: "Missing session id"])
            }
            let cs = parseContentState(state)
            let content = ActivityContent(state: cs, staleDate: staleDate(for: cs.state))
            let active = Activity<BrigadierSessionAttributes>.activities.filter {
                $0.attributes.session == session
                    && $0.attributes.mac == mac
                    && ($0.activityState == .active || $0.activityState == .stale)
            }
            let placeholder: (String) -> Bool = { t in t.isEmpty || t == "New chat" || t == "Untitled" }
            if let existing = active.first {
                // A placeholder's real title, or its project or the project's icon changed (an icon kept just after start).
                let replace = (!title.isEmpty && existing.attributes.title != title && placeholder(existing.attributes.title))
                    || existing.attributes.project != project
                    || existing.attributes.projectIcon != projectIcon
                    || existing.attributes.projectIconData != projectIconData
                if !replace {
                    for extra in active.dropFirst() {
                        cancelObservers(for: extra.id)
                        await extra.end(nil, dismissalPolicy: .immediate)
                    }
                    await existing.update(content)
                    observe(existing)
                    return ["id": existing.id, "token": existing.pushToken.map(hex) ?? ""]
                }
                for old in active {
                    cancelObservers(for: old.id)
                    await old.end(nil, dismissalPolicy: .immediate)
                }
            }
            let attributes = BrigadierSessionAttributes(mac: mac, session: session, project: project, title: title, projectIcon: projectIcon, projectIconData: projectIconData)
            let activity: Activity<BrigadierSessionAttributes>
            do {
                activity = try Activity.request(attributes: attributes, content: content, pushType: .token)
            } catch {
                activity = try Activity.request(attributes: attributes, content: content, pushType: nil)
            }
            observe(activity)
            return ["id": activity.id, "token": activity.pushToken.map(hex) ?? ""]
        }
        #endif
        throw NSError(domain: "BrigadierLiveActivity", code: 2, userInfo: [NSLocalizedDescriptionKey: "Live Activities unavailable"])
    }

    func update(session: String, state: [String: Any]) async -> Bool {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            let matches = Activity<BrigadierSessionAttributes>.activities.filter {
                $0.attributes.session == session && ($0.activityState == .active || $0.activityState == .stale)
            }
            guard !matches.isEmpty else { return false }
            let cs = parseContentState(state)
            let content = ActivityContent(state: cs, staleDate: staleDate(for: cs.state))
            for activity in matches {
                await activity.update(content)
                observe(activity)
            }
            return true
        }
        #endif
        return false
    }

    func end(session: String, state: [String: Any]?, dismissalPolicy: String?) async -> Bool {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            let matches = Activity<BrigadierSessionAttributes>.activities.filter {
                (session == "*" || $0.attributes.session == session) && $0.activityState != .dismissed
            }
            guard !matches.isEmpty else { return false }
            let policy: ActivityUIDismissalPolicy
            if dismissalPolicy == "immediate" {
                policy = .immediate
            } else if let d = dismissalPolicy, d.hasPrefix("after:"), let secs = Double(d.dropFirst(6)), secs > 0 {
                policy = .after(Date().addingTimeInterval(secs))
            } else {
                policy = .default
            }
            let content: ActivityContent<BrigadierSessionAttributes.ContentState>? = state.map {
                ActivityContent(state: parseContentState($0), staleDate: nil)
            }
            for activity in matches {
                cancelObservers(for: activity.id)
                await activity.end(content, dismissalPolicy: policy)
            }
            return true
        }
        #endif
        return false
    }

    #if canImport(ActivityKit)
    @available(iOS 16.2, *)
    private func parseContentState(_ state: [String: Any]) -> BrigadierSessionAttributes.ContentState {
        let kind = (state["state"] as? String) ?? "working"
        let detail = (state["detail"] as? String) ?? ""
        let startedAt = (state["startedAt"] as? Double)
            ?? (state["startedAt"] as? NSNumber)?.doubleValue
            ?? Date().timeIntervalSince1970
        let pendingCount = (state["pendingCount"] as? Int)
            ?? (state["pendingCount"] as? NSNumber)?.intValue
            ?? 0
        return BrigadierSessionAttributes.ContentState(
            state: kind,
            detail: detail,
            startedAt: startedAt,
            pendingCount: pendingCount
        )
    }

    private func staleDate(for state: String) -> Date? {
        (state == "working" || state == "needs") ? Date().addingTimeInterval(1800) : nil
    }

    @available(iOS 16.2, *)
    private func stateName(_ state: ActivityState) -> String {
        switch state {
        case .active: return "active"
        case .ended: return "ended"
        case .dismissed: return "dismissed"
        case .stale: return "stale"
        @unknown default: return "unknown"
        }
    }

    @available(iOS 16.2, *)
    private func observe(_ activity: Activity<BrigadierSessionAttributes>) {
        guard activity.activityState != .ended, activity.activityState != .dismissed else { return }
        lock.lock()
        if observers[activity.id] != nil {
            lock.unlock()
            return
        }
        let id = activity.id
        let mac = activity.attributes.mac
        let session = activity.attributes.session
        let tokenTask = Task { [weak self] in
            for await tokenData in activity.pushTokenUpdates {
                guard !Task.isCancelled, let self else { break }
                self.send("liveActivityToken", [
                    "id": id,
                    "mac": mac,
                    "session": session,
                    "token": self.hex(tokenData),
                ])
            }
        }
        let stateTask = Task { [weak self] in
            for await nextState in activity.activityStateUpdates {
                guard !Task.isCancelled, let self else { break }
                self.send("liveActivityState", [
                    "id": id,
                    "mac": mac,
                    "session": session,
                    "state": self.stateName(nextState),
                ])
                if nextState == .ended || nextState == .dismissed {
                    self.cancelObservers(for: id)
                    break
                }
            }
        }
        observers[id] = (tokenTask, stateTask)
        lock.unlock()
    }

    private func cancelObservers(for id: String) {
        lock.lock()
        let pair = observers.removeValue(forKey: id)
        lock.unlock()
        pair?.0.cancel()
        pair?.1.cancel()
    }
    #endif
}

/// A project's logo as the Live Activity carries it: the image kept on the device (lists/logos.ts) drawn 40×40, filled
/// and cropped, then a PNG (with transparency) or a JPEG of at most 1800 bytes, or none, so ActivityKit's 4 KB
/// attributes never refuse the activity. An SVG is drawn by WebKit first, as the desktop's <img> draws it.
enum ProjectIconThumb {
    static let side: CGFloat = 40
    static let maxBytes = 1800

    static func make(uri: String, kind: String) async -> Data? {
        guard !uri.isEmpty, let url = URL(string: uri), let data = try? Data(contentsOf: url) else { return nil }
        let image: UIImage?
        if kind == "svg" {
            image = await svgImage(String(decoding: data, as: UTF8.self))
        } else {
            image = UIImage(data: data)
        }
        return image.flatMap(compress)
    }

    private static func compress(_ image: UIImage) -> Data? {
        let alpha = image.cgImage.map { ![.none, .noneSkipFirst, .noneSkipLast].contains($0.alphaInfo) } ?? true
        for size in [side, 32, 24] {
            if alpha, let png = draw(image, size, opaque: false).pngData(), png.count <= maxBytes { return png }
            let flat = draw(image, size, opaque: true)
            for quality in [0.8, 0.6, 0.4, 0.25] as [CGFloat] {
                if let jpeg = flat.jpegData(compressionQuality: quality), jpeg.count <= maxBytes { return jpeg }
            }
        }
        return nil
    }

    private static func draw(_ image: UIImage, _ size: CGFloat, opaque: Bool) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = opaque
        return UIGraphicsImageRenderer(size: CGSize(width: size, height: size), format: format).image { _ in
            let fill = max(size / max(image.size.width, 1), size / max(image.size.height, 1))
            let w = image.size.width * fill, h = image.size.height * fill
            image.draw(in: CGRect(x: (size - w) / 2, y: (size - h) / 2, width: w, height: h))
        }
    }

    /// The badge's dark scheme wins, the app being dark (rows.tsx's asImage); 2 seconds at most, so start never hangs.
    @MainActor
    private static func svgImage(_ svg: String) async -> UIImage? {
        let xml = svg.replacingOccurrences(of: #"@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}"#, with: "$1", options: [.regularExpression, .caseInsensitive])
        let px = Int(side)
        let html = "<html><head><meta name='viewport' content='width=device-width,initial-scale=1'></head><body style='margin:0;background:transparent'><img width=\(px) height=\(px) style='display:block;object-fit:cover' src='data:image/svg+xml;base64,\(Data(xml.utf8).base64EncodedString())'></body></html>"
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: side, height: side))
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        // Behind the app's own views: WebKit draws only a view in a window.
        let window = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
        window?.insertSubview(web, at: 0)
        defer { web.removeFromSuperview() }
        let loaded = Loaded()
        web.navigationDelegate = loaded
        web.loadHTMLString(html, baseURL: nil)
        guard await loaded.wait(seconds: 2) else { return nil }
        let config = WKSnapshotConfiguration()
        config.rect = web.bounds
        config.snapshotWidth = NSNumber(value: Double(side))
        return try? await web.takeSnapshot(configuration: config)
    }

    @MainActor
    private final class Loaded: NSObject, WKNavigationDelegate {
        private var waiting: CheckedContinuation<Bool, Never>?
        private var result: Bool?

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish(true) }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(false) }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish(false) }

        func wait(seconds: Double) async -> Bool {
            if let result { return result }
            return await withCheckedContinuation { continuation in
                waiting = continuation
                Task { [weak self] in
                    try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                    self?.finish(false)
                }
            }
        }

        private func finish(_ ok: Bool) {
            if result == nil { result = ok }
            waiting?.resume(returning: result!)
            waiting = nil
        }
    }
}
