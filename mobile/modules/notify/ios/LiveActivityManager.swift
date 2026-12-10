import Foundation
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
                let replace = !title.isEmpty && existing.attributes.title != title && placeholder(existing.attributes.title)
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
            let attributes = BrigadierSessionAttributes(mac: mac, session: session, project: project, title: title)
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
