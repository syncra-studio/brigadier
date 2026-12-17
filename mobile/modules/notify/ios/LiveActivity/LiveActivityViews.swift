import ActivityKit
import SwiftUI
import WidgetKit

func liveActivityURL(mac: String, session: String) -> URL? {
    var allowed = CharacterSet.urlPathAllowed
    allowed.remove(charactersIn: "/")
    let encMac = mac.addingPercentEncoding(withAllowedCharacters: allowed) ?? mac
    let encSession = session.addingPercentEncoding(withAllowedCharacters: allowed) ?? session
    var comps = URLComponents()
    comps.scheme = "brigadier"
    comps.host = "session"
    comps.percentEncodedPath = "/\(encMac)/\(encSession)"
    return comps.url
}

func statusColor(for state: String) -> Color {
    switch state {
    case "working": return LiveActivityTheme.link
    case "needs": return LiveActivityTheme.warning
    case "done": return LiveActivityTheme.success
    case "error": return LiveActivityTheme.destructive
    default: return LiveActivityTheme.mutedForeground
    }
}

func statusIconName(for state: String) -> String {
    switch state {
    case "needs": return "exclamationmark.bubble.fill"
    case "done": return "checkmark.circle.fill"
    case "error": return "exclamationmark.triangle.fill"
    default: return "sparkle"
    }
}

typealias CardState = BrigadierSessionAttributes.ContentState
typealias CardRow = BrigadierSessionAttributes.Row

/// The card's one line: "1 needs you · 3 working", or once ended "Done" / "Failed".
func cardSummary(_ card: CardState) -> String {
    var parts: [String] = []
    if card.needs > 0 { parts.append("\(card.needs) \(card.needs == 1 ? "needs" : "need") you") }
    if card.working > 0 { parts.append("\(card.working) working") }
    if !parts.isEmpty { return parts.joined(separator: " · ") }
    return card.state == "error" ? "Failed" : "Done"
}

func rowTitle(_ row: CardRow) -> String {
    row.title.isEmpty ? "New chat" : row.title
}

private struct BrigadierMarkShape: Shape {
    private static let columnGap: CGFloat = 14.4
    private static let firstColumnX: CGFloat = 27.2
    private static let stripes: [CGFloat] = [38.4, 108.8, 145.6, 171.2, 185.6, 198.4, 204.8, 211.2, 204.8, 198.4, 185.6, 171.2, 145.6, 108.8, 38.4]
    private static let coreBars: [CGFloat] = [0, 0, 57.6, 97.6, 124.8, 144, 153.6, 156.8, 153.6, 144, 124.8, 97.6, 57.6, 0, 0]
    private static let smallStripes: [CGFloat] = [60, 140, 188, 212, 188, 140, 60]
    private static let smallCore: [CGFloat] = [0, 72, 132, 156, 132, 72, 0]

    func path(in rect: CGRect) -> Path {
        let side = min(rect.width, rect.height)
        let scale = side / 256.0
        let ox = rect.minX + (rect.width - side) / 2.0
        let oy = rect.minY + (rect.height - side) / 2.0
        var path = Path()
        if side < 24 {
            let smallGap: CGFloat = 33.6
            for idx in Self.smallStripes.indices {
                let cx = Self.firstColumnX + CGFloat(idx) * smallGap
                addBar(&path, cx: cx, width: 12.0, height: Self.smallStripes[idx], ox: ox, oy: oy, scale: scale)
                addBar(&path, cx: cx, width: 18.0, height: Self.smallCore[idx], ox: ox, oy: oy, scale: scale)
            }
        } else {
            for idx in Self.stripes.indices {
                let cx = Self.firstColumnX + CGFloat(idx) * Self.columnGap
                addBar(&path, cx: cx, width: 4.4, height: Self.stripes[idx], ox: ox, oy: oy, scale: scale)
                addBar(&path, cx: cx, width: 9.6, height: Self.coreBars[idx], ox: ox, oy: oy, scale: scale)
            }
        }
        let r = 59.0 * scale
        let center = CGPoint(x: ox + 128.0 * scale, y: oy + 128.0 * scale)
        path.addEllipse(in: CGRect(x: center.x - r, y: center.y - r, width: r * 2.0, height: r * 2.0))
        return path
    }

    private func addBar(_ path: inout Path, cx: CGFloat, width: CGFloat, height: CGFloat, ox: CGFloat, oy: CGFloat, scale: CGFloat) {
        let w = min(width, height)
        guard w > 0 else { return }
        let barRect = CGRect(
            x: ox + (cx - w / 2.0) * scale,
            y: oy + (128.0 - height / 2.0) * scale,
            width: w * scale,
            height: height * scale
        )
        let corner = (w / 2.0) * scale
        path.addRoundedRect(in: barRect, cornerSize: CGSize(width: corner, height: corner))
    }
}

struct BrigadierMarkView: View {
    var size: CGFloat = 16
    var color: Color = LiveActivityTheme.foreground

    var body: some View {
        BrigadierMarkShape()
            .fill(color)
            .frame(width: size, height: size)
    }
}

/// Project `id`'s logo as the phone keeps it for the card (mobile/src/lists/logos.ts): a small PNG in the App Group.
func projectLogo(_ id: String?) -> UIImage? {
    guard let id, !id.isEmpty,
          let group = Bundle.main.object(forInfoDictionaryKey: "BrigadierAppGroup") as? String,
          let dir = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { return nil }
    return UIImage(contentsOfFile: dir.appendingPathComponent("logos/\(id).png").path)
}

/// A project's badge, the app's ProjectBadge: its logo the phone kept, else its emoji, else its initials on its tag's or
/// its name's hue; no project, the chat bubble.
struct ProjectBadgeView: View {
    let project: String
    var size: CGFloat = 20
    var icon: String = ""
    var logo: String? = nil

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
        if let image = projectLogo(logo) {
            Image(uiImage: image)
                .resizable()
                .scaledToFill()
                .frame(width: size, height: size)
                .clipShape(shape)
        } else if icon.hasPrefix("emoji:") {
            ZStack {
                shape.fill(LiveActivityTheme.fill)
                Text(String(icon.dropFirst(6)))
                    .font(.system(size: size * 0.6))
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
            }
            .frame(width: size, height: size)
        } else if icon.hasPrefix("tag:"), !project.isEmpty {
            let tiles = LiveActivityTheme.tiles
            initials(on: tiles[min(max(Int(icon.dropFirst(4)) ?? 0, 0), tiles.count - 1)])
        } else if project.isEmpty {
            ZStack {
                RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
                    .fill(LiveActivityTheme.fill)
                Image(systemName: "bubble.left.fill")
                    .font(.system(size: size * 0.52, weight: .semibold))
                    .foregroundStyle(LiveActivityTheme.foreground)
            }
            .frame(width: size, height: size)
        } else {
            initials(on: LiveActivityTheme.tiles[hueOf(project, count: LiveActivityTheme.tiles.count)])
        }
    }

    private func initials(on hue: Color) -> some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
                .fill(hue)
            Text(projectInitials(project))
                .font(.system(size: max(9, size * 0.45), weight: .bold))
                .foregroundStyle(LiveActivityTheme.tileInk)
                .lineLimit(1)
        }
        .frame(width: size, height: size)
    }

    private func hueOf(_ name: String, count: Int) -> Int {
        var hash: UInt32 = 2_166_136_261
        for scalar in name.unicodeScalars {
            hash = (hash ^ scalar.value) &* 16_777_619
        }
        hash = (hash ^ (hash >> 16)) &* 2_246_822_507
        hash = (hash ^ (hash >> 13)) &* 3_266_489_909
        return Int((hash ^ (hash >> 16)) % UInt32(max(1, count)))
    }

    private func projectInitials(_ name: String) -> String {
        let words = name.components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }
        guard let first = words.first else { return String(name.prefix(2)).uppercased() }
        if words.count == 1 {
            return String(first.prefix(2)).uppercased()
        }
        let a = first.first.map(String.init) ?? ""
        let b = words[1].first.map(String.init) ?? ""
        return (a + b).uppercased()
    }
}

/// A row's time: live since its turn began while it runs, else how long its turn took.
struct RowTimeView: View {
    let row: CardRow
    var font: Font = .caption2.weight(.medium)

    var body: some View {
        Group {
            if row.state == "working" || row.state == "needs" {
                let clamped = min(Date(timeIntervalSince1970: max(row.at, 1)), Date())
                Text(timerInterval: clamped...Date.distantFuture, countsDown: false)
            } else {
                Text(Self.duration(max(0, (row.end ?? row.at) - row.at)))
            }
        }
        .font(font)
        .monospacedDigit()
        .foregroundStyle(row.state == "needs" ? LiveActivityTheme.warning : LiveActivityTheme.mutedForeground)
        .lineLimit(1)
        .multilineTextAlignment(.trailing)
        .frame(width: 50, alignment: .trailing)
    }

    static func duration(_ secs: Double) -> String {
        let s = Int(secs)
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
    }
}

/// One chat: its project's badge, title, state words and time; tapping it opens that chat.
struct ChatRowView: View {
    let mac: String
    let row: CardRow

    var body: some View {
        let accent = statusColor(for: row.state)
        let line = HStack(spacing: 8) {
            ProjectBadgeView(project: row.project, size: 18, icon: row.icon, logo: row.logo)
            Text(rowTitle(row))
                .font(.footnote.weight(.semibold))
                .foregroundStyle(LiveActivityTheme.chatTitle)
                .lineLimit(1)
            Spacer(minLength: 4)
            HStack(spacing: 4) {
                if row.state == "working" {
                    Circle().fill(accent).frame(width: 6, height: 6)
                } else {
                    Image(systemName: statusIconName(for: row.state)).font(.caption2.weight(.bold))
                }
                Text(row.detail)
                    .font(.caption.weight(row.state == "needs" ? .semibold : .medium))
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .foregroundStyle(row.state == "working" ? LiveActivityTheme.mutedForeground : accent)
            .frame(maxWidth: 120, alignment: .trailing)
            RowTimeView(row: row)
        }
        .frame(height: 22)
        if let url = liveActivityURL(mac: mac, session: row.id) {
            Link(destination: url) { line }
        } else {
            line
        }
    }
}

/// The card's head: Brigadier's mark, what runs, and the chats past those shown.
struct CardHeaderView: View {
    let card: CardState
    let stale: Bool
    let shown: Int

    var body: some View {
        HStack(spacing: 6) {
            BrigadierMarkView(size: 14, color: LiveActivityTheme.foreground)
            Text(stale ? "Open app to refresh" : cardSummary(card))
                .font(.caption.weight(.semibold))
                .foregroundStyle(stale ? LiveActivityTheme.mutedForeground : statusColor(for: card.state))
                .lineLimit(1)
            Spacer(minLength: 4)
            MoreView(count: card.more + card.rows.count - shown)
        }
    }
}

struct MoreView: View {
    let count: Int

    var body: some View {
        if count > 0 {
            Text("\(count) more")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(LiveActivityTheme.foreground)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(LiveActivityTheme.fill, in: Capsule())
        }
    }
}

struct LockScreenLiveActivityView: View {
    let mac: String
    let card: CardState
    let stale: Bool

    var body: some View {
        let rows = Array(card.rows.prefix(4))
        VStack(alignment: .leading, spacing: 6) {
            CardHeaderView(card: card, stale: stale, shown: rows.count)
            ForEach(rows, id: \.id) { row in
                ChatRowView(mac: mac, row: row)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
    }
}

/// The compact island's counts: chats needing you, then chats working; once ended, Done or Failed.
struct CompactTrailingView: View {
    let mac: String
    let card: CardState
    let stale: Bool

    var body: some View {
        HStack(spacing: 6) {
            if stale {
                Image(systemName: "wifi.slash")
                    .foregroundStyle(LiveActivityTheme.mutedForeground)
            } else if card.needs + card.working == 0 {
                Image(systemName: statusIconName(for: card.state))
                    .foregroundStyle(statusColor(for: card.state))
            } else {
                if card.needs > 0 {
                    count(card.needs, icon: statusIconName(for: "needs"), color: LiveActivityTheme.warning)
                }
                if card.working > 0 {
                    count(card.working, icon: statusIconName(for: "working"), color: LiveActivityTheme.link)
                }
            }
        }
        .font(.caption2.weight(.bold))
        .monospacedDigit()
        .padding(.trailing, 2)
    }

    private func count(_ n: Int, icon: String, color: Color) -> some View {
        HStack(spacing: 2) {
            Image(systemName: icon)
            Text("\(n)")
        }
        .foregroundStyle(color)
    }
}

struct CompactLeadingView: View {
    let mac: String
    let card: CardState
    let stale: Bool

    var body: some View {
        HStack(spacing: 4) {
            BrigadierMarkView(size: 14, color: LiveActivityTheme.foreground)
            Circle()
                .fill(stale ? LiveActivityTheme.mutedForeground : statusColor(for: card.state))
                .frame(width: 5, height: 5)
        }
        .padding(.leading, 2)
    }
}

struct MinimalView: View {
    let mac: String
    let card: CardState
    let stale: Bool

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            BrigadierMarkView(size: 14, color: LiveActivityTheme.foreground)
            Circle()
                .fill(stale ? LiveActivityTheme.mutedForeground : statusColor(for: card.state))
                .overlay(Circle().stroke(Color.black, lineWidth: 1))
                .frame(width: 6, height: 6)
        }
    }
}

/// The expanded island: the head, then the three most urgent chats.
struct ExpandedBottomView: View {
    let mac: String
    let card: CardState
    let stale: Bool

    var body: some View {
        let rows = Array(card.rows.prefix(3))
        VStack(alignment: .leading, spacing: 6) {
            CardHeaderView(card: card, stale: stale, shown: rows.count)
            ForEach(rows, id: \.id) { row in
                ChatRowView(mac: mac, row: row)
            }
        }
        .padding(.horizontal, 4)
    }
}
