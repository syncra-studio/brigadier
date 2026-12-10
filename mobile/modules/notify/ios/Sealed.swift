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
    private static func query(_ account: String) -> [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: "sh.brigadier.mobile", kSecAttrAccount: account,
         kSecAttrAccessGroup: group]
    }

    private static func read(_ account: String) -> Data? {
        var q = query(account)
        q[kSecReturnData] = true
        var out: CFTypeRef?
        return SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess ? out as? Data : nil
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

    /// N as kept, made the first time; the device id and words are written anew each time.
    static func keep(device: String, words: [String: String]) throws -> Curve25519.KeyAgreement.PrivateKey {
        let key = kept()?.key ?? Curve25519.KeyAgreement.PrivateKey()
        try write("push", JSONEncoder().encode(Kept(k: key.rawRepresentation, d: device, w: words)))
        return key
    }

    /// Whether `n` is above the highest counter opened in `slot`, which it then becomes: a push seen before,
    /// replayed by anyone on the way, is not shown again. A slot new to this phone starts at `floor`'s, the one
    /// counter per device kept before each computer had its own.
    static func newer(_ n: UInt64, slot: String, floor: String, seen: inout [String: UInt64]) -> Bool {
        guard n > seen[slot] ?? seen[floor] ?? 0 else { return false }
        seen[slot] = n
        return true
    }

    /// `newer` against the counters kept beside N; not kept, the push counts as seen.
    static func fresh(_ note: Note, device: String) -> Bool {
        var seen = read("push-seen").flatMap { try? JSONDecoder().decode([String: UInt64].self, from: $0) } ?? [:]
        return newer(note.n, slot: note.slot(device), floor: device, seen: &seen)
            && (try? write("push-seen", JSONEncoder().encode(seen))) != nil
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
