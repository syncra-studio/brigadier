// The front app's elements through AccessibilityPlatformTranslation: AXPTranslator asks its delegate
// for each attribute, and the delegate carries the request to the device over CoreSimulator's
// sendAccessibilityRequestAsync. The bridge is idb's (https://github.com/facebook/idb,
// FBSimulatorControl's accessibility commands): MIT License, Copyright (c) Meta Platforms, Inc. and
// affiliates.
import AppKit
import Foundation

final class Elements: NSObject {
  static let shared = Elements()
  /// By token, the device its requests go to, and whether they ask for every view (`hit`).
  private var devices: [String: (device: NSObject, deep: Bool)] = [:]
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
  private typealias AtPoint = @convention(c) (AnyObject, Selector, CGPoint, UInt32, NSString) -> AnyObject?

  /// `body` with a token the delegate carries to `device`'s requests, gone after.
  private static func asking<T>(_ device: NSObject, deep: Bool = false, _ body: (String) throws -> T) rethrows -> T {
    let token = UUID().uuidString
    shared.lock.lock()
    shared.devices[token] = (device, deep)
    shared.lock.unlock()
    defer {
      shared.lock.lock()
      shared.devices[token] = nil
      shared.late.remove(token)
      shared.lock.unlock()
    }
    return try body(token)
  }

  /// The elements under a point of the screen, 0–1 across and down as it stands upright, for the view's
  /// picker, innermost first and the app itself left out. AXPTranslator's objectAtPoint (in screen points
  /// from the top left of display 0, as serve-sim's AccessibilityBridge.swift (MIT) asks it) stops where
  /// VoiceOver does, at a button or cell: the stack goes on inside it to the smallest child under the
  /// point. The device answers no parent, so its parents are the app's elements holding it, walked down to it.
  static func hit(_ device: NSObject, x: Double, y: Double) throws -> [String: Any] {
    let t = try translator.get()
    let screen = Sim.screen(device)
    let (w, h) = (screen.width / max(screen.scale, 1), screen.height / max(screen.scale, 1))
    let ps = NSSelectorFromString("objectAtPoint:displayId:bridgeDelegateToken:")
    let fs = NSSelectorFromString("frontmostApplicationWithDisplayId:bridgeDelegateToken:")
    let ms = NSSelectorFromString("macPlatformElementFromTranslation:")
    guard t.responds(to: ps), t.responds(to: fs), t.responds(to: ms) else { throw Failure(words: "This Mac's accessibility translator has changed, so the element under the pointer can't be read.") }
    return asking(device, deep: true) { token in
      let at = CGPoint(x: x * w, y: y * h)
      let element = { (translation: NSObject?) -> NSAccessibilityElement? in
        guard let translation else { return nil }
        translation.setValue(token, forKey: "bridgeDelegateToken")
        return unsafeBitCast(t.method(for: ms), to: ToElement.self)(t, ms, translation) as? NSAccessibilityElement
      }
      guard let e = element(unsafeBitCast(t.method(for: ps), to: AtPoint.self)(t, ps, at, 0, token as NSString) as? NSObject) else {
        return ["hit": false, "screen": [w, h]]
      }
      var asked = 0
      // Each element under the point, its attributes and itself; 400 asked at most.
      let under = { (e: NSAccessibilityElement) -> [(a: [String: Any], e: NSAccessibilityElement)] in
        (attributes(e, token)["AXChildren"] as? [Any] ?? []).compactMap { k in
          guard let k = k as? NSAccessibilityElement, asked < 400 else { return nil }
          asked += 1
          let a = attributes(k, token)
          let f = frame(a)
          return f.width > 0 && f.height > 0 && f.contains(at) ? (a, k) : nil
        }
      }
      let mine = attributes(e, token)
      // Inward: the smallest child holding the point, while one does.
      var inner: [[String: Any]] = []
      var here = e
      while inner.count < 20, let next = under(here).min(by: { area($0.a) < area($1.a) }) {
        inner.append(next.a)
        here = next.e
      }
      // Outward: the chain down to it, else (it's another process's, a web page's or a system sheet's)
      // to the deepest element holding all of it.
      let same = { (a: [String: Any]) in
        frame(a) == frame(mine) && a["AXRole"] as? String == mine["AXRole"] as? String && text(a["AXDescription"]) == text(mine["AXDescription"])
      }
      var outer: [[String: Any]] = []
      func down(_ e: NSAccessibilityElement, _ path: [[String: Any]]) -> Bool {
        for (a, k) in under(e) {
          if same(a) { outer = path; return true }
          let path = path + [a]
          if frame(a).contains(frame(mine)), path.count > outer.count { outer = path }
          if down(k, path) { return true }
        }
        return false
      }
      if let app = element(unsafeBitCast(t.method(for: fs), to: Frontmost.self)(t, fs, 0, token as NSString) as? NSObject) {
        _ = down(app, [])
      }
      // A web page names its nearest words when none are under the point; those aren't what's pointed at.
      let held = frame(mine).contains(at) ? inner.reversed() + [mine] : []
      let all = held + outer.reversed()
      // A wrapper of the same frame as the next one out or in, and no words of its own, says nothing they don't.
      let stack = all.indices.compactMap { i -> [String: Any]? in
        let item = item(all[i])
        let twin = [i - 1, i + 1].contains { all.indices.contains($0) && frame(all[$0]).integral == frame(all[i]).integral }
        return twin && item["label"] == nil && item["value"] == nil && item["id"] == nil ? nil : item
      }
      guard !stack.isEmpty else { return ["hit": false, "screen": [w, h]] }
      return stack[0].merging(["hit": true, "screen": [w, h], "stack": stack]) { x, _ in x }
    }
  }

  private static func frame(_ a: [String: Any]) -> CGRect { (a["AXFrame"] as? NSValue)?.rectValue ?? .zero }
  private static func area(_ a: [String: Any]) -> CGFloat { frame(a).width * frame(a).height }

  /// An element's role, words, id and frame, as a hit's stack lists it.
  private static func item(_ a: [String: Any]) -> [String: Any] {
    let f = (a["AXFrame"] as? NSValue)?.rectValue ?? .zero
    var item: [String: Any] = [
      "frame": [f.minX, f.minY, f.width, f.height], "role": (a["AXRole"] as? String ?? "").replacingOccurrences(of: "AX", with: ""),
    ]
    if let s = text(a["AXDescription"]) { item["label"] = s }
    if let s = text(a["AXValue"]) { item["value"] = s }
    if let s = text(a["AXIdentifier"]) { item["id"] = s }
    return item
  }

  /// The front app's process id, for the file a view's drop puts in its Documents.
  static func front(_ device: NSObject) throws -> [String: Any] {
    let t = try translator.get()
    let fs = NSSelectorFromString("frontmostApplicationWithDisplayId:bridgeDelegateToken:")
    guard t.responds(to: fs) else { throw Failure(words: "This Mac's accessibility translator has changed, so the front app can't be read.") }
    return asking(device) { token in
      let translation = unsafeBitCast(t.method(for: fs), to: Frontmost.self)(t, fs, 0, token as NSString) as? NSObject
      return ["pid": (translation?.value(forKey: "pid") as? NSNumber)?.intValue ?? 0]
    }
  }

  static func read(_ device: NSObject) throws -> [String: Any] {
    try asking(device) { token in try read(device, token) }
  }

  private static func read(_ device: NSObject, _ token: String) throws -> [String: Any] {
    let t = try translator.get()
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
      let a = attributes(e, token)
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
    // A web page's elements, and a system sheet's (a passkey's, Face ID's), are another process's: the
    // device answers no children for its view, but a point over it names the element there. Where a
    // point over the screen names another process's element, columns over it are stepped down, past each
    // element found, in that process alone (not the status bar's); 80 points at most.
    let ps = NSSelectorFromString("objectAtPoint:displayId:bridgeDelegateToken:")
    if t.responds(to: ps) {
      let screen = root.accessibilityFrame()
      let front = translation.value(forKey: "pid") as? NSNumber
      var asked = 0
      // The element at a point, if it's another process's: a page names its nearest where nothing is at the point.
      let other = { (at: CGPoint, want: NSNumber?) -> (e: NSAccessibilityElement, a: [String: Any], id: NSObject?, pid: NSNumber)? in
        asked += 1
        guard let hit = unsafeBitCast(t.method(for: ps), to: AtPoint.self)(t, ps, at, 0, token as NSString) as? NSObject,
          let pid = hit.value(forKey: "pid") as? NSNumber, pid != front, want == nil || pid == want
        else { return nil }
        hit.setValue(token, forKey: "bridgeDelegateToken")
        guard let e = unsafeBitCast(t.method(for: ms), to: ToElement.self)(t, ms, hit) as? NSAccessibilityElement else { return nil }
        return (e, attributes(e, token), hit.value(forKey: "objectID") as? NSObject, pid)
      }
      var probes: [(e: NSAccessibilityElement, pid: NSNumber)] = []
      for y in [0.3, 0.6, 0.85] {
        if let hit = other(CGPoint(x: screen.midX, y: screen.minY + y * screen.height), nil), !probes.contains(where: { $0.pid == hit.pid }) {
          probes.append((hit.e, hit.pid))
        }
      }
      var found: [(a: [String: Any], id: NSObject?)] = []
      for probe in probes {
        // Its own parent, where the device names one, is the page's or the sheet's area; else the screen.
        let parent = (probe.e.accessibilityParent() as? NSAccessibilityElement).map { frame(attributes($0, token)) } ?? .zero
        let held = parent.intersection(screen)
        let area = held.width > 0 && held.height > 0 ? held : screen
        for x in [0.12, 0.5, 0.9] {
          var y = area.minY + 2
          while y < area.maxY, asked < 80 {
            let at = CGPoint(x: area.minX + x * area.width, y: y)
            // The nearest element, where it's at or below the point; one above is passed already.
            guard let hit = other(at, probe.pid), frame(hit.a).maxY > at.y else {
              y += 30
              continue
            }
            let role = hit.a["AXRole"] as? String
            let seen = found.contains { (o: (a: [String: Any], id: NSObject?)) -> Bool in
              if let id = o.id, id == hit.id { return true }
              return frame(o.a) == frame(hit.a) && o.a["AXRole"] as? String == role
            }
            // Kept only where its centre, where a tap aims, shows its process: not under the browser's bar. Asked
            // as the live pick asks, as this read's answer sees through the bar to the page.
            let f = frame(hit.a)
            let shown = !seen && asking(device, deep: true) { deep in
              asked += 1
              let at = unsafeBitCast(t.method(for: ps), to: AtPoint.self)(t, ps, CGPoint(x: f.midX, y: f.midY), 0, deep as NSString) as? NSObject
              return at?.value(forKey: "pid") as? NSNumber == probe.pid
            }
            if shown { found.append((hit.a, hit.id)) }
            y = max(y + 8, f.maxY + 2)
          }
        }
      }
      do {
        let order = { (a: [String: Any]) -> (CGFloat, CGFloat) in (frame(a).minY, frame(a).minX) }
        for (a, _) in found.sorted(by: { order($0.a) < order($1.a) }) {
          var item = item(a)
          item["depth"] = 1
          item["alert"] = false
          item["enabled"] = (a["AXEnabled"] as? NSNumber)?.boolValue ?? true
          // A page names every element focused while it has the focus: only a field's is told.
          let field = ["AXTextField", "AXTextArea", "AXSecureTextField", "AXSearchField"].contains(a["AXRole"] as? String ?? "")
          if field, (a["AXFocused"] as? NSNumber)?.boolValue == true { item["focused"] = true }
          if (a["AXSelected"] as? NSNumber)?.boolValue == true { item["selected"] = true }
          list.append(item)
        }
      }
    }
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
  private static func attributes(_ e: NSAccessibilityElement, _ token: String) -> [String: Any] {
    // Each element the translator makes lazily needs the token again.
    (e.value(forKey: "translation") as? NSObject)?.setValue(token, forKey: "bridgeDelegateToken")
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
      let asked = self.devices[token]
      self.lock.unlock()
      guard let (device, deep) = asked else { return Elements.empty() }
      // Client type 2 answers with every view, a button's or cell's own children too; the default, 0,
      // answers as VoiceOver reads, stopping at them (seen on Xcode 27.2).
      if deep { (request as? NSObject)?.setValue(2, forKey: "clientType") }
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
