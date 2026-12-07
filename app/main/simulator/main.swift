// Brigadier Simulator: the daemon's iOS Simulator helper. One JSON request per line on stdin, one
// answer per line on stdout, matched by `id`. It only reaches devices; refs, diffs, settling and
// approval are the daemon's.
import Foundation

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
      frames?.queue.async { if let side { frames?.side = side }; frames?.key = true; frames?.capture() }
    }
    return [:]
  }
  guard let udid = req["udid"] as? String else { throw Failure(words: "No device given.") }
  let device = try Sim.device(udid)
  switch op {
  case "watch":
    guard let id = req["watch"] as? String else { throw Failure(words: "No watch id.") }
    let frames = try Frames(id: id, device: device, side: req["side"] as? Int ?? 0)
    Frames.lock.lock()
    Frames.all[id] = frames
    Frames.lock.unlock()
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
    typealias S = @convention(c) (AnyObject, Selector, UInt64, NSString, UnsafeMutablePointer<NSError?>?) -> Bool
    typealias P = @convention(c) (AnyObject, Selector, NSString, UnsafeMutablePointer<NSError?>?) -> Bool
    let name = "com.apple.UIKit.SimulatorSlowMotionAnimationState" as NSString
    var error: NSError?
    let set = try Private.imp(device, "darwinNotificationSetState:name:error:", as: S.self)(device, NSSelectorFromString("darwinNotificationSetState:name:error:"), req["value"] as? Bool == true ? 1 : 0, name, &error)
    let post = try Private.imp(device, "postDarwinNotification:error:", as: P.self)
    let posted = set && post(device, NSSelectorFromString("postDarwinNotification:error:"), name, &error)
    guard posted else { throw Failure(words: "Slow animations didn't change: \(error?.localizedDescription ?? "no reason given").") }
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
    let hid = try HID.connection(device)
    let strokes = mods.isEmpty && key.count == 1 ? try Keyboard.strokes(key) : [try Keyboard.combo((mods + [name]).joined(separator: "+"))]
    try hid.keys(strokes, wait: false)
    return [:]
  case "elements":
    return try Elements.read(device)
  case "quiet":
    return ["quiet": try Pulse.arm(device)]
  case "touch":
    guard let points = req["points"] as? [[Double]], !points.isEmpty, points.allSatisfy({ $0.count == 2 }) else {
      throw Failure(words: "No points to touch.")
    }
    try HID.connection(device).touch(points, ms: req["ms"] as? Double ?? 60, edge: req["edge"] as? String, screen: Sim.screen(device))
    return [:]
  case "keys":
    // Not waited on: the agent's settle counts the frames they cause (screen.swift Pulse).
    let hid = try HID.connection(device)
    if let text = req["text"] as? String {
      try hid.keys(try Keyboard.strokes(text), wait: false)
    } else if let combo = req["combo"] as? String {
      try hid.keys([try Keyboard.combo(combo)], wait: false)
    } else {
      throw Failure(words: "No keys to send.")
    }
    return [:]
  case "button" where req["name"] as? String == "rotate":
    // A quarter turn to the left each time, as the emulator's Rotate; counted here, so a helper that starts again
    // starts from upright.
    // shortcut: the turn isn't read back from the device, so one made in Simulator.app is missed; read CoreDevice's displayinfo (idb) when that matters.
    let udid = (device.value(forKey: "UDID") as? NSUUID)?.uuidString ?? ""
    Frames.lock.lock()
    let turns = ((Frames.turns[udid] ?? 0) + 1) % 4
    Frames.turns[udid] = turns
    Frames.lock.unlock()
    try HID.purple(device, [1, 3, 2, 4][turns])
    // The views hear the turn now, whether or not the screen redraws.
    Frames.lock.lock()
    let views = Frames.all.values.filter { $0.udid == udid }
    Frames.lock.unlock()
    for f in views { f.queue.async { f.key = true; f.capture() } }
    return [:]
  case "button":
    let number = { (k: String) in req[k] as? NSNumber }
    try HID.connection(device).button(req["name"] as? String ?? "", page: number("page")?.uint64Value, usage: number("usage")?.uint64Value,
      phase: req["phase"] as? String ?? "press", hold: number("hold")?.doubleValue ?? 50)
    return [:]
  default:
    throw Failure(words: "No helper op `\(op)`.")
  }
}

Thread.detachNewThread {
  while let line = readLine() {
    guard let data = line.data(using: .utf8),
      let req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let id = req["id"]
    else { continue }
    let op = req["op"] as? String ?? ""
    if op == "settle" {
      Pulse.settle(req, id)
      continue
    }
    let key = (op == "elements" ? "ax." : "") + (req["udid"] as? String ?? "")
    (op == "quiet" ? DispatchQueue.global(qos: .userInteractive) : queue(key)).async {
      do {
        var body = try handle(req)
        body["ok"] = true
        // A posted call (null id) is never answered.
        if !(id is NSNull) { answer(id, body) }
      } catch let f as Failure {
        if id is NSNull { return FileHandle.standardError.write(Data("\(req["op"] ?? ""): \(f.words)\n".utf8)) }
        answer(id, ["ok": false, "error": f.words])
      } catch {
        answer(id, ["ok": false, "error": "\(error)"])
      }
    }
  }
  // The daemon closed the pipe: it's gone, and so is this.
  exit(0)
}
dispatchMain()
