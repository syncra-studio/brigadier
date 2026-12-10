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

    private final class WeakSimView {
        weak var value: SimView?
        init(_ value: SimView) { self.value = value }
    }

    func register(_ watch: String, view: SimView) {
        guard !watch.isEmpty else { return }
        lock.withLock { views[watch] = WeakSimView(view) }
    }

    func unregister(_ watch: String, view: SimView) {
        guard !watch.isEmpty else { return }
        lock.withLock {
            if views[watch]?.value === view { views[watch] = nil }
        }
    }

    func push(watch: String, codec: String, data: Data, rot: Int, turn: Int) {
        let target = lock.withLock { views[watch]?.value }
        target?.enqueue(codec: codec, data: data, rot: rot, turn: turn)
    }

    func reset(watch: String) {
        let target = lock.withLock { views[watch]?.value }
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
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        displayLayer.frame = bounds
        CATransaction.commit()
        pngView.frame = bounds
    }

    func resetDecoder() {
        decodeQueue.async { [weak self] in
            guard let self else { return }
            self.formatDesc = nil
            self.lastSps = nil
            self.lastPps = nil
            DispatchQueue.main.async {
                self.displayLayer.flushAndRemoveImage()
                self.pngView.image = nil
                self.pngView.isHidden = true
            }
        }
    }

    func enqueue(codec: String, data: Data, rot: Int, turn: Int) {
        let totalTurns = ((rot + turn) % 4 + 4) % 4
        if totalTurns != currentTurns {
            currentTurns = totalTurns
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                let angle = -CGFloat(totalTurns) * (.pi / 2)
                self.displayLayer.setAffineTransform(CGAffineTransform(rotationAngle: angle))
                self.pngView.transform = CGAffineTransform(rotationAngle: angle)
                self.displayLayer.frame = self.bounds
                self.pngView.frame = self.bounds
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

        decodeQueue.async { [weak self] in
            self?.decodeAnnexB(data)
        }
    }

    /// Parses an Annex B H.264 access unit, updates SPS/PPS CMVideoFormatDescription, and enqueues AVCC slices.
    private func decodeAnnexB(_ data: Data) {
        let nals = Self.splitAnnexB(data)
        guard !nals.isEmpty else { return }

        var sps: Data?
        var pps: Data?
        var slices: [Data] = []

        for nal in nals {
            guard let first = nal.first else { continue }
            let nalType = first & 0x1F
            switch nalType {
            case 7: sps = nal
            case 8: pps = nal
            case 1...5: slices.append(nal)
            default: break
            }
        }

        if let sps, let pps, (sps != lastSps || pps != lastPps || formatDesc == nil) {
            if let desc = Self.makeFormatDescription(sps: sps, pps: pps) {
                formatDesc = desc
                lastSps = sps
                lastPps = pps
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
        }

        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.pngView.isHidden = true
            if self.displayLayer.status == .failed {
                self.displayLayer.flush()
                self.requestKeyframeIfNeeded()
                return
            }
            self.displayLayer.enqueue(sampleBuffer)
        }
    }

    private func requestKeyframeIfNeeded() {
        let now = Date().timeIntervalSince1970
        guard now - askedKeyframeAt > 0.5 else { return }
        askedKeyframeAt = now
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
