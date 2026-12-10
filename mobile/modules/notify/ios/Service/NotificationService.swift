import UserNotifications

/// Each notification with `mutable-content` from a Mac: its sealed `e` opened on this phone into the session's title
/// and kind; on iOS 16, when it doesn't open, or when its counter was seen before, the fixed words the app kept
/// (app/shared/away.ts). Never the payload's own text (plan §1.3).
class NotificationService: UNNotificationServiceExtension {
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var bestAttempt: UNMutableNotificationContent?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler done: @escaping (UNNotificationContent) -> Void) {
        self.contentHandler = done
        let content = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
        self.bestAttempt = content
        let kept = Sealed.kept()
        let words = kept?.words ?? [:]
        content.title = "Brigadier"
        content.subtitle = ""
        content.body = words["fallback"] ?? content.body
        if #available(iOS 17, *), let kept, let e = (request.content.userInfo["e"] as? String).flatMap({ Data(base64Encoded: $0) }),
           let note = try? Sealed.open(e, key: kept.key, device: kept.device), Sealed.fresh(note, device: kept.device) {
            let title = note.t.trimmingCharacters(in: .whitespacesAndNewlines)
            let sub = (note.sub ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let body = (note.b ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            content.title = !title.isEmpty ? title : (!sub.isEmpty ? sub : "Brigadier")
            content.subtitle = (!title.isEmpty && !sub.isEmpty) ? sub : ""
            content.body = !body.isEmpty ? body : (words[note.k] ?? note.k)
            content.threadIdentifier = note.s
            content.relevanceScore = note.k == "done" ? 0.6 : 1.0
            var info = content.userInfo
            info["session"] = note.s
            info["title"] = content.title
            info["kind"] = note.k
            if let m = note.m, !m.isEmpty { info["mac"] = m }
            content.userInfo = info
        }
        done(content)
    }

    override func serviceExtensionTimeWillExpire() {
        if let contentHandler, let bestAttempt {
            contentHandler(bestAttempt)
        }
    }
}
