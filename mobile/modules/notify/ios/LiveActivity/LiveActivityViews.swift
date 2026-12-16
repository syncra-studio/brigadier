import ActivityKit
import SwiftUI
import UIKit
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

func resolvedTitle(for context: ActivityViewContext<BrigadierSessionAttributes>) -> String {
    if let live = context.state.title, !live.isEmpty { return live }
    return context.attributes.title.isEmpty ? "New chat" : context.attributes.title
}

func statusDisplayText(for state: BrigadierSessionAttributes.ContentState) -> String {
    if !state.detail.isEmpty { return state.detail }
    switch state.state {
    case "needs": return "Needs approval"
    case "done": return "Done"
    case "error": return "Failed"
    default: return "Working"
    }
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

/// A project's badge, the app's ProjectBadge: its logo, else its emoji, else its initials on its tag's or its name's hue;
/// no project, the chat bubble.
struct ProjectBadgeView: View {
    let project: String
    var size: CGFloat = 20
    var icon: String = ""
    var iconData: Data? = nil

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
        if let data = iconData, let image = UIImage(data: data) {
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

struct ElapsedTimerView: View {
    let startedAt: Double
    let state: String
    var stale: Bool = false
    var font: Font = .caption.weight(.medium)
    var compact: Bool = false

    var body: some View {
        if stale {
            Image(systemName: "wifi.slash")
                .font(font)
                .foregroundStyle(LiveActivityTheme.mutedForeground)
        } else if state == "working" || state == "needs" {
            // `style: .timer` formats as clean M:SS (not 0:00:SS); fixed tight width prevents Dynamic Island pill bloat.
            let clamped = min(Date(timeIntervalSince1970: max(startedAt, 1)), Date())
            Text(clamped, style: .timer)
                .font(font)
                .monospacedDigit()
                .contentTransition(.numericText())
                .foregroundStyle(state == "needs" ? LiveActivityTheme.warning : (compact ? LiveActivityTheme.foreground : LiveActivityTheme.mutedForeground))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .multilineTextAlignment(.trailing)
                .frame(width: compact ? 38 : 54, alignment: .trailing)
        } else {
            Image(systemName: statusIconName(for: state))
                .font(font)
                .foregroundStyle(statusColor(for: state))
        }
    }
}

struct StatusPillView: View {
    let contentState: BrigadierSessionAttributes.ContentState
    var stale: Bool = false

    var body: some View {
        if stale {
            HStack(spacing: 6) {
                Circle()
                    .fill(LiveActivityTheme.mutedForeground)
                    .frame(width: 7, height: 7)
                Text("Open app to refresh")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(LiveActivityTheme.mutedForeground)
                    .lineLimit(1)
            }
        } else {
            let accent = statusColor(for: contentState.state)
            let detail = statusDisplayText(for: contentState)
            if contentState.state == "needs" {
                HStack(spacing: 5) {
                    Image(systemName: statusIconName(for: contentState.state))
                        .font(.caption2.weight(.bold))
                    Text(detail)
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .foregroundStyle(accent)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(LiveActivityTheme.warningWash, in: Capsule())
            } else {
                HStack(spacing: 6) {
                    Circle()
                        .fill(accent)
                        .frame(width: 7, height: 7)
                    Text(detail)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(contentState.state == "error" ? accent : LiveActivityTheme.foreground)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
            }
        }
    }
}

struct LockScreenLiveActivityView: View {
    let context: ActivityViewContext<BrigadierSessionAttributes>

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                ProjectBadgeView(project: context.attributes.project, size: 20, icon: context.attributes.projectIcon, iconData: context.attributes.projectIconData)
                Text(context.attributes.project.isEmpty ? "Brigadier" : context.attributes.project)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(LiveActivityTheme.mutedForeground)
                    .lineLimit(1)
                Spacer(minLength: 8)
                ElapsedTimerView(startedAt: context.state.startedAt, state: context.state.state, stale: context.isStale)
            }
            Text(resolvedTitle(for: context))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(LiveActivityTheme.chatTitle)
                .lineLimit(1)
            HStack(spacing: 8) {
                StatusPillView(contentState: context.state, stale: context.isStale)
                if !context.isStale && context.state.pendingCount > 0 {
                    Text("+\(context.state.pendingCount)")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(LiveActivityTheme.foreground)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(LiveActivityTheme.fill, in: Capsule())
                }
                Spacer(minLength: 4)
                BrigadierMarkView(size: 14, color: LiveActivityTheme.faintForeground)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
    }
}

/// The island's small mark: the project's own logo or emoji where it has one, else Brigadier's.
struct IslandMarkView: View {
    let attributes: BrigadierSessionAttributes
    let size: CGFloat
    let mark: CGFloat

    var body: some View {
        if attributes.projectIconData != nil || attributes.projectIcon.hasPrefix("emoji:") {
            ProjectBadgeView(project: attributes.project, size: size, icon: attributes.projectIcon, iconData: attributes.projectIconData)
        } else {
            BrigadierMarkView(size: mark, color: LiveActivityTheme.foreground)
        }
    }
}

struct CompactLeadingView: View {
    let context: ActivityViewContext<BrigadierSessionAttributes>

    var body: some View {
        HStack(spacing: 4) {
            IslandMarkView(attributes: context.attributes, size: 16, mark: 14)
            Circle()
                .fill(context.isStale ? LiveActivityTheme.mutedForeground : statusColor(for: context.state.state))
                .frame(width: 5, height: 5)
        }
        .padding(.leading, 2)
    }
}

struct CompactTrailingView: View {
    let context: ActivityViewContext<BrigadierSessionAttributes>

    var body: some View {
        if context.isStale {
            Image(systemName: "wifi.slash")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(LiveActivityTheme.mutedForeground)
                .padding(.trailing, 2)
        } else if context.state.state == "needs" {
            HStack(spacing: 3) {
                Image(systemName: "exclamationmark.bubble.fill")
                    .font(.caption2.weight(.bold))
                if context.state.pendingCount > 0 {
                    Text("+\(context.state.pendingCount)")
                        .font(.caption2.weight(.bold))
                        .monospacedDigit()
                }
            }
            .foregroundStyle(LiveActivityTheme.warning)
            .padding(.trailing, 2)
        } else if context.state.state == "done" || context.state.state == "error" {
            Image(systemName: statusIconName(for: context.state.state))
                .font(.caption.weight(.semibold))
                .foregroundStyle(statusColor(for: context.state.state))
                .padding(.trailing, 2)
        } else {
            ElapsedTimerView(
                startedAt: context.state.startedAt,
                state: context.state.state,
                font: .caption2.weight(.semibold),
                compact: true
            )
            .padding(.trailing, 2)
        }
    }
}

struct MinimalView: View {
    let context: ActivityViewContext<BrigadierSessionAttributes>

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            IslandMarkView(attributes: context.attributes, size: 14, mark: 14)
            Circle()
                .fill(context.isStale ? LiveActivityTheme.mutedForeground : statusColor(for: context.state.state))
                .overlay(Circle().stroke(Color.black, lineWidth: 1))
                .frame(width: 6, height: 6)
        }
    }
}

struct ExpandedLeadingView: View {
    let context: ActivityViewContext<BrigadierSessionAttributes>

    var body: some View {
        ProjectBadgeView(project: context.attributes.project, size: 22, icon: context.attributes.projectIcon, iconData: context.attributes.projectIconData)
            .padding(.leading, 4)
    }
}

struct ExpandedCenterView: View {
    let context: ActivityViewContext<BrigadierSessionAttributes>

    var body: some View {
        Text(context.attributes.project.isEmpty ? "Brigadier" : context.attributes.project)
            .font(.caption.weight(.semibold))
            .foregroundStyle(LiveActivityTheme.mutedForeground)
            .lineLimit(1)
    }
}

struct ExpandedTrailingView: View {
    let context: ActivityViewContext<BrigadierSessionAttributes>

    var body: some View {
        ElapsedTimerView(
            startedAt: context.state.startedAt,
            state: context.state.state,
            stale: context.isStale,
            font: .caption.weight(.semibold)
        )
        .padding(.trailing, 4)
    }
}

struct ExpandedBottomView: View {
    let context: ActivityViewContext<BrigadierSessionAttributes>

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(resolvedTitle(for: context))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(LiveActivityTheme.chatTitle)
                .lineLimit(1)
            HStack(spacing: 6) {
                StatusPillView(contentState: context.state, stale: context.isStale)
                if !context.isStale && context.state.pendingCount > 0 {
                    Text("+\(context.state.pendingCount)")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(LiveActivityTheme.foreground)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 2)
                        .background(LiveActivityTheme.fill, in: Capsule())
                }
                Spacer(minLength: 4)
                BrigadierMarkView(size: 13, color: LiveActivityTheme.faintForeground)
            }
        }
        .padding(.horizontal, 4)
        .padding(.top, 2)
    }
}
