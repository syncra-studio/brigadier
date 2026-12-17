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

/// Reads the app's own mark drawings (SVG paths: M L H V C S A Z, absolute and relative), so the card draws them the same.
struct SVGShape: Shape {
    let d: String
    let box: CGFloat

    func path(in rect: CGRect) -> Path {
        var toks: [String] = []
        var num = ""
        func flush() { if !num.isEmpty { toks.append(num); num = "" } }
        var prev: Character = " "
        for ch in d {
            if ch.isLetter && ch != "e" { flush(); toks.append(String(ch)) }
            else if ch == "," || ch == " " { flush() }
            else if ch == "-" && prev != "e" { flush(); num.append(ch) }
            else if ch == "." && num.contains(".") { flush(); num.append(ch) }
            else { num.append(ch) }
            prev = ch
        }
        flush()
        var p = Path()
        var i = 0, cmd: Character = "M"
        var cur = CGPoint.zero, start = CGPoint.zero, lastCtl: CGPoint? = nil
        func n() -> CGFloat { defer { i += 1 }; return CGFloat(Double(toks[i]) ?? 0) }
        let s = rect.width / box
        func T(_ q: CGPoint) -> CGPoint { CGPoint(x: rect.minX + q.x * s, y: rect.minY + q.y * s) }
        while i < toks.count {
            if let c = toks[i].first, c.isLetter {
                cmd = c
                i += 1
                if c == "Z" || c == "z" { p.closeSubpath(); cur = start; lastCtl = nil; continue }
            }
            let rel = cmd.isLowercase
            let o = rel ? cur : .zero
            switch cmd.uppercased().first! {
            case "M":
                cur = CGPoint(x: o.x + n(), y: o.y + n()); start = cur; p.move(to: T(cur)); cmd = rel ? "l" : "L"; lastCtl = nil
            case "L": cur = CGPoint(x: o.x + n(), y: o.y + n()); p.addLine(to: T(cur)); lastCtl = nil
            case "H": cur.x = (rel ? cur.x : 0) + n(); p.addLine(to: T(cur)); lastCtl = nil
            case "V": cur.y = (rel ? cur.y : 0) + n(); p.addLine(to: T(cur)); lastCtl = nil
            case "C":
                let c1 = CGPoint(x: o.x + n(), y: o.y + n()), c2 = CGPoint(x: o.x + n(), y: o.y + n()), e = CGPoint(x: o.x + n(), y: o.y + n())
                p.addCurve(to: T(e), control1: T(c1), control2: T(c2)); cur = e; lastCtl = c2
            case "S":
                let c1 = lastCtl.map { CGPoint(x: 2 * cur.x - $0.x, y: 2 * cur.y - $0.y) } ?? cur
                let c2 = CGPoint(x: o.x + n(), y: o.y + n()), e = CGPoint(x: o.x + n(), y: o.y + n())
                p.addCurve(to: T(e), control1: T(c1), control2: T(c2)); cur = e; lastCtl = c2
            case "A":
                let rx = n(), ry = n(); _ = n(); let large = n() != 0, sweep = n() != 0
                let e = CGPoint(x: o.x + n(), y: o.y + n())
                arc(&p, cur, e, rx, ry, large, sweep, T); cur = e; lastCtl = nil
            default: i += 1
            }
        }
        return p
    }

    /// An endpoint arc (no rotation) as cubic pieces.
    private func arc(_ p: inout Path, _ a: CGPoint, _ b: CGPoint, _ rx0: CGFloat, _ ry0: CGFloat, _ large: Bool, _ sweep: Bool, _ T: (CGPoint) -> CGPoint) {
        var rx = abs(rx0), ry = abs(ry0)
        if rx == 0 || ry == 0 { p.addLine(to: T(b)); return }
        let dx = (a.x - b.x) / 2, dy = (a.y - b.y) / 2
        let lam = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry)
        if lam > 1 { rx *= sqrt(lam); ry *= sqrt(lam) }
        let num = rx * rx * ry * ry - rx * rx * dy * dy - ry * ry * dx * dx
        let den = rx * rx * dy * dy + ry * ry * dx * dx
        var co = sqrt(max(0, num / den))
        if large == sweep { co = -co }
        let cxp = co * rx * dy / ry, cyp = -co * ry * dx / rx
        let cx = cxp + (a.x + b.x) / 2, cy = cyp + (a.y + b.y) / 2
        func ang(_ ux: CGFloat, _ uy: CGFloat, _ vx: CGFloat, _ vy: CGFloat) -> CGFloat { atan2(ux * vy - uy * vx, ux * vx + uy * vy) }
        let t1 = ang(1, 0, (dx - cxp) / rx, (dy - cyp) / ry)
        var dt = ang((dx - cxp) / rx, (dy - cyp) / ry, (-dx - cxp) / rx, (-dy - cyp) / ry)
        if !sweep && dt > 0 { dt -= 2 * .pi } else if sweep && dt < 0 { dt += 2 * .pi }
        let segs = Int(ceil(abs(dt) / (.pi / 2)))
        let step = dt / CGFloat(segs)
        let k = 4.0 / 3.0 * tan(step / 4)
        var t = t1
        for _ in 0..<segs {
            let c0 = cos(t), s0 = sin(t), c1 = cos(t + step), s1 = sin(t + step)
            let p1 = CGPoint(x: cx + rx * (c0 - k * s0), y: cy + ry * (s0 + k * c0))
            let p2 = CGPoint(x: cx + rx * (c1 + k * s1), y: cy + ry * (s1 - k * c1))
            p.addCurve(to: T(CGPoint(x: cx + rx * c1, y: cy + ry * s1)), control1: T(p1), control2: T(p2))
            t += step
        }
    }
}

// The app's mark drawings (app/ui/src/icons: SidebarQuestion, SidebarError, SidebarClock, HandRaised).
private let RING = "M8 1.48633C11.5972 1.48633 14.5137 4.40279 14.5137 8C14.5137 11.5972 11.5972 14.5137 8 14.5137C4.40279 14.5137 1.48633 11.5972 1.48633 8C1.48633 4.40279 4.40279 1.48633 8 1.48633ZM8 2.51367C4.9698 2.51367 2.51367 4.9698 2.51367 8C2.51367 11.0302 4.9698 13.4863 8 13.4863C11.0302 13.4863 13.4863 11.0302 13.4863 8C13.4863 4.9698 11.0302 2.51367 8 2.51367Z"
private let HAND = "M10.25 4a.75.75 0 0 0-.75.75V10a1 1 0 1 1-2 0V6.75a.75.75 0 0 0-1.5 0V14a6 6 0 0 0 12 0V9.333A.333.333 0 0 0 17.667 9C16.747 9 16 9.746 16 10.667V12.5a1 1 0 0 1-.684.949l-.628.21A2.469 2.469 0 0 0 13 16a1 1 0 1 1-2 0 4.469 4.469 0 0 1 3-4.22v-1.113c0-.675.182-1.307.5-1.85V5.75a.75.75 0 0 0-1.5 0V9a1 1 0 1 1-2 0V4.75a.75.75 0 0 0-.75-.75Zm2.316-.733A2.75 2.75 0 0 1 16.5 5.75v1.44A3.66 3.66 0 0 1 17.667 7 2.333 2.333 0 0 1 20 9.333V14a8 8 0 1 1-16 0V6.75a2.75 2.75 0 0 1 3.571-2.625 2.751 2.751 0 0 1 4.995-.858Z"
private let QUESTION = "M6.3 6.25C6.42 5.42 7.12 4.87 8 4.87C8.95 4.87 9.7 5.5 9.7 6.36C9.7 7.05 9.27 7.42 8.72 7.77C8.27 8.06 8 8.36 8 8.92"
private let ERROR_BAR = "M8 7.48633C8.28351 7.48633 8.51367 7.71649 8.51367 8V10.667C8.5135 10.9503 8.2834 11.1797 8 11.1797C7.7166 11.1797 7.4865 10.9503 7.48633 10.667V8C7.48633 7.71649 7.71649 7.48633 8 7.48633Z"
private let ERROR_DOT = "M8 4.90137C8.37814 4.9015 8.68544 5.20779 8.68555 5.58594C8.68528 5.96395 8.37804 6.27135 8 6.27148C7.62194 6.27138 7.31569 5.96396 7.31543 5.58594C7.31554 5.20778 7.62184 4.90147 8 4.90137Z"
private let CLOCK_HANDS = "M8 4.9V8.1L10 9.4"

/// A row's end, the app's SidebarMark: a raised hand, a question mark, a turned-over i, a clock or a blue dot. A working
/// chat says so in small grey words, since a card can't spin the app's spinner.
struct SessionMarkView: View {
    let mark: String

    var body: some View {
        switch mark {
        case "working":
            Text("Working")
                .font(.caption2.weight(.medium))
                .foregroundStyle(LiveActivityTheme.mutedForeground)
                .lineLimit(1)
        case "approval":
            slot(SVGShape(d: HAND, box: 24).fill(LiveActivityTheme.groupYellow, style: FillStyle(eoFill: true)))
        case "question":
            slot(ZStack {
                SVGShape(d: RING, box: 16).fill(style: FillStyle(eoFill: true))
                SVGShape(d: QUESTION, box: 16).stroke(style: StrokeStyle(lineWidth: 1, lineCap: .round, lineJoin: .round))
                Circle().frame(width: 1.36, height: 1.36).offset(y: 2.72)
            }.foregroundStyle(LiveActivityTheme.groupYellow))
        case "failed":
            slot(ZStack {
                SVGShape(d: RING, box: 16).fill(style: FillStyle(eoFill: true))
                SVGShape(d: ERROR_BAR, box: 16).fill()
                SVGShape(d: ERROR_DOT, box: 16).fill()
            }.foregroundStyle(LiveActivityTheme.destructive).rotationEffect(.degrees(180)))
        case "limit":
            slot(ZStack {
                SVGShape(d: RING, box: 16).fill(style: FillStyle(eoFill: true))
                SVGShape(d: CLOCK_HANDS, box: 16).stroke(style: StrokeStyle(lineWidth: 1.03, lineCap: .round, lineJoin: .round))
            }.foregroundStyle(LiveActivityTheme.mutedForeground))
        case "unread":
            slot(Circle().fill(LiveActivityTheme.link).frame(width: 6, height: 6))
        default:
            EmptyView()
        }
    }

    private func slot<V: View>(_ v: V) -> some View {
        v.frame(width: 16, height: 16)
    }
}

/// One chat on one line: its project's logo, its name, its mark; tapping it opens that chat.
struct ChatRowView: View {
    let mac: String
    let row: CardRow

    var body: some View {
        let line = HStack(spacing: 8) {
            ProjectBadgeView(project: row.project, size: 16, icon: row.icon, logo: row.logo)
            Text(rowTitle(row))
                .font(.footnote.weight(.medium))
                .foregroundStyle(LiveActivityTheme.chatTitle)
                .lineLimit(1)
            Spacer(minLength: 8)
            SessionMarkView(mark: row.mark)
        }
        .frame(height: 20)
        if let url = liveActivityURL(mac: mac, session: row.id) {
            Link(destination: url) { line }
        } else {
            line
        }
    }
}

/// The card's head, a quiet label: Brigadier's mark and name in small grey caps, and how many chats.
struct CardHeaderView: View {
    let card: CardState
    let stale: Bool

    var body: some View {
        let chats = card.rows.count + card.more
        HStack(spacing: 5) {
            BrigadierMarkView(size: 12, color: LiveActivityTheme.mutedForeground)
            Text("BRIGADIER").font(.caption2.weight(.semibold)).tracking(0.6)
            Spacer(minLength: 4)
            Text(stale ? "Open app to refresh" : "\(chats) \(chats == 1 ? "chat" : "chats")").font(.caption2.weight(.medium))
        }
        .foregroundStyle(LiveActivityTheme.mutedForeground)
        .lineLimit(1)
        .frame(height: 14)
    }
}

/// The head, the first `shown` chats, then "+N more" for the rest.
struct CardBodyView: View {
    let mac: String
    let card: CardState
    let stale: Bool
    let shown: Int

    var body: some View {
        let rows = Array(card.rows.prefix(shown))
        let more = card.more + card.rows.count - rows.count
        VStack(alignment: .leading, spacing: 7) {
            CardHeaderView(card: card, stale: stale)
            VStack(alignment: .leading, spacing: 5) {
                ForEach(rows, id: \.id) { row in
                    ChatRowView(mac: mac, row: row)
                }
            }
            if more > 0 {
                Text("+\(more) more")
                    .font(.caption2)
                    .foregroundStyle(LiveActivityTheme.mutedForeground)
            }
        }
    }
}

struct LockScreenLiveActivityView: View {
    let mac: String
    let card: CardState
    let stale: Bool

    var body: some View {
        CardBodyView(mac: mac, card: card, stale: stale, shown: 4)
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
        CardBodyView(mac: mac, card: card, stale: stale, shown: 3)
            .padding(.horizontal, 4)
    }
}
