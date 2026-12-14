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
        /// Mutable chat title so auto-titling or renames update in place without recreating the Live Activity.
        public var title: String?

        public init(state: String, detail: String, startedAt: Double, pendingCount: Int, title: String? = nil) {
            self.state = state
            self.detail = detail
            self.startedAt = startedAt
            self.pendingCount = pendingCount
            self.title = title
        }

        enum CodingKeys: String, CodingKey { case state, detail, startedAt, pendingCount, title }

        // Backward compatible with older daemon/relay pushes that omit `title`.
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            state = try c.decode(String.self, forKey: .state)
            detail = try c.decode(String.self, forKey: .detail)
            startedAt = try c.decode(Double.self, forKey: .startedAt)
            pendingCount = try c.decode(Int.self, forKey: .pendingCount)
            title = try c.decodeIfPresent(String.self, forKey: .title)
        }
    }

    public var mac: String
    public var session: String
    public var project: String
    public var title: String
    /// The project's picked emoji or tag ("emoji:…", "tag:…"), else "".
    public var projectIcon: String
    /// The project's logo, a small PNG or JPEG of at most 1800 bytes: ActivityKit's attributes stay under 4 KB.
    public var projectIconData: Data?

    public init(mac: String, session: String, project: String, title: String, projectIcon: String = "", projectIconData: Data? = nil) {
        self.mac = mac
        self.session = session
        self.project = project
        self.title = title
        self.projectIcon = projectIcon
        self.projectIconData = projectIconData
    }

    enum CodingKeys: String, CodingKey { case mac, session, project, title, projectIcon, projectIconData }

    // An activity started by an older build has no icon.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        mac = try c.decode(String.self, forKey: .mac)
        session = try c.decode(String.self, forKey: .session)
        project = try c.decode(String.self, forKey: .project)
        title = try c.decode(String.self, forKey: .title)
        projectIcon = try c.decodeIfPresent(String.self, forKey: .projectIcon) ?? ""
        projectIconData = try c.decodeIfPresent(Data.self, forKey: .projectIconData)
    }
}
#endif
