import AVFoundation
import CoreMedia
import ExpoModulesCore
import UIKit

/// Hardware-accelerated simulator stream view: decodes zero-B-frame H.264 Annex B access units directly via
/// VideoToolbox into `AVSampleBufferDisplayLayer` (zero-copy to Metal/CoreAnimation), with PNG fallback for
/// non-macOS Android emulators. Frames are routed by watch id through `SimRegistry`.
final class SimRegistry {
    static let shared = SimRegistry()
    private let lock = NSLock()
    private var views: [String: WeakSimView] = [:]
    private struct BufferedFrame {
        let codec: String
        let b64: String
        let rot: Int
        let turn: Int
        let at: TimeInterval
    }
    /// Short-lived buffer for initial IDR/SPS/PPS frames arriving before `<SimView>` mounts.
    private var buffered: [String: [BufferedFrame]] = [:]

    private final class WeakSimView {
        weak var value: SimView?
        init(_ value: SimView) { self.value = value }
    }

    func register(_ watch: String, view: SimView) {
        guard !watch.isEmpty else { return }
        let queued: [BufferedFrame] = lock.withLock {
            views[watch] = WeakSimView(view)
            return buffered.removeValue(forKey: watch) ?? []
        }
        let now = Date().timeIntervalSince1970
        for frame in queued where now - frame.at < 3.0 {
            view.enqueueBase64(codec: frame.codec, b64: frame.b64, rot: frame.rot, turn: frame.turn)
        }
    }

    func unregister(_ watch: String, view: SimView) {
        guard !watch.isEmpty else { return }
        lock.withLock {
            if views[watch]?.value === view { views[watch] = nil }
        }
    }

    func pushBase64(watch: String, codec: String, b64: String, rot: Int, turn: Int) {
        let target: SimView? = lock.withLock {
            if let v = views[watch]?.value { return v }
            var list = buffered[watch] ?? []
            if list.count >= 8 { list.removeFirst(list.count - 7) }
            list.append(BufferedFrame(codec: codec, b64: b64, rot: rot, turn: turn, at: Date().timeIntervalSince1970))
            buffered[watch] = list
            return nil
        }
        target?.enqueueBase64(codec: codec, b64: b64, rot: rot, turn: turn)
    }

    func reset(watch: String) {
        let target = lock.withLock {
            buffered.removeValue(forKey: watch)
            return views[watch]?.value
        }
        target?.resetDecoder()
    }
}

final class SimView: ExpoView {
    let onNeedKeyframe = EventDispatcher()
    var watch = "" {
        willSet { SimRegistry.shared.unregister(watch, view: self) }
        didSet {
            resetDecoder()
            SimRegistry.shared.register(watch, view: self)
        }
    }

    private let displayLayer = AVSampleBufferDisplayLayer()
    private let pngView = UIImageView()
    private let decodeQueue = DispatchQueue(label: "sh.brigadier.sim.decode", qos: .userInteractive)
    private let keyframeLock = NSLock()
    private var formatDesc: CMVideoFormatDescription?
    private var lastSps: Data?
    private var lastPps: Data?
    private var currentTurns = 0
    private var askedKeyframeAt: TimeInterval = 0

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        backgroundColor = .clear
        clipsToBounds = true

        displayLayer.videoGravity = .resizeAspect
        layer.addSublayer(displayLayer)

        pngView.contentMode = .scaleAspectFit
        pngView.isHidden = true
        addSubview(pngView)
    }

    deinit {
        SimRegistry.shared.unregister(watch, view: self)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        applyTransformAndBounds(turns: currentTurns)
    }

    /// Applies rotation via `bounds` + `position`/`center` (never setting `.frame` under a non-identity transform).
    private func applyTransformAndBounds(turns: Int) {
        let angle = -CGFloat(turns) * (.pi / 2)
        let swapped = turns % 2 != 0
        let contentBounds = CGRect(
            x: 0,
            y: 0,
            width: swapped ? bounds.height : bounds.width,
            height: swapped ? bounds.width : bounds.height
        )
        let mid = CGPoint(x: bounds.midX, y: bounds.midY)
        let transform = CGAffineTransform(rotationAngle: angle)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        displayLayer.setAffineTransform(transform)
        displayLayer.bounds = contentBounds
        displayLayer.position = mid
        CATransaction.commit()
        pngView.transform = transform
        pngView.bounds = contentBounds
        pngView.center = mid
    }

    func resetDecoder() {
        decodeQueue.async { [weak self] in
            guard let self else { return }
            self.formatDesc = nil
            self.lastSps = nil
            self.lastPps = nil
            self.currentTurns = 0
            DispatchQueue.main.async {
                self.displayLayer.flushAndRemoveImage()
                self.pngView.image = nil
                self.pngView.isHidden = true
                self.applyTransformAndBounds(turns: 0)
            }
        }
    }

    func enqueueBase64(codec: String, b64: String, rot: Int, turn: Int) {
        decodeQueue.async { [weak self] in
            guard let self, let data = Data(base64Encoded: b64) else { return }
            let totalTurns = ((rot + turn) % 4 + 4) % 4
            if totalTurns != self.currentTurns {
                self.currentTurns = totalTurns
                DispatchQueue.main.async { [weak self] in
                    self?.applyTransformAndBounds(turns: totalTurns)
                }
            }
            if codec == "png" {
                guard let img = UIImage(data: data) else { return }
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    self.pngView.isHidden = false
                    self.pngView.image = img
                }
                return
            }
            self.decodeAnnexB(data)
        }
    }

    /// Parses an Annex B H.264 access unit, updates SPS/PPS CMVideoFormatDescription, and enqueues AVCC slices.
    private func decodeAnnexB(_ data: Data) {
        let nals = Self.splitAnnexB(data)
        guard !nals.isEmpty else { return }

        var spsChanged = false
        var ppsChanged = false
        var isIdr = false
        var slices: [Data] = []

        for nal in nals {
            guard let first = nal.first else { continue }
            let nalType = first & 0x1F
            switch nalType {
            case 7:
                if nal != lastSps { lastSps = nal; spsChanged = true }
            case 8:
                if nal != lastPps { lastPps = nal; ppsChanged = true }
            case 5:
                isIdr = true
                slices.append(nal)
            case 1...4:
                slices.append(nal)
            default: break
            }
        }

        var resetDecoderBefore = false
        if let sps = lastSps, let pps = lastPps, (spsChanged || ppsChanged || formatDesc == nil) {
            if let desc = Self.makeFormatDescription(sps: sps, pps: pps) {
                resetDecoderBefore = formatDesc != nil && (spsChanged || ppsChanged)
                formatDesc = desc
            }
        }

        guard let formatDesc, !slices.isEmpty else {
            requestKeyframeIfNeeded()
            return
        }

        // Convert VCL slice NALs to 4-byte big-endian length-prefixed AVCC buffer.
        var totalSize = 0
        for slice in slices { totalSize += 4 + slice.count }
        var avcc = Data(capacity: totalSize)
        for slice in slices {
            var len = UInt32(slice.count).bigEndian
            withUnsafeBytes(of: &len) { avcc.append(contentsOf: $0) }
            avcc.append(slice)
        }

        var blockBuffer: CMBlockBuffer?
        let status1 = avcc.withUnsafeBytes { raw -> OSStatus in
            guard let base = raw.baseAddress else { return kCMBlockBufferBadLengthParameterErr }
            var buf: CMBlockBuffer?
            let s = CMBlockBufferCreateWithMemoryBlock(
                allocator: kCFAllocatorDefault,
                memoryBlock: nil,
                blockLength: totalSize,
                blockAllocator: kCFAllocatorDefault,
                customBlockSource: nil,
                offsetToData: 0,
                dataLength: totalSize,
                flags: 0,
                blockBufferOut: &buf
            )
            guard s == noErr, let buf else { return s }
            let r = CMBlockBufferReplaceDataBytes(with: base, blockBuffer: buf, offsetIntoDestination: 0, dataLength: totalSize)
            blockBuffer = buf
            return r
        }
        guard status1 == noErr, let blockBuffer else { return }

        var sampleSize = totalSize
        var sampleBuffer: CMSampleBuffer?
        let status2 = CMSampleBufferCreateReady(
            allocator: kCFAllocatorDefault,
            dataBuffer: blockBuffer,
            formatDescription: formatDesc,
            sampleCount: 1,
            sampleTimingEntryCount: 0,
            sampleTimingArray: nil,
            sampleSizeEntryCount: 1,
            sampleSizeArray: &sampleSize,
            sampleBufferOut: &sampleBuffer
        )
        guard status2 == noErr, let sampleBuffer else { return }

        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: true) {
            let dict = unsafeBitCast(CFArrayGetValueAtIndex(attachments, 0), to: CFMutableDictionary.self)
            CFDictionarySetValue(
                dict,
                Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(),
                Unmanaged.passUnretained(kCFBooleanTrue).toOpaque()
            )
            if resetDecoderBefore {
                CFDictionarySetValue(
                    dict,
                    Unmanaged.passUnretained(kCMSampleBufferAttachmentKey_ResetDecoderBeforeDecoding).toOpaque(),
                    Unmanaged.passUnretained(kCFBooleanTrue).toOpaque()
                )
            }
        }

        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.pngView.isHidden = true
            let needsFlush: Bool
            if #available(iOS 17.4, *) {
                needsFlush = self.displayLayer.status == .failed || self.displayLayer.requiresFlushToResumeDecoding
            } else {
                needsFlush = self.displayLayer.status == .failed
            }
            if needsFlush {
                self.displayLayer.flush()
                if !isIdr {
                    self.requestKeyframeIfNeeded()
                    return
                }
            }
            self.displayLayer.enqueue(sampleBuffer)
        }
    }

    private func requestKeyframeIfNeeded() {
        let now = Date().timeIntervalSince1970
        let shouldAsk = keyframeLock.withLock { () -> Bool in
            guard now - askedKeyframeAt > 0.5 else { return false }
            askedKeyframeAt = now
            return true
        }
        guard shouldAsk else { return }
        DispatchQueue.main.async { [weak self] in
            self?.onNeedKeyframe([:])
        }
    }

    private static func makeFormatDescription(sps: Data, pps: Data) -> CMVideoFormatDescription? {
        var desc: CMVideoFormatDescription?
        let status = sps.withUnsafeBytes { spsBuf -> OSStatus in
            pps.withUnsafeBytes { ppsBuf -> OSStatus in
                guard let spsBase = spsBuf.bindMemory(to: UInt8.self).baseAddress,
                      let ppsBase = ppsBuf.bindMemory(to: UInt8.self).baseAddress else { return -1 }
                let pointers: [UnsafePointer<UInt8>] = [spsBase, ppsBase]
                let sizes: [Int] = [sps.count, pps.count]
                return CMVideoFormatDescriptionCreateFromH264ParameterSets(
                    allocator: kCFAllocatorDefault,
                    parameterSetCount: 2,
                    parameterSetPointers: pointers,
                    parameterSetSizes: sizes,
                    nalUnitHeaderLength: 4,
                    formatDescriptionOut: &desc
                )
            }
        }
        return status == noErr ? desc : nil
    }

    private static func splitAnnexB(_ data: Data) -> [Data] {
        let bytes = [UInt8](data)
        let n = bytes.count
        var starts: [(start: Int, prefix: Int)] = []
        var i = 0
        while i + 2 < n {
            if bytes[i] == 0 && bytes[i + 1] == 0 {
                if bytes[i + 2] == 1 {
                    starts.append((i, 3))
                    i += 3
                    continue
                } else if i + 3 < n && bytes[i + 2] == 0 && bytes[i + 3] == 1 {
                    starts.append((i, 4))
                    i += 4
                    continue
                }
            }
            i += 1
        }
        guard !starts.isEmpty else { return [] }
        var out: [Data] = []
        for idx in 0..<starts.count {
            let nalStart = starts[idx].start + starts[idx].prefix
            let nalEnd = idx + 1 < starts.count ? starts[idx + 1].start : n
            if nalEnd > nalStart {
                out.append(Data(bytes[nalStart..<nalEnd]))
            }
        }
        return out
    }
}
