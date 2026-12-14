import CryptoKit
import Foundation
import Security

/// A notification from a Mac, sealed to this phone (relay-wire rev 4): HPKE base mode with CryptoKit's
/// Curve25519_SHA256_ChachaPoly to the key N, info "brigadier/push/v1" + the device id. Shared by the app, which makes
/// N, and the notification extension, which opens each push; only Apple's CryptoKit (D74).
struct Sealed {
    /// The session's title, subtitle, body, its kind ("needs", "done", "failed", or words shown as they are), its id, the Mac's counter and the Mac's id.
    struct Note: Decodable {
        let t: String
        let sub: String?
        let b: String?
        let k: String
        let s: String
        let n: UInt64
        let m: String?

        /// Where its counter is kept: one per device and computer, as each computer counts on its own clock.
        func slot(_ device: String) -> String { m.map { "\(device)/\($0)" } ?? device }
    }

    let key: Curve25519.KeyAgreement.PrivateKey
    let device: String
    let words: [String: String]

    /// The app's own Keychain group, which the extension's entitlement names too.
    static let group = (Bundle.main.object(forInfoDictionaryKey: "BrigadierKeychainGroup") as? String) ?? ""
    private static let seenLock = NSLock()
    private static func query(_ account: String) -> [CFString: Any] {
        var q: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: "sh.brigadier.mobile",
            kSecAttrAccount: account,
        ]
        if !group.isEmpty {
            q[kSecAttrAccessGroup] = group
        }
        return q
    }

    private static func readStatus(_ account: String) -> (Data?, OSStatus) {
        var q = query(account)
        q[kSecReturnData] = true
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        return (status == errSecSuccess ? out as? Data : nil, status)
    }

    private static func read(_ account: String) -> Data? {
        readStatus(account).0
    }

    /// Readable after the first unlock, so a push to a locked phone still opens. Updated in place, so a failed write
    /// leaves the old value, never none.
    private static func write(_ account: String, _ data: Data) throws {
        var status = SecItemUpdate(query(account) as CFDictionary, [kSecValueData: data] as CFDictionary)
        if status == errSecItemNotFound {
            var q = query(account)
            q[kSecValueData] = data
            q[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            status = SecItemAdd(q as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }

    private struct Kept: Codable {
        let k: Data
        let d: String
        let w: [String: String]
    }

    /// What the app kept, or nil.
    static func kept() -> Sealed? {
        guard let data = read("push"), let kept = try? JSONDecoder().decode(Kept.self, from: data),
              let key = try? Curve25519.KeyAgreement.PrivateKey(rawRepresentation: kept.k) else { return nil }
        return Sealed(key: key, device: kept.d, words: kept.w)
    }

    /// N as kept, made the first time; never overwrites N on a transient Keychain error.
    static func keep(device: String, words: [String: String]) throws -> Curve25519.KeyAgreement.PrivateKey {
        let (existing, status) = readStatus("push")
        let key: Curve25519.KeyAgreement.PrivateKey
        if let data = existing, let kept = try? JSONDecoder().decode(Kept.self, from: data),
           let loaded = try? Curve25519.KeyAgreement.PrivateKey(rawRepresentation: kept.k) {
            key = loaded
        } else if status == errSecItemNotFound || existing != nil {
            key = Curve25519.KeyAgreement.PrivateKey()
        } else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
        }
        try write("push", JSONEncoder().encode(Kept(k: key.rawRepresentation, d: device, w: words)))
        return key
    }

    private struct SeenWindow: Codable {
        var max: UInt64
        /// Bit `i` (0..63) marks whether `max - i` has been seen; bit 0 is always 1 when max > 0.
        var mask: UInt64
    }

    /// Sliding-window replay check (64 entries) so legitimate out-of-order APNs deliveries still open while
    /// replayed counters are rejected.
    private static func accept(_ n: UInt64, slot: String, floor: String, seen: inout [String: SeenWindow]) -> Bool {
        guard n > 0 else { return false }
        var cur = seen[slot] ?? seen[floor].map { SeenWindow(max: $0.max, mask: 1) } ?? SeenWindow(max: 0, mask: 0)
        if cur.max == 0 {
            seen[slot] = SeenWindow(max: n, mask: 1)
            return true
        }
        if n > cur.max {
            let shift = n - cur.max
            cur.mask = shift >= 64 ? 1 : ((cur.mask << shift) | 1)
            cur.max = n
            seen[slot] = cur
            return true
        }
        let delta = cur.max - n
        if delta >= 64 { return false }
        let bit: UInt64 = 1 << delta
        if (cur.mask & bit) != 0 { return false }
        cur.mask |= bit
        seen[slot] = cur
        return true
    }

    /// Synchronized replay check against the counters kept beside N; backward-compatible with old `[String: UInt64]`.
    static func fresh(_ note: Note, device: String) -> Bool {
        seenLock.lock()
        defer { seenLock.unlock() }
        var seen: [String: SeenWindow] = [:]
        if let raw = read("push-seen") {
            if let decoded = try? JSONDecoder().decode([String: SeenWindow].self, from: raw) {
                seen = decoded
            } else if let legacy = try? JSONDecoder().decode([String: UInt64].self, from: raw) {
                seen = legacy.mapValues { SeenWindow(max: $0, mask: $0 > 0 ? 1 : 0) }
            }
        }
        guard accept(note.n, slot: note.slot(device), floor: device, seen: &seen) else { return false }
        return (try? write("push-seen", JSONEncoder().encode(seen))) != nil
    }

    /// `e`, the encapsulated key (32 bytes) then the ciphertext, opened to its note. CryptoKit's HPKE starts at iOS 17.
    @available(iOS 17, macOS 14, *)
    static func open(_ e: Data, key: Curve25519.KeyAgreement.PrivateKey, device: String) throws -> Note {
        guard e.count > 32 else { throw CryptoKitError.incorrectParameterSize }
        var recipient = try HPKE.Recipient(privateKey: key, ciphersuite: .Curve25519_SHA256_ChachaPoly,
                                           info: Data("brigadier/push/v1".utf8) + Data(device.utf8),
                                           encapsulatedKey: e.prefix(32))
        return try JSONDecoder().decode(Note.self, from: recipient.open(e.dropFirst(32)))
    }
}
