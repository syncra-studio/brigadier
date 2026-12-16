// Touch, keys and buttons through Xcode 27's dtuhidd digitizer service, which takes plain XPC
// dictionaries. Ported from idb (https://github.com/facebook/idb), FBSimulatorControl/HID and
// FBSimulatorControl/XPC: MIT License, Copyright (c) Meta Platforms, Inc. and affiliates.
// The legacy Indigo route isn't used: from Xcode 27 the guest drops its keys and buttons.
import Foundation
import IOKit
import XPC

final class HID {
  static let service = "com.apple.coredevice.feature.remote.hid.digitizer"
  /// The virtual machine's own controls, the orientation picker among them.
  static let vendor = "com.apple.coredevice.feature.remote.hid.vendordefined"
  private static var open: [String: HID] = [:]
  private static let lock = NSLock()

  private let connection: xpc_connection_t
  private let feature: String
  private var invalid = false

  /// This device's connection to `feature`, made and proven live on first use, made again once it's gone.
  static func connection(_ device: NSObject, _ feature: String = service) throws -> HID {
    let key = "\((device.value(forKey: "UDID") as? NSUUID)?.uuidString ?? "") \(feature)"
    lock.lock()
    let had = open[key]
    lock.unlock()
    if let had, !had.invalid { return had }
    let made = try HID(device, feature)
    lock.lock()
    open[key] = made
    lock.unlock()
    return made
  }

  private typealias Lookup = @convention(c) (AnyObject, Selector, NSString, UnsafeMutablePointer<NSError?>?) -> mach_port_t
  private typealias EndpointFromPort = @convention(c) (mach_port_t, UInt64, UInt64) -> Unmanaged<AnyObject>?
  private typealias ConnectionFromEndpoint = @convention(c) (xpc_object_t) -> Unmanaged<AnyObject>?
  private typealias EnableSim2Host = @convention(c) (xpc_connection_t) -> Void

  private init(_ device: NSObject, _ feature: String) throws {
    self.feature = feature
    // The service's port in the simulator's bootstrap namespace, as an endpoint marked
    // simulator-to-host, without which the service sees the peer and never a payload.
    let sel = NSSelectorFromString("lookup:error:")
    guard device.responds(to: sel), let handle = dlopen(nil, RTLD_NOW),
      let ep = dlsym(handle, "xpc_endpoint_create_mach_port_4sim"),
      let ce = dlsym(handle, "xpc_connection_create_from_endpoint"),
      let s2h = dlsym(handle, "xpc_connection_enable_sim2host_4sim")
    else { throw Failure(words: "This Xcode's simulator has no dtuhidd route for input.") }
    var error: NSError?
    let port = unsafeBitCast(device.method(for: sel), to: Lookup.self)(device, sel, feature as NSString, &error)
    guard port != MACH_PORT_NULL else {
      throw Failure(words: "The simulator's input service wasn't found\(error.map { ": \($0.localizedDescription)" } ?? ".")")
    }
    guard let endpoint = unsafeBitCast(ep, to: EndpointFromPort.self)(port, 0, 0)?.takeRetainedValue() as? xpc_object_t,
      let connection = unsafeBitCast(ce, to: ConnectionFromEndpoint.self)(endpoint)?.takeRetainedValue() as? xpc_connection_t
    else { throw Failure(words: "Couldn't connect to the simulator's input service.") }
    unsafeBitCast(s2h, to: EnableSim2Host.self)(connection)
    self.connection = connection
    xpc_connection_set_target_queue(connection, DispatchQueue(label: "sim.hid"))
    xpc_connection_set_event_handler(connection) { [weak self] event in
      if xpc_get_type(event) == XPC_TYPE_ERROR { self?.invalid = true }
    }
    xpc_connection_resume(connection)
    // dtuhidd starts on demand: a barrier's reply proves it's there before anything is sent.
    for attempt in 1...3 {
      if live() { return }
      if attempt < 3 { Thread.sleep(forTimeInterval: 1) }
    }
    xpc_connection_cancel(connection)
    throw Failure(words: "The simulator's input service didn't answer, so nothing was sent.")
  }

  private func live() -> Bool {
    invalid = false
    let done = DispatchSemaphore(value: 0)
    var ok = false
    let barrier = message("IndigoKeyboardButtonEvent", ["usageCode": UInt64(0), "state": UInt64(2)], barrier: true)
    xpc_connection_send_message_with_reply(connection, barrier, DispatchQueue.global()) { reply in
      ok = xpc_get_type(reply) == XPC_TYPE_DICTIONARY
      done.signal()
    }
    return done.wait(timeout: .now() + 4) == .success && ok
  }

  private func message(_ type: String, _ payload: [String: Any], barrier: Bool = false) -> xpc_object_t {
    let m = xpc_dictionary_create(nil, nil, 0)
    xpc_dictionary_set_string(m, "messageType", type)
    xpc_dictionary_set_bool(m, "isBarrier", barrier)
    xpc_dictionary_set_string(m, "featureIdentifier", feature)
    xpc_dictionary_set_value(m, "payload", HID.dictionary(payload))
    return m
  }

  private static func dictionary(_ values: [String: Any]) -> xpc_object_t {
    let d = xpc_dictionary_create(nil, nil, 0)
    for (key, value) in values {
      switch value {
      case let v as UInt64: xpc_dictionary_set_uint64(d, key, v)
      case let v as Double: xpc_dictionary_set_double(d, key, v)
      case let v as [String: Any]: xpc_dictionary_set_value(d, key, dictionary(v))
      case let v as Data: v.withUnsafeBytes { xpc_dictionary_set_data(d, key, $0.baseAddress!, v.count) }
      default: break
      }
    }
    return d
  }

  private func send(_ type: String, _ payload: [String: Any]) throws {
    guard !invalid else { throw Failure(words: "The simulator's input service went away mid-gesture; it wasn't finished.") }
    xpc_connection_send_message(connection, message(type, payload))
  }

  /// Waits until every message is out, then the drain that lets the guest take them.
  private func flush() {
    let done = DispatchSemaphore(value: 0)
    xpc_connection_send_barrier(connection) { done.signal() }
    _ = done.wait(timeout: .now() + 2)
    Thread.sleep(forTimeInterval: 0.08)
  }

  /// The system edge a stroke starts from, carried on each of its contacts (idb's SimulatorHIDTypes.swift): from
  /// `bottom` a drag goes home, or held before the lift opens the app switcher. The flag decides, not the position,
  /// and it is the unrotated panel's edge.
  static func edge(_ name: String?) -> UInt64 {
    ["top": 1, "left": 2, "bottom": 3, "right": 4][name ?? ""] ?? 0
  }

  /// One finger along `points` (screen points) over `ms`: a single point is a tap.
  /// A point of the screen as the agent read it, `shown` its size in points, as 0–1 of the panel. An app laid out in
  /// landscape reads landscape frames on a portrait panel: they're unturned by the device's quarter turns left
  /// (Frames.turns), as the view's `unturn` does; a turn made outside Brigadier is taken as one.
  static func ratio(_ p: [Double], shown: [Double]?, udid: String, screen: (width: Double, height: Double, scale: Double)) -> [String: Any] {
    let (w, h) = (screen.width / screen.scale, screen.height / screen.scale)
    guard let shown, shown.count == 2, shown[0] > 0, shown[1] > 0, (shown[0] > shown[1]) != (w > h) else {
      return ["x": p[0] / w, "y": p[1] / h]
    }
    Frames.lock.lock()
    let turns = Frames.turns[udid] ?? 0
    Frames.lock.unlock()
    let (u, v) = (p[0] / shown[0], p[1] / shown[1])
    let (x, y) = turns % 4 == 3 ? (v, 1 - u) : (1 - v, u)
    return ["x": x, "y": y]
  }

  func touch(_ points: [[Double]], ms: Double, edge: String? = nil, shown: [Double]? = nil, udid: String = "", screen: (width: Double, height: Double, scale: Double)) throws {
    func event(_ p: [Double], _ type: UInt64) throws {
      let ratio = HID.ratio(p, shown: shown, udid: udid, screen: screen)
      try send("IndigoDigitizerEvent", ["pointOne": ratio, "eventType": type, "edge": HID.edge(edge), "target": UInt64(0)])
    }
    let path = points.count == 1 ? [points[0], points[0]] : points
    let gap = max(ms, 16) / 1000 / Double(path.count - 1)
    try event(path[0], 0)
    for p in path.dropFirst().dropLast() {
      Thread.sleep(forTimeInterval: gap)
      try event(p, 1)
    }
    Thread.sleep(forTimeInterval: gap)
    try event(path[path.count - 1], 2)
    flush()
  }

  /// One phase of the owner's live touch, at 0–1 of the screen: sent at once, never waited on.
  func press(_ phase: String, x: Double, y: Double, edge: String? = nil) throws {
    let type: UInt64 = phase == "down" ? 0 : phase == "up" ? 2 : 1
    try send("IndigoDigitizerEvent", ["pointOne": ["x": x, "y": y], "eventType": type, "edge": HID.edge(edge), "target": UInt64(0)])
  }

  /// Each stroke's modifiers down, its key down and up, the modifiers up.
  func keys(_ strokes: [(usage: UInt64, mods: [UInt64])], wait: Bool = true) throws {
    func key(_ usage: UInt64, _ state: UInt64) throws {
      try send("IndigoKeyboardButtonEvent", ["usageCode": usage, "state": state])
      Thread.sleep(forTimeInterval: 0.008)
    }
    for s in strokes {
      for m in s.mods { try key(m, 1) }
      try key(s.usage, 1)
      try key(s.usage, 2)
      for m in s.mods.reversed() { try key(m, 2) }
    }
    if wait { flush() }
  }

  /// `text` typed: what the Mac's US layout types as its presses, ⌥ and dead keys included; the rest (emoji, other
  /// scripts) put on the device's pasteboard and pasted with ⌘V, a run at a time. iOS takes that ⌘V only in apps
  /// allowed to paste from others; elsewhere the run waits on the pasteboard for the edit menu's Paste.
  func type(_ text: String, udid: String) throws {
    var rest = Substring(text)
    while let first = rest.first {
      let typed = Keyboard.strokes(first) != nil
      let run = rest.prefix { (Keyboard.strokes($0) != nil) == typed }
      rest = rest.dropFirst(run.count)
      if typed { try keys(run.flatMap { Keyboard.strokes($0)! }, wait: false); continue }
      try Keyboard.pasteboard(udid, String(run))
      // Waited on: the next run's pasteboard mustn't land before the guest reads this one.
      try keys([try Keyboard.combo("cmd+v")])
    }
  }

  /// Each named button's HID usage page, usage and hold (ms). Action toggles Silent only held 1.2 s, Siri
  /// listens at 0.8 s (SimDeck's DFPrivateSimulatorDisplayBridge.m; Xcode's chrome.json for Action's page).
  static let buttons: [String: (page: UInt64, usage: UInt64, hold: Double)] = [
    "home": (0x0C, 0x40, 50), "lock": (0x0C, 0x30, 50), "side": (0x0C, 0x30, 50), "siri": (0x0C, 0xCF, 800),
    "volumeup": (0x0C, 0xE9, 50), "volumedown": (0x0C, 0xEA, 50), "eject": (0x0C, 0xB8, 50), "action": (0x0B, 0x2D, 1200),
  ]

  /// A button by name, or by its HID usage page and usage as a device body's chrome names it. `phase` `down` or
  /// `up` is the owner's live press, sent at once; `press` is both, held `hold` ms or the button's own. `switcher`
  /// is home twice, each held 60 ms with 60 ms between (SimDeck's).
  func button(_ name: String, page: UInt64? = nil, usage: UInt64? = nil, phase: String = "press", hold: Double? = nil) throws {
    func state(_ page: UInt64, _ code: UInt64, _ state: UInt64) throws {
      try send("IndigoButtonEvent", ["usagePage": page, "usageCode": code, "state": state])
    }
    let key = name.lowercased().replacingOccurrences(of: "-", with: "")
    if key == "switcher", usage == nil {
      for _ in 0..<2 {
        try state(0x0C, 0x40, 1)
        Thread.sleep(forTimeInterval: 0.06)
        try state(0x0C, 0x40, 2)
        Thread.sleep(forTimeInterval: 0.06)
      }
      return flush()
    }
    let known = HID.buttons[key]
    guard let code = usage ?? known?.usage else {
      throw Failure(words: "No button `\(name)`: home, switcher, lock, volume-up, volume-down, action, siri or shake.")
    }
    let page = usage == nil ? known?.page ?? 0x0C : page ?? 0x0C
    if phase != "up" { try state(page, code, 1) }
    if phase == "press" { Thread.sleep(forTimeInterval: (hold ?? known?.hold ?? 50) / 1000) }
    if phase != "down" { try state(page, code, 2) }
    if phase == "press" { flush() }
  }

  /// Two fingers along `a` and `b` (screen points) over `ms`: one digitizer event carries both, as idb's
  /// DTUHIDModels.swift and SimulatorDigitizerHIDTransport.swift send them.
  /// The owner's input, marked on the stdin thread as it's read (main.swift), stops this at its next step: both
  /// fingers lift there, and the owner's input waiting on the device's queue goes next. `since` is the owner's count
  /// as this gesture was read, so input that came while it waited on the queue stops it before its first contact.
  func fingers(_ a: [[Double]], _ b: [[Double]], ms: Double, since: Int, shown: [Double]?, udid: String, screen: (width: Double, height: Double, scale: Double)) throws {
    let n = min(a.count, b.count)
    guard n >= 2 else { throw Failure(words: "Not sent: each finger needs a path.") }
    let at = { (p: [Double]) in HID.ratio(p, shown: shown, udid: udid, screen: screen) }
    let event = { (i: Int, type: UInt64) in
      try self.send("IndigoDigitizerEvent", ["pointOne": at(a[i]), "pointTwo": at(b[i]), "eventType": type, "edge": UInt64(0), "target": UInt64(0)])
    }
    let gap = max(ms, 16) / 1000 / Double(n - 1)
    for i in 0..<n {
      if i > 0 { Thread.sleep(forTimeInterval: gap) }
      if Owner.count(udid) != since {
        if i > 0 { try event(i - 1, 2) }
        flush()
        throw Failure(words: "Stopped: the owner took this device over. Wait for them to press Continue, then snapshot again.")
      }
      try event(i, i == 0 ? 0 : i == n - 1 ? 2 : 1)
    }
    flush()
  }

  /// How many of the owner's inputs each device has had: a gesture that read one count stops once it changes.
  enum Owner {
    private static var counts = [String: Int]()
    private static let lock = NSLock()
    static func mark(_ udid: String) {
      lock.lock()
      counts[udid, default: 0] += 1
      lock.unlock()
    }
    static func count(_ udid: String) -> Int {
      lock.lock()
      defer { lock.unlock() }
      return counts[udid, default: 0]
    }
  }

  /// Whether the owner's two fingers are down now.
  private var two = false
  /// The owner's two fingers (the view's Option-drag), each `{x, y, down}` at 0–1 of the screen: sent at once.
  func touches(_ points: [[String: Any]]) throws {
    guard points.count >= 2 else { throw Failure(words: "Two fingers are two points.") }
    let down = points.contains { $0["down"] as? Bool != false }
    guard down || two else { return }
    let type: UInt64 = down ? (two ? 1 : 0) : 2
    two = down
    let at = { (p: [String: Any]) -> [String: Any] in ["x": p["x"] as? Double ?? 0, "y": p["y"] as? Double ?? 0] }
    try send("IndigoDigitizerEvent", ["pointOne": at(points[0]), "pointTwo": at(points[1]), "eventType": type, "edge": UInt64(0), "target": UInt64(0)])
  }

  /// Turns the device as Simulator.app does: a GSEvent to the guest's PurpleWorkspacePort (idb's SimulatorPurpleHID,
  /// serve-sim's HIDInjector), `orientation` in UIDeviceOrientation's numbers.
  static func purple(_ device: NSObject, _ orientation: UInt32) throws {
    let sel = NSSelectorFromString("lookup:error:")
    var error: NSError?
    let port = unsafeBitCast(device.method(for: sel), to: Lookup.self)(device, sel, "PurpleWorkspacePort", &error)
    guard port != MACH_PORT_NULL else { throw Failure(words: "The simulator has no orientation port.") }
    var buf = [UInt8](repeating: 0, count: 112)
    let kr = buf.withUnsafeMutableBytes { raw -> kern_return_t in
      let header = raw.baseAddress!.assumingMemoryBound(to: mach_msg_header_t.self)
      header.pointee.msgh_bits = mach_msg_bits_t(MACH_MSG_TYPE_COPY_SEND)
      header.pointee.msgh_size = 108
      header.pointee.msgh_remote_port = port
      header.pointee.msgh_id = 0x7B
      // The GSEvent's type, a host event, at 0x18; its record's size at 0x48 and the orientation at 0x4C.
      raw.storeBytes(of: UInt32(50 | 0x2_0000), toByteOffset: 0x18, as: UInt32.self)
      raw.storeBytes(of: UInt32(4), toByteOffset: 0x48, as: UInt32.self)
      raw.storeBytes(of: orientation, toByteOffset: 0x4C, as: UInt32.self)
      return mach_msg_send(header)
    }
    guard kr == KERN_SUCCESS else { throw Failure(words: "The turn wasn't sent (\(kr)).") }
  }

  /// Turns the device, as Simulator's own orientation picker does (idb's SimulatorVendorHIDTransport): on the
  /// vendor connection, `portrait`, `landscape-left`, `pud` or `landscape-right`.
  func turn(_ orientation: String) throws {
    let control: [String: Any] = [
      "provider": "com.apple.Virtualization.VirtualMachines", "source": "orientation-picker-control", "type": "enum",
      "value": orientation,
    ]
    guard let report = IOCFSerialize(control as CFDictionary, 1) as Data? else {
      throw Failure(words: "The turn couldn't be written.")
    }
    try send("IndigoVendorDefinedEvent", ["usagePage": UInt64(0xFF61), "usage": UInt64(0x5B), "version": UInt64(0), "data": report])
    flush()
  }
}

/// A key press carries a key's place, not a character: text becomes the presses that type it.
enum Keyboard {
  static let shift: UInt64 = 225
  static let modifiers: [String: UInt64] = ["ctrl": 224, "shift": 225, "alt": 226, "option": 226, "cmd": 227]
  static let named: [String: UInt64] = [
    "return": 40, "enter": 40, "escape": 41, "esc": 41, "delete": 42, "backspace": 42, "tab": 43, "space": 44,
    "right": 79, "left": 80, "down": 81, "up": 82,
  ]
  // shortcut: a US layout only; read the runtime's layout data as idb does if users type on others.
  static let plain = Array("abcdefghijklmnopqrstuvwxyz")
  static let row: [Character: UInt64] = [
    "1": 30, "2": 31, "3": 32, "4": 33, "5": 34, "6": 35, "7": 36, "8": 37, "9": 38, "0": 39,
    "\n": 40, "\t": 43, " ": 44, "-": 45, "=": 46, "[": 47, "]": 48, "\\": 49, ";": 51, "'": 52, "`": 53,
    ",": 54, ".": 55, "/": 56,
  ]
  static let shifted: [Character: Character] = [
    "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
    "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "~": "`", "<": ",", ">": ".", "?": "/",
  ]

  static func stroke(_ c: Character) -> (usage: UInt64, mods: [UInt64])? {
    if let i = plain.firstIndex(of: c) { return (UInt64(4 + i), []) }
    if let lower = c.lowercased().first, c.isUppercase, let i = plain.firstIndex(of: lower) { return (UInt64(4 + i), [shift]) }
    if let u = row[c] { return (u, []) }
    if let base = shifted[c], let u = row[base] { return (u, [shift]) }
    return nil
  }

  /// A character as the Mac's US layout types it with ⌥: an accent's dead key then the letter (é is ⌥E E), or one
  /// ⌥ key (ç, ß, €). iOS's hardware keyboard has the same ⌥ layer, and takes these where it refuses a pasted ⌘V.
  static func strokes(_ c: Character) -> [(usage: UInt64, mods: [UInt64])]? {
    if let one = stroke(c) { return [one] }
    let alt: UInt64 = 226
    if let (key, shifted) = option[c], let one = stroke(key) { return [(one.usage, [alt] + (shifted ? [shift] : []))] }
    let parts = String(c).decomposedStringWithCanonicalMapping.unicodeScalars
    guard parts.count == 2, let mark = parts.last, let dead = accents[mark.value], let dead = stroke(dead),
      let letter = stroke(Character(parts.first!))
    else { return nil }
    return [(dead.usage, [alt]), letter]
  }

  /// Combining accents by their dead key: grave, acute, circumflex, tilde, diaeresis.
  static let accents: [UInt32: Character] = [0x300: "`", 0x301: "e", 0x302: "i", 0x303: "n", 0x308: "u"]
  /// ⌥ characters by key, and whether ⇧ is held too.
  static let option: [Character: (Character, Bool)] = [
    "ç": ("c", false), "Ç": ("c", true), "ß": ("s", false), "ø": ("o", false), "Ø": ("o", true), "å": ("a", false),
    "Å": ("a", true), "æ": ("'", false), "Æ": ("'", true), "œ": ("q", false), "Œ": ("q", true), "€": ("2", true),
    "£": ("3", false), "¡": ("1", false), "¿": ("/", true), "–": ("-", false), "—": ("-", true), "“": ("[", false),
    "”": ("[", true), "‘": ("]", false), "’": ("]", true), "…": (";", false), "•": ("8", false), "°": ("8", true),
  ]

  /// Puts `text` on the device's pasteboard, by simctl as Simulator's own pasteboard sync does.
  static func pasteboard(_ udid: String, _ text: String) throws {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/xcrun")
    p.arguments = ["simctl", "pbcopy", udid]
    let pipe = Pipe()
    p.standardInput = pipe
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    try p.run()
    pipe.fileHandleForWriting.write(Data(text.utf8))
    try pipe.fileHandleForWriting.close()
    p.waitUntilExit()
    guard p.terminationStatus == 0 else { throw Failure(words: "Not typed: simctl couldn't set the device's pasteboard for \"\(text)\".") }
  }

  /// A key by name or character, with modifiers: `return`, `cmd+a`, `shift+tab`.
  static func combo(_ combo: String) throws -> (usage: UInt64, mods: [UInt64]) {
    var parts = combo.lowercased().split(separator: "+").map(String.init)
    guard let last = parts.popLast() else { throw Failure(words: "No key given.") }
    var mods = try parts.map { m in
      guard let u = modifiers[m] else { throw Failure(words: "No modifier `\(m)`: cmd, ctrl, alt or shift.") }
      return u
    }
    if let u = named[last] { return (u, mods) }
    guard last.count == 1, let s = stroke(Character(last)) else {
      throw Failure(words: "No key `\(last)`: a character, return, escape, delete, tab, space or an arrow (up, down, left, right).")
    }
    mods += s.mods
    return (s.usage, mods)
  }
}
