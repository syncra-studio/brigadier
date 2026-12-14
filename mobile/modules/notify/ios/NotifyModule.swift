import ExpoModulesCore

public class NotifyModule: Module {
    public func definition() -> ModuleDefinition {
        Name("Notify")
        Events("liveActivityToken", "liveActivityState")

        OnCreate {
            LiveActivityManager.shared.emit = { [weak self] name, body in
                self?.sendEvent(name, body)
            }
        }

        AsyncFunction("key") { (device: String, words: [String: String]) -> String in
            try Sealed.keep(device: device, words: words).publicKey.rawRepresentation.base64EncodedString()
        }

        Function("liveActivitySupported") { () -> Bool in
            LiveActivityManager.shared.isSupported()
        }

        Function("liveActivityList") { () -> [[String: Any]] in
            LiveActivityManager.shared.list()
        }

        AsyncFunction("liveActivityStart") { (attrs: [String: Any], state: [String: Any]) -> [String: Any] in
            try await LiveActivityManager.shared.start(attrs: attrs, state: state)
        }

        AsyncFunction("liveActivityUpdate") { (session: String, state: [String: Any], mac: String?) -> Bool in
            await LiveActivityManager.shared.update(session: session, state: state, mac: mac)
        }

        AsyncFunction("liveActivityEnd") { (session: String, state: [String: Any]?, dismissalPolicy: String?, mac: String?) -> Bool in
            await LiveActivityManager.shared.end(session: session, state: state, dismissalPolicy: dismissalPolicy, mac: mac)
        }
    }
}
