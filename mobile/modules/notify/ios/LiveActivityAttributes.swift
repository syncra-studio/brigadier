import Foundation

#if canImport(ActivityKit)
import ActivityKit

@available(iOS 16.2, *)
public struct BrigadierSessionAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        public var state: String
        public var detail: String
        public var startedAt: Double
        public var pendingCount: Int

        public init(state: String, detail: String, startedAt: Double, pendingCount: Int) {
            self.state = state
            self.detail = detail
            self.startedAt = startedAt
            self.pendingCount = pendingCount
        }
    }

    public var mac: String
    public var session: String
    public var project: String
    public var title: String

    public init(mac: String, session: String, project: String, title: String) {
        self.mac = mac
        self.session = session
        self.project = project
        self.title = title
    }
}
#endif
