// A device's Screenshot and Record, from the display's own surface (screen.swift) rather than simctl: a PNG of the
// screen as it is, turned as the device is, and an MP4 by AVAssetWriter on the Mac's H.264 encoder, its first frame
// the screen as Record is pressed. The daemon falls back to simctl where this refuses (control.rs).
import AVFoundation
import CoreImage
import Foundation
import IOSurface

/// The screen's surface among the display's: the one the device's own size, else the largest.
func screenSurface(_ device: NSObject, _ descriptors: [NSObject]) -> IOSurface? {
  let s = Sim.screen(device)
  let surfaces = descriptors.compactMap { $0.perform(NSSelectorFromString("framebufferSurface"))?.takeUnretainedValue() }
    .map { unsafeBitCast($0, to: IOSurface.self) }
  return surfaces.first { IOSurfaceGetWidth($0) == Int(s.width) && IOSurfaceGetHeight($0) == Int(s.height) }
    ?? surfaces.max { IOSurfaceGetWidth($0) * IOSurfaceGetHeight($0) < IOSurfaceGetWidth($1) * IOSurfaceGetHeight($1) }
}

enum Shot {
  static let context = CIContext(options: [.cacheIntermediates: false])

  /// The screen now as a full-size PNG at `path`, turned upright as the device is held.
  static func write(_ device: NSObject, to path: String) throws {
    guard let surface = screenSurface(device, try Frames.ports(device)) else {
      throw Failure(words: "The screen's picture didn't read.")
    }
    let turned: [CGImagePropertyOrientation] = [.up, .left, .down, .right]
    let image = CIImage(ioSurface: surface).oriented(turned[Frames.turns(device) % 4])
    guard let space = image.colorSpace ?? CGColorSpace(name: CGColorSpace.sRGB) else {
      throw Failure(words: "The screen's picture didn't read.")
    }
    try context.writePNGRepresentation(of: image, to: URL(fileURLWithPath: path), format: .RGBA8, colorSpace: space)
  }
}

/// One device's recording: each new picture of its surface appended as it's drawn, timed by the host clock, so a
/// still screen costs nothing and the video's length is the time it ran.
final class Recorder {
  static var all: [String: Recorder] = [:]

  let queue = DispatchQueue(label: "record", qos: .userInitiated)
  let uuid = UUID()
  let device: NSObject
  let descriptors: [NSObject]
  let writer: AVAssetWriter
  let input: AVAssetWriterInput
  let adaptor: AVAssetWriterInputPixelBufferAdaptor
  let start = CMClockGetTime(CMClockGetHostTimeClock())
  let idle: DispatchSourceTimer
  var seed: (IOSurfaceID, UInt32)?
  var last = CMTime.invalid
  /// The last picture appended: appended again as it stops, so a still end lasts till Stop.
  var held: CVPixelBuffer?

  /// `{"op": "record", "udid", "path", "value"}`: true starts one at `path`, answered once its first frame is in;
  /// false stops it, answered once the file is whole (see stop).
  static func handle(_ device: NSObject, _ req: [String: Any]) throws -> [String: Any] {
    let udid = (device.value(forKey: "UDID") as? NSUUID)?.uuidString ?? ""
    guard req["value"] as? Bool == true else { return try stop(udid) }
    guard let path = req["path"] as? String else { throw Failure(words: "No file given.") }
    Frames.lock.lock()
    let busy = all[udid] != nil
    Frames.lock.unlock()
    if busy { throw Failure(words: "This device is already recording.") }
    let r = try Recorder(device, path: path)
    Frames.lock.lock()
    all[udid] = r
    Frames.lock.unlock()
    return [:]
  }

  /// Stops by udid alone, so a device that shut down still keeps what it showed till then.
  static func stop(_ udid: String) throws -> [String: Any] {
    Frames.lock.lock()
    let r = all.removeValue(forKey: udid.uppercased())
    Frames.lock.unlock()
    guard let r else { throw Failure(words: "Nothing is recording on this device.") }
    try r.finish()
    return [:]
  }

  /// Every recording finished whole, as the helper goes.
  static func finishAll() {
    Frames.lock.lock()
    let left = Array(all.values)
    all = [:]
    Frames.lock.unlock()
    for r in left { try? r.finish() }
  }

  private init(_ device: NSObject, path: String) throws {
    self.device = device
    descriptors = try Frames.ports(device)
    let s = Sim.screen(device)
    let (w, h) = (Int(s.width) & ~1, Int(s.height) & ~1)
    guard w > 0, h > 0 else { throw Failure(words: "The simulator has no display to read.") }
    let url = URL(fileURLWithPath: path)
    try? FileManager.default.removeItem(at: url)
    writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
    // The index first, so a thumbnail and a chat's player start before the whole file is read.
    writer.shouldOptimizeForNetworkUse = true
    // Crisp but small: about a bit for each pixel a second, 1.5–3 Mbps, so half a minute of motion stays under a
    // message's 10 MiB; a still screen costs next to nothing.
    let rate = min(max(w * h, 1_500_000), 3_000_000)
    input = AVAssetWriterInput(mediaType: .video, outputSettings: [
      AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: w, AVVideoHeightKey: h,
      AVVideoCompressionPropertiesKey: [
        AVVideoAverageBitRateKey: rate, AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
        AVVideoMaxKeyFrameIntervalDurationKey: 2, AVVideoExpectedSourceFrameRateKey: 60, AVVideoAllowFrameReorderingKey: false,
      ],
    ])
    input.expectsMediaDataInRealTime = true
    // The framebuffer stays upright as the device turns: the player turns it back, a quarter left for each turn.
    input.transform = CGAffineTransform(rotationAngle: -CGFloat(Frames.turns(device)) * .pi / 2)
    adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: nil)
    guard writer.canAdd(input) else { throw Failure(words: "The recording didn't start: no H.264 encoder.") }
    writer.add(input)
    guard writer.startWriting() else {
      throw Failure(words: "The recording didn't start: \(writer.error?.localizedDescription ?? "no reason given").")
    }
    writer.startSession(atSourceTime: .zero)
    idle = DispatchSource.makeTimerSource(queue: queue)
    for desc in descriptors {
      let frame: @convention(block) () -> Void = { [weak self] in self?.look() }
      let none: @convention(block) () -> Void = {}
      (desc as AnyObject).registerScreenCallbacks(
        uuid: uuid, callbackQueue: queue, frameCallback: frame, surfacesChangedCallback: frame,
        propertiesChangedCallback: none)
    }
    // A callback can be missed, or the surface come after registering: looked at again every 100 ms.
    idle.schedule(deadline: .now(), repeating: .milliseconds(100))
    idle.setEventHandler { [weak self] in self?.look() }
    queue.sync { look() }
    idle.resume()
  }

  /// On the queue: the surface appended if it changed since the last frame.
  private func look() {
    guard writer.status == .writing, let surface = screenSurface(device, descriptors) else { return }
    let stamp = (IOSurfaceGetID(surface), IOSurfaceGetSeed(surface))
    if let seed, seed == stamp { return }
    guard input.isReadyForMoreMediaData else { return }
    var buffer: Unmanaged<CVPixelBuffer>?
    guard CVPixelBufferCreateWithIOSurface(kCFAllocatorDefault, surface, nil, &buffer) == kCVReturnSuccess,
      let pixels = buffer?.takeRetainedValue()
    else { return }
    var at = CMTimeSubtract(CMClockGetTime(CMClockGetHostTimeClock()), start)
    if last.isValid, at <= last { at = CMTimeAdd(last, CMTime(value: 1, timescale: 1000)) }
    if !last.isValid { at = .zero }
    if adaptor.append(pixels, withPresentationTime: at) {
      (seed, last, held) = (stamp, at, pixels)
    }
  }

  /// Stops taking frames and writes the file whole, its last frame held to now.
  func finish() throws {
    idle.cancel()
    queue.sync {
      for desc in descriptors {
        _ = desc.perform(NSSelectorFromString("unregisterScreenCallbacksWithUUID:"), with: uuid)
      }
      look()
      let now = CMTimeSubtract(CMClockGetTime(CMClockGetHostTimeClock()), start)
      if let held, last.isValid, now > last, input.isReadyForMoreMediaData, adaptor.append(held, withPresentationTime: now) { last = now }
      input.markAsFinished()
    }
    writer.endSession(atSourceTime: last.isValid ? last : .zero)
    let done = DispatchSemaphore(value: 0)
    writer.finishWriting { done.signal() }
    guard done.wait(timeout: .now() + 30) == .success, writer.status == .completed else {
      writer.cancelWriting()
      throw Failure(words: "The recording didn't save: \(writer.error?.localizedDescription ?? "it took too long").")
    }
  }
}
