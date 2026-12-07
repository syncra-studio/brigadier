// A live view's screen handed to the app itself on macOS (simulator.md "The tab"): the display's IOSurface over Mach
// to the port the app checked in (crates/panel/src/screens.m, whose message this matches), then only a word at each
// frame. The app shows the surface under its page, so no frame is encoded, sent or decoded for it.
import Foundation
import IOSurface

@_silgen_name("bootstrap_look_up")
private func lookUp(_ bootstrap: mach_port_t, _ name: UnsafePointer<CChar>, _ port: UnsafeMutablePointer<mach_port_t>) -> kern_return_t

enum Share {
  /// A send right to the app's screens port `service`.
  static func port(_ service: String) throws -> mach_port_t {
    var bootstrap: mach_port_t = 0
    var port: mach_port_t = 0
    // TASK_BOOTSTRAP_PORT: the session's, which the app checked its name in with.
    guard task_get_special_port(mach_task_self_, 4, &bootstrap) == KERN_SUCCESS else {
      throw Failure(words: "The macOS bootstrap port wasn't found.")
    }
    defer { drop(bootstrap) }
    let found = service.withCString { lookUp(bootstrap, $0, &port) }
    guard found == KERN_SUCCESS else { throw Failure(words: "The app's screens port \(service) wasn't found (\(found)).") }
    return port
  }

  static func drop(_ port: mach_port_t) {
    mach_port_deallocate(mach_task_self_, port)
  }

  /// `device`'s whole `surface` to `port`, or with none that it drew a frame.
  /// Never waits: a frame the app can't take now is one it skips.
  static func send(_ port: mach_port_t, device: String, surface: IOSurface?) -> mach_msg_return_t {
    let (header, body, descriptor) =
      (MemoryLayout<mach_msg_header_t>.size, MemoryLayout<mach_msg_body_t>.size, MemoryLayout<mach_msg_port_descriptor_t>.size)
    let size = header + body + descriptor + 64
    let raw = UnsafeMutableRawPointer.allocate(byteCount: size, alignment: 8)
    defer { raw.deallocate() }
    raw.initializeMemory(as: UInt8.self, repeating: 0, count: size)
    let carried = surface.map { IOSurfaceCreateMachPort($0) } ?? 0
    if surface != nil, carried == 0 { return MACH_SEND_INVALID_RIGHT }
    let h = raw.assumingMemoryBound(to: mach_msg_header_t.self)
    // COPY_SEND (19) to the app's port, complex: it carries a port descriptor, empty for a frame.
    h.pointee.msgh_bits = 19 | 0x8000_0000
    h.pointee.msgh_size = mach_msg_size_t(size)
    h.pointee.msgh_remote_port = port
    h.pointee.msgh_id = surface == nil ? 2 : 1
    (raw + header).assumingMemoryBound(to: mach_msg_body_t.self).pointee.msgh_descriptor_count = 1
    let d = (raw + header + body).assumingMemoryBound(to: mach_msg_port_descriptor_t.self)
    d.pointee.name = carried
    d.pointee.disposition = 17  // MOVE_SEND
    d.pointee.type = 0  // MACH_MSG_PORT_DESCRIPTOR
    let name = Array(device.utf8.prefix(63))
    (raw + header + body + descriptor).copyMemory(from: name, byteCount: name.count)
    // MACH_SEND_MSG | MACH_SEND_TIMEOUT, with no wait.
    let sent = mach_msg(h, 0x1 | 0x10, mach_msg_size_t(size), 0, 0, 0, 0)
    if sent != MACH_MSG_SUCCESS, carried != 0 { drop(carried) }
    return sent
  }
}
