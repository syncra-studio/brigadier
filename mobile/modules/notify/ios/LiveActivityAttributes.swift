import Foundation

#if canImport(ActivityKit)
import ActivityKit

/// One card per Mac listing its running chats (crates/daemon/src/remote/activity.rs pushes the same shape).
@available(iOS 16.2, *)
public struct BrigadierSessionAttributes: ActivityAttributes {
    public struct Row: Codable, Hashable {
        public var id: String
        public var project: String
        /// The project's picked emoji or tag ("emoji:…", "tag:…"), else "".
        public var icon: String
        /// Its project's id when its badge shows a logo: the PNG the phone keeps for it in the App Group.
        public var logo: String?
        public var title: String
        /// "needs", "error", "working" or "done".
        public var state: String
        public var detail: String
        /// When its turn began, and for a finished one when it ended (unix seconds).
        public var at: Double
        public var end: Double?
    }

    public struct ContentState: Codable, Hashable {
        /// The card's own: "needs", "working", then once ended "error" or "done".
        public var state: String
        public var working: Int
        public var needs: Int
        /// Chats beyond `rows`.
        public var more: Int
        public var rows: [Row]

        public init(state: String, working: Int, needs: Int, more: Int, rows: [Row]) {
            self.state = state
            self.working = working
            self.needs = needs
            self.more = more
            self.rows = rows
        }

        enum CodingKeys: String, CodingKey { case state, working, needs, more, rows }

        // An activity from a build before the one card reads as empty, and is ended.
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            state = try c.decodeIfPresent(String.self, forKey: .state) ?? "done"
            working = try c.decodeIfPresent(Int.self, forKey: .working) ?? 0
            needs = try c.decodeIfPresent(Int.self, forKey: .needs) ?? 0
            more = try c.decodeIfPresent(Int.self, forKey: .more) ?? 0
            rows = try c.decodeIfPresent([Row].self, forKey: .rows) ?? []
        }
    }

    public var mac: String

    public init(mac: String) {
        self.mac = mac
    }
}
#endif
