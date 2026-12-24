import Foundation
import Network

/// All Macs and reconnects share the older relay's ten opens per minute per address.
final class RelayRace: @unchecked Sendable {
    private static let budget = NSLock()
    private static var opens: [(host: String, expires: DispatchTime)] = []

    static func allow(_ target: String) -> Bool {
        guard let host = URL(string: target)?.host?.lowercased() else { return false }
        return budget.withLock {
            let now = DispatchTime.now()
            opens.removeAll { $0.expires <= now }
            guard opens.filter({ $0.host == host }).count < 10 else { return false }
            opens.append((host, now + 60))
            return true
        }
    }

    private let lock = NSLock()
    private var pending = [NWConnection]()
    private var won = false
    var answered: Bool { lock.withLock { won } }

    // Even the first two gaps together give the oldest socket five seconds to open.
    static func delay(after attempt: Int) -> UInt64 {
        let seconds: ClosedRange<Double> = switch attempt {
        case 1: 2...2.3
        case 2: 3...3.3
        case 3: 3.7...4.3
        default: 6...7.8
        }
        return UInt64(Double.random(in: seconds) * 1_000_000_000)
    }

    func join(_ conn: NWConnection) -> Bool {
        lock.withLock {
            guard !won else { return false }
            if pending.count == 2 { pending.removeFirst().cancel() }
            pending.append(conn)
            return true
        }
    }

    func claim(_ conn: NWConnection) -> Bool {
        lock.withLock {
            guard !won, pending.contains(where: { $0 === conn }) else { return false }
            won = true
            for other in pending where other !== conn { other.cancel() }
            pending.removeAll()
            return true
        }
    }
}
