import Foundation
import UIKit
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
                    "state": activity.content.state.state,
                    "rows": activity.content.state.rows.count,
                    "activityState": stateName(activity.activityState),
                    "token": activity.pushToken.map(hex) ?? "",
                ]
            }
        }
        #endif
        return []
    }

    /// Shows `state` on the Mac's card, starting it if none is up; its push token, once iOS gives one.
    func start(mac: String, state: [String: Any]) async throws -> [String: Any] {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            guard !mac.isEmpty, let cs = parseContentState(state) else {
                throw NSError(domain: "BrigadierLiveActivity", code: 1, userInfo: [NSLocalizedDescriptionKey: "Missing computer or state"])
            }
            let content = ActivityContent(state: cs, staleDate: staleDate(for: cs.state))
            let live = running(mac)
            if let existing = live.first {
                for extra in live.dropFirst() {
                    cancelObservers(for: extra.id)
                    await extra.end(nil, dismissalPolicy: .immediate)
                }
                await existing.update(content)
                observe(existing)
                return ["id": existing.id, "token": existing.pushToken.map(hex) ?? ""]
            }
            let attributes = BrigadierSessionAttributes(mac: mac)
            // Only with a push token: a card the Mac can't keep current would go stale on the lock screen.
            let activity = try Activity.request(attributes: attributes, content: content, pushType: .token)
            observe(activity)
            return ["id": activity.id, "token": activity.pushToken.map(hex) ?? ""]
        }
        #endif
        throw NSError(domain: "BrigadierLiveActivity", code: 2, userInfo: [NSLocalizedDescriptionKey: "Live Activities unavailable"])
    }

    func update(mac: String, state: [String: Any]) async -> Bool {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            let matches = running(mac)
            guard !matches.isEmpty, let cs = parseContentState(state) else { return false }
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

    /// Ends the Mac's card ("*": every one), showing `state` until `dismissalPolicy` ("immediate", "after:<s>").
    func end(mac: String, state: [String: Any]?, dismissalPolicy: String?) async -> Bool {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            let matches = running(mac == "*" ? nil : mac)
            guard !matches.isEmpty else { return false }
            let policy: ActivityUIDismissalPolicy
            if dismissalPolicy == "immediate" {
                policy = .immediate
            } else if let d = dismissalPolicy, d.hasPrefix("after:"), let secs = Double(d.dropFirst(6)), secs > 0 {
                policy = .after(Date().addingTimeInterval(secs))
            } else {
                policy = .default
            }
            let content: ActivityContent<BrigadierSessionAttributes.ContentState>? = state
                .flatMap(parseContentState)
                .map { ActivityContent(state: $0, staleDate: nil) }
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
    private func running(_ mac: String?) -> [Activity<BrigadierSessionAttributes>] {
        Activity<BrigadierSessionAttributes>.activities.filter {
            (mac == nil || $0.attributes.mac == mac)
                && ($0.activityState == .active || $0.activityState == .stale)
        }
    }

    @available(iOS 16.2, *)
    private func parseContentState(_ state: [String: Any]) -> BrigadierSessionAttributes.ContentState? {
        guard let data = try? JSONSerialization.data(withJSONObject: state) else { return nil }
        return try? JSONDecoder().decode(BrigadierSessionAttributes.ContentState.self, from: data)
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
        let tokenTask = Task { [weak self] in
            for await tokenData in activity.pushTokenUpdates {
                guard !Task.isCancelled, let self else { break }
                // Hold a brief background assertion so immediate swipe-home after Send still finishes token registration.
                let hold = BackgroundHold()
                await hold.begin("LiveActivityTokenSync")
                self.send("liveActivityToken", [
                    "id": id,
                    "mac": mac,
                    "token": self.hex(tokenData),
                ])
                Task {
                    try? await Task.sleep(nanoseconds: 3_000_000_000)
                    hold.end()
                }
            }
        }
        let stateTask = Task { [weak self] in
            for await nextState in activity.activityStateUpdates {
                guard !Task.isCancelled, let self else { break }
                self.send("liveActivityState", [
                    "id": id,
                    "mac": mac,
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

/// A background assertion ended once, by whichever comes first: its expiry or its own end.
private final class BackgroundHold: @unchecked Sendable {
    private let lock = NSLock()
    private var task: UIBackgroundTaskIdentifier = .invalid

    /// On the main thread, where its expiry runs too: that can't come before `task` is set.
    @MainActor func begin(_ name: String) {
        let task = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in self?.end() }
        lock.lock()
        self.task = task
        lock.unlock()
    }

    func end() {
        lock.lock()
        let task = self.task
        self.task = .invalid
        lock.unlock()
        if task != .invalid { UIApplication.shared.endBackgroundTask(task) }
    }
}
