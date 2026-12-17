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

        // The folder the card reads project logos from (src/lists/logos.ts), in the App Group the widget shares.
        Constant("logoFolder") { () -> String? in
            guard let group = Bundle.main.object(forInfoDictionaryKey: "BrigadierAppGroup") as? String else { return nil }
            return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?.appendingPathComponent("logos").absoluteString
        }

        Function("liveActivitySupported") { () -> Bool in
            LiveActivityManager.shared.isSupported()
        }

        Function("liveActivityList") { () -> [[String: Any]] in
            LiveActivityManager.shared.list()
        }

        AsyncFunction("liveActivityStart") { (mac: String, state: [String: Any]) -> [String: Any] in
            try await LiveActivityManager.shared.start(mac: mac, state: state)
        }

        AsyncFunction("liveActivityUpdate") { (mac: String, state: [String: Any]) -> Bool in
            await LiveActivityManager.shared.update(mac: mac, state: state)
        }

        AsyncFunction("liveActivityEnd") { (mac: String, state: [String: Any]?, dismissalPolicy: String?) -> Bool in
            await LiveActivityManager.shared.end(mac: mac, state: state, dismissalPolicy: dismissalPolicy)
        }
    }
}
