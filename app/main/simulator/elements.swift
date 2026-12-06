// The front app's elements through AccessibilityPlatformTranslation: AXPTranslator asks its delegate
// for each attribute, and the delegate carries the request to the device over CoreSimulator's
// sendAccessibilityRequestAsync. The bridge is idb's (https://github.com/facebook/idb,
// FBSimulatorControl's accessibility commands): MIT License, Copyright (c) Meta Platforms, Inc. and
// affiliates.
import AppKit
import Foundation

final class Elements: NSObject {
  static let shared = Elements()
  private var devices: [String: NSObject] = [:]
  /// Reads, by token, a request of which the device didn't answer in time.
  private var late: Set<String> = []
  private let lock = NSLock()
  private let replies = DispatchQueue(label: "sim.ax.replies")
  private static let most = 600

  private static let translator: Result<NSObject, Failure> = {
    guard
      dlopen("/System/Library/PrivateFrameworks/AccessibilityPlatformTranslation.framework/AccessibilityPlatformTranslation", RTLD_NOW) != nil,
      let cls = NSClassFromString("AXPTranslator") as? NSObject.Type,
      let t = cls.perform(NSSelectorFromString("sharedInstance"))?.takeUnretainedValue() as? NSObject
    else { return .failure(Failure(words: "This Mac's accessibility translator didn't load, so elements can't be read.")) }
    t.setValue(Elements.shared, forKey: "bridgeTokenDelegate")
    t.setValue(true, forKey: "supportsDelegateTokens")
    t.setValue(true, forKey: "accessibilityEnabled")
    return .success(t)
  }()

  private typealias Frontmost = @convention(c) (AnyObject, Selector, UInt32, NSString) -> AnyObject?
  private typealias ToElement = @convention(c) (AnyObject, Selector, AnyObject) -> AnyObject?

  static func read(_ device: NSObject) throws -> [String: Any] {
    let t = try translator.get()
    let token = UUID().uuidString
    shared.lock.lock()
    shared.devices[token] = device
    shared.lock.unlock()
    defer {
      shared.lock.lock()
      shared.devices[token] = nil
      shared.late.remove(token)
      shared.lock.unlock()
    }
    let fs = NSSelectorFromString("frontmostApplicationWithDisplayId:bridgeDelegateToken:")
    let ms = NSSelectorFromString("macPlatformElementFromTranslation:")
    guard t.responds(to: fs), t.responds(to: ms) else { throw Failure(words: "This Mac's accessibility translator has changed, so elements can't be read.") }
    guard let translation = unsafeBitCast(t.method(for: fs), to: Frontmost.self)(t, fs, 0, token as NSString) as? NSObject else {
      throw Failure(words: "No app is in front on the simulator: launch one first.")
    }
    translation.setValue(token, forKey: "bridgeDelegateToken")
    guard let root = unsafeBitCast(t.method(for: ms), to: ToElement.self)(t, ms, translation) as? NSAccessibilityElement else {
      throw Failure(words: "No app is in front on the simulator: launch one first.")
    }
    var list: [[String: Any]] = []
    var seen = Set<ObjectIdentifier>()
    func walk(_ e: NSAccessibilityElement, _ depth: Int, _ inAlert: Bool = false) {
      guard list.count < most, depth < 60, seen.insert(ObjectIdentifier(e)).inserted else { return }
      // Each element the translator makes lazily needs the token again.
      (e.value(forKey: "translation") as? NSObject)?.setValue(token, forKey: "bridgeDelegateToken")
      let a = attributes(e)
      let on = { (k: String) in (a[k] as? NSNumber)?.boolValue == true }
      let role = a["AXRole"] as? String ?? ""
      let subrole = a["AXSubrole"] as? String ?? ""
      let alert = inAlert || ["AXDialog", "AXSheet", "AXAlert"].contains(role)
        || ["AXDialog", "AXSystemDialog", "AXAlert"].contains(subrole) || on("AXModal")
      let f = (a["AXFrame"] as? NSValue)?.rectValue ?? .zero
      var item: [String: Any] = [
        "role": role.replacingOccurrences(of: "AX", with: ""),
        "alert": alert,
        "frame": [f.minX, f.minY, f.width, f.height], "depth": depth, "enabled": on("AXEnabled"),
      ]
      if let s = text(a["AXDescription"]) { item["label"] = s }
      if let s = text(a["AXValue"]) { item["value"] = s }
      if let s = text(a["AXIdentifier"]) { item["id"] = s }
      if on("AXFocused") { item["focused"] = true }
      if on("AXSelected") { item["selected"] = true }
      list.append(item)
      for child in a["AXChildren"] as? [Any] ?? [] {
        if let c = child as? NSAccessibilityElement { walk(c, depth + 1, alert) }
      }
    }
    walk(root, 0)
    shared.lock.lock()
    let late = shared.late.contains(token)
    shared.lock.unlock()
    if late { throw Failure(words: "The simulator didn't answer part of the element read in 5 s, so the screen wasn't read: try again.") }
    let screen = root.accessibilityFrame()
    return ["elements": list, "screen": [screen.width, screen.height], "cut": list.count >= most]
  }

  private static let names = ["AXRole", "AXSubrole", "AXModal", "AXFrame", "AXEnabled", "AXDescription", "AXValue",
    "AXIdentifier", "AXFocused", "AXSelected", "AXChildren"]

  /// An element's attributes in one request to the device, or one each where the translator can't batch them.
  private static func attributes(_ e: NSAccessibilityElement) -> [String: Any] {
    let many = NSSelectorFromString("accessibilityMultipleAttributes:")
    if e.responds(to: many), let all = e.perform(many, with: names)?.takeUnretainedValue() as? [String: Any], !all.isEmpty {
      return all.filter { !($0.value is NSNull) }
    }
    let f = e.accessibilityFrame()
    var a: [String: Any] = [
      "AXFrame": NSValue(rect: f), "AXEnabled": e.isAccessibilityEnabled(), "AXModal": e.isAccessibilityModal(),
      "AXFocused": e.isAccessibilityFocused(), "AXSelected": e.isAccessibilitySelected(),
    ]
    a["AXRole"] = e.accessibilityRole()?.rawValue
    a["AXSubrole"] = e.accessibilitySubrole()?.rawValue
    a["AXDescription"] = e.accessibilityLabel()
    a["AXValue"] = e.accessibilityValue()
    a["AXIdentifier"] = e.accessibilityIdentifier()
    a["AXChildren"] = e.accessibilityChildren()
    return a
  }

  private static func text(_ value: Any?) -> String? {
    let s: String? = switch value {
    case let v as String: v
    case let v as NSAttributedString: v.string
    case let v as NSNumber: v.stringValue
    default: nil
    }
    return s.flatMap { $0.isEmpty ? nil : $0 }
  }

  // MARK: the translator's token delegate; its selectors must match exactly.

  @objc(accessibilityTranslationDelegateBridgeCallbackWithToken:)
  func bridge(token: String) -> AnyObject {
    let run: @convention(block) (AnyObject?) -> AnyObject? = { [weak self] request in
      guard let self, let request else { return Elements.empty() }
      self.lock.lock()
      let device = self.devices[token]
      self.lock.unlock()
      guard let device else { return Elements.empty() }
      let sel = NSSelectorFromString("sendAccessibilityRequestAsync:completionQueue:completionHandler:")
      guard device.responds(to: sel) else { return Elements.empty() }
      typealias Send = @convention(c) (AnyObject, Selector, AnyObject, DispatchQueue, AnyObject) -> Void
      final class Box { var value: AnyObject? }
      let box = Box()
      let done = DispatchSemaphore(value: 0)
      let completion: @convention(block) (AnyObject?) -> Void = { reply in
        box.value = reply
        done.signal()
      }
      unsafeBitCast(device.method(for: sel), to: Send.self)(device, sel, request, self.replies, completion as AnyObject)
      guard done.wait(timeout: .now() + 5) == .success else {
        self.lock.lock()
        self.late.insert(token)
        self.lock.unlock()
        return Elements.empty()
      }
      return box.value ?? Elements.empty()
    }
    return run as AnyObject
  }

  @objc(accessibilityTranslationConvertPlatformFrameToSystem:withToken:)
  func convert(rect: NSRect, withToken token: String) -> NSRect { rect }

  @objc(accessibilityTranslationRootParentWithToken:)
  func rootParent(withToken token: String) -> AnyObject? { nil }

  private static func empty() -> AnyObject? {
    (NSClassFromString("AXPTranslatorResponse") as? NSObject.Type)?
      .perform(NSSelectorFromString("emptyResponse"))?.takeUnretainedValue()
  }
}
