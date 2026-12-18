// Brigadier Simulator: the daemon's iOS Simulator helper. One JSON request per line on stdin, one
// answer per line on stdout, matched by `id`. It only reaches devices; refs, diffs, settling and
// approval are the daemon's.
import AppKit
import Foundation
import IOSurface

let out = NSLock()

func answer(_ id: Any, _ body: [String: Any]) {
  var line = body
  line["id"] = id
  guard let data = try? JSONSerialization.data(withJSONObject: line) else { return }
  out.lock()
  FileHandle.standardOutput.write(data + Data("\n".utf8))
  out.unlock()
}

/// A line of the helper's own: a live view's frame or its end.
func emit(_ body: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: body) else { return }
  out.lock()
  FileHandle.standardOutput.write(data + Data("\n".utf8))
  out.unlock()
}

struct Failure: Error { let words: String }

/// The CoreSimulator versions this helper was checked on; on any other it still tries, and says so.
let checked = ["1174.21"]

/// Per device, calls go one at a time; its element walk has a queue of its own, so a read doesn't
/// wait behind input. A settle's `quiet` and `settle` wait on neither (screen.swift).
var queues: [String: DispatchQueue] = [:]
let queuesLock = NSLock()
func queue(_ udid: String) -> DispatchQueue {
  queuesLock.lock()
  defer { queuesLock.unlock() }
  if let q = queues[udid] { return q }
  let q = DispatchQueue(label: "sim.\(udid)")
  queues[udid] = q
  return q
}

func handle(_ req: [String: Any]) throws -> [String: Any] {
  let op = req["op"] as? String ?? ""
  if op == "version" {
    let version = try Sim.coreSimulatorVersion()
    return ["coreSimulator": version, "checked": checked.contains(version)]
  }
  if op == "unwatch" || op == "keyframe" || op == "size" {
    let id = req["watch"] as? String ?? ""
    Frames.lock.lock()
    let frames = op == "unwatch" ? Frames.all.removeValue(forKey: id) : Frames.all[id]
    Frames.lock.unlock()
    let side = req["side"] as? Int
    if op == "unwatch" { frames?.stop() } else {
      // Another size rebuilds the encoder at the next frame, which is a key frame.
      frames?.queue.async { if let side { frames?.side = side }; frames?.key = true; frames?.told = nil; frames?.capture() }
    }
    return [:]
  }
  // The app's views of a stream, by its screens ports, and whether any view still wants H.264 (share.swift).
  if op == "share" {
    Frames.lock.lock()
    let frames = Frames.all[req["watch"] as? String ?? ""]
    Frames.lock.unlock()
    frames?.queue.async { frames?.share(req["services"] as? [String] ?? [], encode: req["encode"] as? Bool ?? true) }
    return [:]
  }
  guard let udid = req["udid"] as? String else { throw Failure(words: "No device given.") }
  if op == "record", req["value"] as? Bool != true { return try Recorder.stop(udid) }
  let device = try Sim.device(udid)
  switch op {
  case "watch":
    guard let id = req["watch"] as? String else { throw Failure(words: "No watch id.") }
    let encode = req["encode"] as? Bool ?? true
    let frames = try Frames(id: id, device: device, side: req["side"] as? Int ?? 0, encode: encode)
    Frames.lock.lock()
    Frames.all[id] = frames
    Frames.lock.unlock()
    if let services = req["services"] as? [String], !services.isEmpty { frames.queue.async { frames.share(services, encode: encode) } }
    // The HID link takes ~0.5 s to open: opened now, the owner's first touch isn't the slow one.
    DispatchQueue.global().async { _ = try? HID.connection(device) }
    // The screen's own size: the page's physical zoom reads it, as the frames may be smaller.
    return ["w": frames.native.0, "h": frames.native.1]
  // The Device menu's private calls, proven on Xcode 27.2 (simulator.md "Controls"); feature-tested first.
  case "hardwareKeyboard":
    typealias F = @convention(c) (AnyObject, Selector, Bool, UInt8, UnsafeMutablePointer<NSError?>?) -> Bool
    var error: NSError?
    let on = req["value"] as? Bool ?? true
    guard try Private.imp(device, "setHardwareKeyboardEnabled:keyboardType:error:", as: F.self)(device, NSSelectorFromString("setHardwareKeyboardEnabled:keyboardType:error:"), on, 0, &error)
    else { throw Failure(words: "The keyboard didn't change: \(error?.localizedDescription ?? "no reason given").") }
    return [:]
  case "softwareKeyboard":
    // The Eject key, as on an iPad's keyboard: shows or hides the on-screen keyboard while a hardware one is on.
    try HID.connection(device).button("eject")
    return [:]
  case "slowAnimations":
    try darwin(device, "com.apple.UIKit.SimulatorSlowMotionAnimationState", state: req["value"] as? Bool == true ? 1 : 0)
    return [:]
  // Biometrics' names are the daemon's (sim/control/ios.rs); this only posts them.
  case "notify":
    try darwin(device, req["name"] as? String ?? "", state: (req["state"] as? NSNumber)?.uint64Value)
    return [:]
  case "memoryWarning":
    // idb's SimulatorMemoryCommands.swift: every app gets didReceiveMemoryWarning.
    let sel = NSSelectorFromString("simulateMemoryWarning")
    guard device.responds(to: sel) else { throw Failure(words: "This Xcode's simulator has no memory warning.") }
    device.perform(sel)
    return [:]
  case "picture":
    return ["picture": try picture(device)]
  // Screenshot and Record (capture.swift), from the screen's own surface.
  case "screenshot":
    guard let path = req["path"] as? String else { throw Failure(words: "No file given.") }
    try Shot.write(device, to: path)
    return [:]
  case "record":
    return try Recorder.handle(device, req)
  case "fingers":
    guard let paths = req["paths"] as? [[[Double]]], paths.count == 2, paths.joined().allSatisfy({ $0.count == 2 }) else {
      throw Failure(words: "Not sent: two paths, one a finger.")
    }
    let udid = (device.value(forKey: "UDID") as? NSUUID)?.uuidString ?? ""
    try HID.connection(device).fingers(paths[0], paths[1], ms: req["ms"] as? Double ?? 400, since: req["since"] as? Int ?? 0, shown: req["screen"] as? [Double], udid: udid,
      turns: Frames.turns(device), screen: Sim.screen(device))
    return [:]
  case "touches":
    try HID.connection(device).touches(req["points"] as? [[String: Any]] ?? [])
    return [:]
  case "press":
    try HID.connection(device).press(req["phase"] as? String ?? "", x: req["x"] as? Double ?? 0, y: req["y"] as? Double ?? 0, edge: req["edge"] as? String)
    return [:]
  case "key":
    // The owner's key: a character types as itself, a named key with its modifiers as a combo.
    let key = req["key"] as? String ?? ""
    let mods = (req["mods"] as? [String] ?? []).map { $0 == "meta" ? "cmd" : $0 }.filter { $0 != "shift" || key.count > 1 }
    let names = ["Enter": "return", "Escape": "escape", "Backspace": "delete", "Tab": "tab", "ArrowUp": "up",
      "ArrowDown": "down", "ArrowLeft": "left", "ArrowRight": "right", " ": "space"]
    let name = names[key] ?? (key.count == 1 ? key : "")
    guard !name.isEmpty else { return [:] }
    // A key the device's keyboard has no place for does nothing, as on a real one; text comes as `keys`.
    let one = mods.isEmpty && key.count == 1 ? Keyboard.stroke(Character(key)) : nil
    guard let stroke = one ?? (try? Keyboard.combo((mods + [name]).joined(separator: "+"))) else { return [:] }
    try HID.connection(device).keys([stroke], wait: false)
    return [:]
  case "elements":
    return try Elements.read(device)
  case "hit": return try Elements.hit(device, x: req["x"] as? Double ?? 0, y: req["y"] as? Double ?? 0)
  case "front": return try Elements.front(device)
  case "quiet":
    return ["quiet": try Pulse.arm(device)]
  case "touch":
    guard let points = req["points"] as? [[Double]], !points.isEmpty, points.allSatisfy({ $0.count == 2 }) else {
      throw Failure(words: "No points to touch.")
    }
    // A double-tap's taps in one request: the second lands as the first's flush ends, ~80 ms on, as a finger's would.
    for _ in 0..<max(req["taps"] as? Int ?? 1, 1) {
      try HID.connection(device).touch(points, ms: req["ms"] as? Double ?? 60, edge: req["edge"] as? String, shown: req["screen"] as? [Double],
        turns: Frames.turns(device), screen: Sim.screen(device))
    }
    return [:]
  case "keys":
    // Not waited on: the agent's settle counts the frames they cause (screen.swift Pulse).
    let hid = try HID.connection(device)
    if let text = req["text"] as? String {
      try hid.type(text, udid: (device.value(forKey: "UDID") as? NSUUID)?.uuidString ?? "")
    } else if let combo = req["combo"] as? String {
      try hid.keys([try Keyboard.combo(combo)], wait: false)
    } else {
      throw Failure(words: "No keys to send.")
    }
    return [:]
  case "button" where ["rotate", "rotate-left"].contains(req["name"] as? String):
    // A quarter turn right (clockwise, Simulator's ⌘→) or left (⌘←) from where the device is, in quarter turns left.
    let udid = (device.value(forKey: "UDID") as? NSUUID)?.uuidString ?? ""
    let turns = (Frames.turns(device) + (req["name"] as? String == "rotate-left" ? 1 : 3)) % 4
    Frames.lock.lock()
    Frames.asked[udid] = (turns, .now() + .seconds(1))
    Frames.lock.unlock()
    try HID.purple(device, [1, 3, 2, 4][turns])
    // The views hear the turn now, whether or not the screen redraws.
    Frames.lock.lock()
    let views = Frames.all.values.filter { $0.udid == udid }
    Frames.lock.unlock()
    for f in views { f.queue.async { f.key = true; f.capture() } }
    return [:]
  case "button" where req["name"] as? String == "shake":
    // As Simulator's Shake (idb's SimulatorHardwareCommands.swift): apps get motionEnded(.motionShake).
    try darwin(device, "com.apple.UIKit.SimulatorShake")
    return [:]
  case "button":
    let number = { (k: String) in req[k] as? NSNumber }
    try HID.connection(device).button(req["name"] as? String ?? "", page: number("page")?.uint64Value, usage: number("usage")?.uint64Value,
      phase: req["phase"] as? String ?? "press", hold: number("hold")?.doubleValue)
    return [:]
  default:
    throw Failure(words: "No helper op `\(op)`.")
  }
}

/// Posts a darwin notification inside the device, its state set first when given (idb, AppleSimulatorUtils).
func darwin(_ device: NSObject, _ name: String, state: UInt64? = nil) throws {
  typealias S = @convention(c) (AnyObject, Selector, UInt64, NSString, UnsafeMutablePointer<NSError?>?) -> Bool
  typealias P = @convention(c) (AnyObject, Selector, NSString, UnsafeMutablePointer<NSError?>?) -> Bool
  let (set, post) = ("darwinNotificationSetState:name:error:", "postDarwinNotification:error:")
  var error: NSError?
  let stated = try state.map { try Private.imp(device, set, as: S.self)(device, NSSelectorFromString(set), $0, name as NSString, &error) } ?? true
  guard stated, try Private.imp(device, post, as: P.self)(device, NSSelectorFromString(post), name as NSString, &error) else {
    throw Failure(words: "The device didn't take \(name): \(error?.localizedDescription ?? "no reason given").")
  }
}

/// The screen's picture as a hash of a coarse grid, each channel's low bits dropped: fingers.rs's proof that a gesture
/// changed the content, as the Android helper's `picture`.
func picture(_ device: NSObject) throws -> String {
  let surfaces = try Frames.ports(device).compactMap { $0.perform(NSSelectorFromString("framebufferSurface"))?.takeUnretainedValue() }
    .map { unsafeBitCast($0, to: IOSurface.self) }
  guard let s = surfaces.max(by: { IOSurfaceGetWidth($0) * IOSurfaceGetHeight($0) < IOSurfaceGetWidth($1) * IOSurfaceGetHeight($1) }),
    IOSurfaceGetBytesPerElement(s) == 4, IOSurfaceLock(s, .readOnly, nil) == 0
  else { throw Failure(words: "The screen's picture didn't read.") }
  defer { IOSurfaceUnlock(s, .readOnly, nil) }
  let (w, h, row, base) = (IOSurfaceGetWidth(s), IOSurfaceGetHeight(s), IOSurfaceGetBytesPerRow(s), IOSurfaceGetBaseAddress(s))
  var hash: UInt64 = 14_695_981_039_346_656_037
  for r in 0..<100 {
    for c in 0..<50 {
      let px = base.load(fromByteOffset: (r * h / 100) * row + (c * w / 50) * 4, as: UInt32.self) & 0xF0F0_F0F0
      hash = (hash ^ UInt64(px)) &* 1_099_511_628_211
    }
  }
  return String(format: "%016llx", hash)
}

/// Each device's owner's move still waiting on its queue: a newer one takes its place instead of
/// queueing behind it, so a drag never lags; a press, a lift or anything else queues after it
/// (Expo Device Hub's input queue).
final class Move { var req: [String: Any]; init(_ req: [String: Any]) { self.req = req } }
var moves: [String: Move] = [:]
let movesLock = NSLock()

func run(_ req: [String: Any], _ id: Any) {
  var result: [String: Any]
  do {
    result = try handle(req)
    result["ok"] = true
  } catch let f as Failure {
    result = ["ok": false, "error": f.words]
  } catch {
    result = ["ok": false, "error": "\(error)"]
  }
  if !(id is NSNull) { return answer(id, result) }
  if let view = req["view"] as? String, result["ok"] as? Bool == false || req["confirm"] as? Bool == true {
    result["ev"] = "input"
    result["view"] = view
    result["op"] = req["op"]
    emit(result)
  } else if let error = result["error"] {
    FileHandle.standardError.write(Data("\(req["op"] ?? ""): \(error)\n".utf8))
  }
}

let hostQuit = NSWorkspace.shared.notificationCenter.addObserver(
  forName: NSWorkspace.didTerminateApplicationNotification, object: nil, queue: .main
) { notice in
  guard let app = notice.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
    let id = app.bundleIdentifier, ["com.apple.iphonesimulator", "com.apple.dt.Devices"].contains(id)
  else { return }
  emit(["ev": "hostQuit"])
}

Thread.detachNewThread {
  while let line = readLine() {
    guard let data = line.data(using: .utf8),
      var req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let id = req["id"]
    else { continue }
    let op = req["op"] as? String ?? ""
    if op == "settle" {
      Pulse.settle(req, id)
      continue
    }
    // The owner's live input (live.rs), before it queues: an agent's gesture on the queue stops for it.
    if req["owner"] as? Bool == true {
      HID.Owner.mark(req["udid"] as? String ?? "")
    }
    // An agent's gesture takes the owner's count as it arrives, not as it starts after the queue ahead of it.
    if op == "fingers" { req["since"] = HID.Owner.count(req["udid"] as? String ?? "") }
    let udid = req["udid"] as? String ?? ""
    let move = op == "press" && req["phase"] as? String == "move" && id is NSNull && req["confirm"] as? Bool != true
    movesLock.lock()
    if move, let waiting = moves[udid] {
      waiting.req = req
      movesLock.unlock()
      continue
    }
    let m = move ? Move(req) : nil
    moves[udid] = m
    movesLock.unlock()
    if let m {
      queue(udid).async {
        movesLock.lock()
        if moves[udid] === m { moves[udid] = nil }
        let req = m.req
        movesLock.unlock()
        run(req, id)
      }
      continue
    }
    let key = (op == "elements" ? "ax." : "") + udid
    (op == "quiet" ? DispatchQueue.global(qos: .userInteractive) : queue(key)).async { run(req, id) }
  }
  // The daemon closed the pipe: it's gone, and so is this, its recordings saved whole first.
  Recorder.finishAll()
  exit(0)
}
dispatchMain()
