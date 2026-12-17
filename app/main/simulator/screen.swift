// A live view's frames: the simulator display's IOSurface, reached as serve-sim does (EvanBacon/serve-sim,
// Apache-2.0: SimulatorKit's framebuffer display port, `registerScreenCallbacks`, the surface's seed), encoded by a
// real-time VideoToolbox H.264 session and written as `ev: frame` lines in Annex B (simulator.md "The tab").
import CoreMedia
import CoreVideo
import Foundation
import IOSurface
import VideoToolbox

@objc protocol FramebufferDescriptor {
  @objc(registerScreenCallbacksWithUUID:callbackQueue:frameCallback:surfacesChangedCallback:propertiesChangedCallback:)
  func registerScreenCallbacks(
    uuid: UUID, callbackQueue: DispatchQueue, frameCallback: @convention(block) @escaping () -> Void,
    surfacesChangedCallback: @convention(block) @escaping () -> Void,
    propertiesChangedCallback: @convention(block) @escaping () -> Void)
}

final class Frames {
  static var all: [String: Frames] = [:]
  /// Each device's quarter turns left from upright that Rotate asked for (main.swift), till the device has it.
  static var asked: [String: (turns: Int, until: DispatchTime)] = [:]
  static let lock = NSLock()

  /// The device's quarter turns left from upright, as backboardd holds it: a turn made in Simulator.app, by an agent or
  /// in an earlier run counts as one made here. Rotate's own counts at once, as the device can take a moment to hear it.
  static func turns(_ device: NSObject) -> Int {
    typealias G = @convention(c) (AnyObject, Selector, UnsafeMutablePointer<UInt64>, NSString, UnsafeMutablePointer<NSError?>?) -> Bool
    let get = "darwinNotificationGetState:name:error:"
    var state: UInt64 = 0
    var error: NSError?
    let read = (try? Private.imp(device, get, as: G.self)(device, NSSelectorFromString(get), &state, "com.apple.backboardd.orientation", &error)) == true
    // UIDeviceOrientation's portrait (or unknown, as a fresh boot has), upside down, landscape left and right; face up or down keeps the last.
    let seen = read ? [0: 0, 1: 0, 3: 1, 2: 2, 4: 3][Int(state)] : nil
    let udid = (device.value(forKey: "UDID") as? NSUUID)?.uuidString ?? ""
    lock.lock()
    defer { lock.unlock() }
    if let ask = asked[udid], seen != ask.turns, DispatchTime.now() < ask.until { return ask.turns }
    asked[udid] = nil
    if let seen { known[udid] = seen }
    return known[udid] ?? 0
  }
  private static var known: [String: Int] = [:]

  let id: String
  let udid: String
  let device: NSObject
  let queue: DispatchQueue
  let descriptors: [NSObject]
  let uuid = UUID()
  /// The screen in pixels: of the display's surfaces, the one this size is the device's own.
  let native: (Int, Int)
  var session: VTCompressionSession?
  /// What the encoder makes: the screen fit to `side`.
  var size = (0, 0)
  /// The longest side its views show, in pixels; 0 is the screen's own. The encoder scales to it, so a PiP
  /// encodes, sends and decodes a fraction of the pixels (D127). Set on the queue.
  var side = 0
  var seed: (IOSurfaceID, UInt32)?
  var key = true
  var count: Int64 = 0
  var generation: UInt64 = 0
  /// The screen's surface, found again when the display says its surfaces changed.
  var current: IOSurface?
  /// serve-sim's idle floor: the surface can appear after registering, and a callback can be missed.
  let idle: DispatchSourceTimer
  /// Whether a view shows frames, H.264; one only shown by the app itself (share.swift) needs none.
  var encode: Bool
  /// The app's screens ports the surface goes to, by name, and the surface each last had.
  var sinks: [String: mach_port_t] = [:]
  var handed: [String: IOSurfaceID] = [:]
  /// The size and turn the app's views last heard, so they hear each change once.
  var told: [Int]?
  /// The turn the last frame carried.
  private var sent: Int?
  private var lastSurface = DispatchTime.now()

  init(id: String, device: NSObject, side: Int, encode: Bool) throws {
    self.id = id
    self.side = side
    self.encode = encode
    self.device = device
    udid = (device.value(forKey: "UDID") as? NSUUID)?.uuidString ?? ""
    queue = DispatchQueue(label: "frames.\(id)", qos: .userInteractive)
    idle = DispatchSource.makeTimerSource(queue: queue)
    let s = Sim.screen(device)
    native = (Int(s.width), Int(s.height))
    descriptors = try Frames.ports(device)
    // Registering is what makes SimulatorKit fill `framebufferSurface` for this client.
    for desc in descriptors {
      let frame: @convention(block) () -> Void = { [weak self] in self?.changed() }
      let surfaces: @convention(block) () -> Void = { [weak self] in
        self?.current = nil
        self?.changed()
      }
      let none: @convention(block) () -> Void = {}
      (desc as AnyObject).registerScreenCallbacks(
        uuid: uuid, callbackQueue: queue, frameCallback: frame, surfacesChangedCallback: surfaces,
        propertiesChangedCallback: none)
    }
    idle.schedule(deadline: .now(), repeating: .milliseconds(200))
    idle.setEventHandler { [weak self] in
      guard let self else { return }
      guard device.value(forKey: "stateString") as? String == "Booted" else {
        self.end(["ev": "deviceDown"])
        return
      }
      guard self.encode || !self.sinks.isEmpty else {
        self.lastSurface = .now()
        return
      }
      self.current = nil
      self.capture()
      if self.current != nil {
        self.lastSurface = .now()
      } else if DispatchTime.now() > self.lastSurface + .seconds(5) {
        self.end(["ev": "ended", "error": "The simulator stopped sharing its screen."])
      }
    }
    idle.resume()
  }

  private func end(_ event: [String: Any]) {
    Frames.lock.lock()
    let owned = Frames.all[id] === self
    if owned { Frames.all[id] = nil }
    Frames.lock.unlock()
    guard owned else { return }
    idle.cancel()
    var event = event
    event["watch"] = id
    emit(event)
    DispatchQueue.global().async { self.stop() }
  }

  /// The display's framebuffer descriptors.
  static func ports(_ device: NSObject) throws -> [NSObject] {
    _ = Sim.kit
    guard let io = device.perform(NSSelectorFromString("io"))?.takeUnretainedValue() as? NSObject else {
      throw Failure(words: "The simulator has no display to read.")
    }
    io.perform(NSSelectorFromString("updateIOPorts"))
    let ports = io.value(forKey: "deviceIOPorts") as? [NSObject] ?? []
    let descriptors: [NSObject] = ports.compactMap { port in
      guard port.responds(to: NSSelectorFromString("portIdentifier")),
        "\(port.perform(NSSelectorFromString("portIdentifier"))?.takeUnretainedValue() ?? "" as NSString)"
          == "com.apple.framebuffer.display",
        let desc = port.perform(NSSelectorFromString("descriptor"))?.takeUnretainedValue() as? NSObject,
        desc.responds(to: NSSelectorFromString("framebufferSurface"))
      else { return nil }
      return desc
    }
    guard !descriptors.isEmpty else { throw Failure(words: "The simulator's display port wasn't found on this Xcode.") }
    return descriptors
  }

  /// On the queue: the app's ports `services` get the screen from now on, the rest no more; refused ones are said.
  func share(_ services: [String], encode: Bool) {
    for (service, port) in sinks where !services.contains(service) {
      Share.drop(port)
      sinks[service] = nil
    }
    for service in services where sinks[service] == nil {
      do {
        sinks[service] = try Share.port(service)
        handed[service] = nil
        told = nil
      } catch let f as Failure {
        emit(["ev": "refused", "watch": id, "service": service, "error": f.words])
      } catch {}
    }
    if encode, !self.encode { key = true }
    self.encode = encode
    capture()
  }

  /// On the queue: each port gets the surface when it's new to it, else a word that it drew; the views hear its size.
  private func hand(_ surface: IOSurface, moved: Bool, turn: Int) {
    let id = IOSurfaceGetID(surface)
    for (service, port) in sinks {
      let whole = handed[service] != id
      guard whole || moved else { continue }
      let sent = Share.send(port, device: udid, surface: whole ? surface : nil)
      if sent != MACH_MSG_SUCCESS, sent != MACH_SEND_TIMED_OUT {
        Share.drop(port)
        (sinks[service], handed[service]) = (nil, nil)
        emit(["ev": "refused", "watch": self.id, "service": service, "error": "macOS couldn't share the simulator screen (\(sent))."])
      } else if whole, sent == MACH_MSG_SUCCESS {
        handed[service] = id
      }
    }
    let shape = [IOSurfaceGetWidth(surface), IOSurfaceGetHeight(surface), turn]
    if !sinks.isEmpty, told != shape {
      told = shape
      emit(["ev": "frame", "watch": self.id, "codec": "native", "w": shape[0], "h": shape[1], "turn": turn])
    }
  }

  func stop() {
    idle.cancel()
    queue.sync {
      for port in sinks.values { Share.drop(port) }
      sinks = [:]
      for desc in descriptors {
        _ = desc.perform(NSSelectorFromString("unregisterScreenCallbacksWithUUID:"), with: uuid)
      }
      if let session { VTCompressionSessionInvalidate(session) }
      session = nil
    }
  }

  /// A callback can come before the surface's seed moves: look again soon after, as serve-sim does, so the last
  /// frame of a motion isn't lost; a newer callback takes over.
  private func changed() {
    generation &+= 1
    if !capture() { recheck(generation, 0) }
  }

  private func recheck(_ g: UInt64, _ attempt: Int) {
    let delays = [1, 1, 2, 4, 8, 16]
    guard attempt < delays.count else { return }
    queue.asyncAfter(deadline: .now() + .milliseconds(delays[attempt])) {
      if self.generation == g, !self.capture() { self.recheck(g, attempt + 1) }
    }
  }

  private func surface() -> IOSurface? {
    let surfaces = descriptors.compactMap {
      $0.perform(NSSelectorFromString("framebufferSurface"))?.takeUnretainedValue()
    }.map { unsafeBitCast($0, to: IOSurface.self) }
    // Xcode 27 can show a larger presentation surface too; the device's own size is the screen.
    return surfaces.first { IOSurfaceGetWidth($0) == native.0 && IOSurfaceGetHeight($0) == native.1 }
      ?? surfaces.max { IOSurfaceGetWidth($0) * IOSurfaceGetHeight($0) < IOSurfaceGetWidth($1) * IOSurfaceGetHeight($1) }
  }

  /// On the queue: the surface encoded if it changed since the last frame, or a key frame was asked for. False
  /// when it hadn't changed.
  @discardableResult func capture() -> Bool {
    guard encode || !sinks.isEmpty else { return true }
    if current == nil { current = surface() }
    guard let surface = current else { return true }
    let stamp = (IOSurfaceGetID(surface), IOSurfaceGetSeed(surface))
    let fresh = sinks.keys.contains { handed[$0] != stamp.0 } || (!sinks.isEmpty && told == nil)
    // The framebuffer stays in the panel's frame when the device turns: the page turns the picture, as
    // Simulator.app turns its window. A turn whose screen doesn't redraw (the home screen) is sent too.
    let turn = Frames.turns(device)
    let turned = turn != sent
    sent = turn
    if let seed, seed == stamp, !key, !fresh, !turned { return false }
    let moved = seed.map { $0 != stamp } ?? true
    seed = stamp
    let w = IOSurfaceGetWidth(surface), h = IOSurfaceGetHeight(surface)
    guard w > 0, h > 0 else { return true }
    hand(surface, moved: moved, turn: turn)
    guard encode else {
      key = false
      return true
    }
    // Never above the screen's own size; even sides, as H.264's colour planes are halves.
    let k = side > 0 ? min(1, Double(side) / Double(max(w, h))) : 1
    let fit = k < 1 ? (Int(Double(w) * k) & ~1, Int(Double(h) * k) & ~1) : (w, h)
    if session == nil || size != fit {
      FileHandle.standardError.write(Data("frames \(id): \(w)x\(h) as \(fit.0)x\(fit.1), the device's \(native.0)x\(native.1)\n".utf8))
      size = fit
      rebuild()
    }
    var buffer: Unmanaged<CVPixelBuffer>?
    guard let session else {
      FileHandle.standardError.write(Data("frames \(id): no encoder for \(w)x\(h)\n".utf8))
      return true
    }
    guard
      CVPixelBufferCreateWithIOSurface(kCFAllocatorDefault, surface, nil, &buffer) == kCVReturnSuccess,
      let pixels = buffer?.takeRetainedValue()
    else { return true }
    // A session smaller than the surface scales it itself (kVTCompressionPropertyKey_PixelTransferProperties).
    let props = key ? [kVTEncodeFrameOptionKey_ForceKeyFrame: kCFBooleanTrue!] as CFDictionary : nil
    key = false
    count += 1
    let (w32, h32) = size
    VTCompressionSessionEncodeFrame(
      session, imageBuffer: pixels, presentationTimeStamp: CMTime(value: count, timescale: 60), duration: .invalid,
      frameProperties: props, infoFlagsOut: nil
    ) { [id] status, _, sample in
      guard status == noErr, let sample, let (data, isKey) = Frames.annexB(sample) else {
        return FileHandle.standardError.write(Data("frames \(id): encode failed \(status)\n".utf8))
      }
      emit(["ev": "frame", "watch": id, "codec": "h264", "key": isKey, "w": w32, "h": h32, "turn": turn, "data": data.base64EncodedString()])
    }
    return true
  }

  private func rebuild() {
    if let session { VTCompressionSessionInvalidate(session) }
    session = nil
    key = true
    var made: VTCompressionSession?
    let spec = [kVTVideoEncoderSpecification_EnableLowLatencyRateControl: kCFBooleanTrue!] as CFDictionary
    for s in [spec, nil] where made == nil {
      VTCompressionSessionCreate(
        allocator: nil, width: Int32(size.0), height: Int32(size.1), codecType: kCMVideoCodecType_H264,
        encoderSpecification: s, imageBufferAttributes: nil, compressedDataAllocator: nil, outputCallback: nil,
        refcon: nil, compressionSessionOut: &made)
    }
    guard let made else { return }
    // serve-sim's numbers: 0.1 bit a pixel at 60 fps, 6–30 Mbps; less starved full motion down to 15 fps.
    let rate = min(max(Int(Double(size.0 * size.1 * 60) * 0.1), 6_000_000), 30_000_000)
    let props: [(CFString, CFTypeRef)] = [
      (kVTCompressionPropertyKey_RealTime, kCFBooleanTrue),
      (kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_High_AutoLevel),
      (kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse),
      (kVTCompressionPropertyKey_AverageBitRate, rate as NSNumber),
      (kVTCompressionPropertyKey_ExpectedFrameRate, 60 as NSNumber),
      (kVTCompressionPropertyKey_MaxKeyFrameInterval, 300 as NSNumber),
    ]
    for (k, v) in props { VTSessionSetProperty(made, key: k, value: v) }
    VTCompressionSessionPrepareToEncodeFrames(made)
    session = made
  }

  /// The sample's NAL units with start codes, the SPS and PPS first on a key frame.
  static func annexB(_ sample: CMSampleBuffer) -> (Data, Bool)? {
    guard let block = CMSampleBufferGetDataBuffer(sample) else { return nil }
    let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]]
    let isKey = attachments?.first?[kCMSampleAttachmentKey_NotSync] == nil
    let start: [UInt8] = [0, 0, 0, 1]
    var out = Data()
    if isKey, let format = CMSampleBufferGetFormatDescription(sample) {
      var n = 0
      _ = CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
        format, parameterSetIndex: 0, parameterSetPointerOut: nil, parameterSetSizeOut: nil,
        parameterSetCountOut: &n, nalUnitHeaderLengthOut: nil)
      for i in 0..<n {
        var p: UnsafePointer<UInt8>?
        var len = 0
        guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
          format, parameterSetIndex: i, parameterSetPointerOut: &p, parameterSetSizeOut: &len,
          parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == noErr, let p
        else { return nil }
        out.append(contentsOf: start)
        out.append(p, count: len)
      }
    }
    var total = 0
    var bytes: UnsafeMutablePointer<Int8>?
    guard CMBlockBufferGetDataPointer(
      block, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &total, dataPointerOut: &bytes) == noErr,
      let bytes
    else { return nil }
    let avcc = Data(bytes: bytes, count: total)
    // VideoToolbox writes AVCC: each NAL unit after its 4-byte big-endian length.
    var at = 0
    while at + 4 <= avcc.count {
      let len = avcc[at..<at + 4].reduce(0) { $0 << 8 | Int($1) }
      guard at + 4 + len <= avcc.count else { return nil }
      out.append(contentsOf: start)
      out.append(avcc[at + 4..<at + 4 + len])
      at += 4 + len
    }
    return (out, isKey)
  }
}

/// An agent action's settle (crates/cli/src/sim/screen.rs): the display's frames counted, never encoded, from
/// the same frame callback as a view's. `quiet` arms a count and answers at once; `settle`, sent once the input
/// went, answers when no frame came for `still` ms (200; 300 for a first one) or at its cap. Neither waits on the
/// device's queue the input goes through.
final class Pulse {
  static var all: [String: Pulse] = [:]
  static var tokens: [String: Pulse] = [:]

  let queue = DispatchQueue(label: "pulse", qos: .userInteractive)
  let uuid = UUID()
  let descriptors: [NSObject]
  var count = 0
  var last = DispatchTime.now()
  var stamp = ""
  /// Each armed count: the frames at its arm, and when.
  var armed: [String: (at: Int, made: DispatchTime)] = [:]
  var cancelled: Set<String> = []
  /// The tokens a `settle` waits on now.
  var waiting: Set<String> = []

  static func arm(_ device: NSObject) throws -> String {
    let udid = (device.value(forKey: "UDID") as? NSUUID)?.uuidString ?? ""
    Frames.lock.lock()
    let had = all[udid]
    Frames.lock.unlock()
    let made = try had ?? Pulse(device)
    Frames.lock.lock()
    let p = all[udid] ?? made
    all[udid] = p
    let token = UUID().uuidString
    tokens[token] = p
    Frames.lock.unlock()
    p.queue.sync {
      let now = DispatchTime.now()
      // One never settled goes after a minute.
      for (t, a) in p.armed where ms(a.made, now) > 60_000 { p.armed[t] = nil }
      // Armed first, so this look takes the picture as it is now.
      p.armed[token] = (p.count, now)
      p.look()
      p.armed[token] = (p.count, now)
    }
    return token
  }

  /// `settle`: answers `id` later with whether the screen changed and whether it went quiet; `cancel` ends a
  /// waiting one at once.
  static func settle(_ req: [String: Any], _ id: Any) {
    let token = req["quiet"] as? String ?? ""
    Frames.lock.lock()
    let p = tokens[token]
    Frames.lock.unlock()
    guard let p else { return answer(id, ["ok": false, "error": "No such quiet."]) }
    if req["cancel"] as? Bool == true {
      // A waiting settle answers cancelled; one never settled (the input failed) goes now.
      p.queue.async {
        guard p.armed[token] != nil else { return }
        if p.waiting.contains(token) { p.cancelled.insert(token); return }
        p.armed[token] = nil
        Frames.lock.lock()
        tokens[token] = nil
        Frames.lock.unlock()
      }
      return answer(id, ["ok": true])
    }
    let cap = UInt64(req["cap"] as? Double ?? 2000)
    let still = UInt64(req["still"] as? Double ?? 200)
    p.queue.async {
      guard let a = p.armed[token] else { return answer(id, ["ok": false, "error": "No such quiet."]) }
      p.look()
      p.waiting.insert(token)
      let (sent, at) = (p.count, DispatchTime.now())
      let timer = DispatchSource.makeTimerSource(queue: p.queue)
      func done(_ body: [String: Any]) {
        timer.cancel()
        p.waiting.remove(token)
        p.armed[token] = nil
        p.cancelled.remove(token)
        Frames.lock.lock()
        tokens[token] = nil
        Frames.lock.unlock()
        answer(id, body.merging(["ok": true, "frames": p.count - a.at]) { x, _ in x })
      }
      // A callback can come before the surface's seed moves: it's looked at every few ms too.
      timer.schedule(deadline: .now(), repeating: .milliseconds(8))
      timer.setEventHandler {
        p.look()
        let now = DispatchTime.now()
        let changed = p.count > a.at
        if p.cancelled.contains(token) { return done(["cancelled": true, "changed": changed]) }
        if p.count == sent ? ms(at, now) >= max(300, still) : ms(p.last, now) >= still { return done(["changed": changed, "quiet": true]) }
        if ms(at, now) >= cap { done(["changed": changed, "quiet": false]) }
      }
      timer.resume()
    }
  }

  private static func ms(_ a: DispatchTime, _ b: DispatchTime) -> UInt64 {
    (b.uptimeNanoseconds &- a.uptimeNanoseconds) / 1_000_000
  }

  private init(_ device: NSObject) throws {
    descriptors = try Frames.ports(device)
    for desc in descriptors {
      let frame: @convention(block) () -> Void = { [weak self] in self?.look() }
      let none: @convention(block) () -> Void = {}
      (desc as AnyObject).registerScreenCallbacks(
        uuid: uuid, callbackQueue: queue, frameCallback: frame, surfacesChangedCallback: frame,
        propertiesChangedCallback: none)
    }
  }

  /// On the queue: a frame is a move of a surface's seed, or another surface, that `moved` the picture. With
  /// nothing armed it isn't looked at: `arm` looks first, so its count starts from the picture then.
  func look() {
    guard !armed.isEmpty else { return }
    let surfaces = descriptors.compactMap { $0.perform(NSSelectorFromString("framebufferSurface"))?.takeUnretainedValue() }
      .map { unsafeBitCast($0, to: IOSurface.self) }
    let s = surfaces.map { "\(IOSurfaceGetID($0)):\(IOSurfaceGetSeed($0))" }.joined(separator: ",")
    guard s != stamp else { return }
    stamp = s
    let big = surfaces.max { IOSurfaceGetWidth($0) * IOSurfaceGetHeight($0) < IOSurfaceGetWidth($1) * IOSurfaceGetHeight($1) }
    if big.map(moved) ?? true {
      count += 1
      last = .now()
    }
  }

  /// The picture on a 100 × 200 grid against the last one. A change in a thin strip, two columns wide (a caret's
  /// blink, a scroll bar's fade) or three rows tall (the keyboard's suggestions, a line of text), isn't a frame,
  /// or a focused field would never go quiet; the read after the settle still shows it.
  private var grid: [UInt32] = []
  private func moved(_ surface: IOSurface) -> Bool {
    let (w, h, row) = (IOSurfaceGetWidth(surface), IOSurfaceGetHeight(surface), IOSurfaceGetBytesPerRow(surface))
    guard IOSurfaceGetBytesPerElement(surface) == 4, w >= 100, h >= 200, IOSurfaceLock(surface, .readOnly, nil) == 0
    else { return true }
    defer { IOSurfaceUnlock(surface, .readOnly, nil) }
    let base = IOSurfaceGetBaseAddress(surface)
    let had = grid.count == 100 * 200 ? grid : []
    grid = (0..<200).flatMap { r in
      (0..<100).map { c in base.load(fromByteOffset: (r * h / 200) * row + (c * w / 100) * 4, as: UInt32.self) }
    }
    guard !had.isEmpty else { return true }
    let changed = grid.indices.filter { grid[$0] != had[$0] }
    guard let first = changed.first, let end = changed.last else { return false }
    let columns = changed.map { $0 % 100 }
    return (columns.max() ?? 0) - (columns.min() ?? 0) > 1 && end / 100 - first / 100 > 2
  }
}
