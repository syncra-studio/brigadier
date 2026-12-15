import AVFoundation
import Foundation

/// Low-latency native PCM16 audio streamer for live computer browser tabs (AVAudioEngine + AVAudioPlayerNode).
/// Decodes base64 Int16 PCM chunks off the main thread and keeps a tight bounded queue so audio stays synced to video.
final class TabAudio {
    static let shared = TabAudio()

    private let queue = DispatchQueue(label: "sh.brigadier.tab-audio", qos: .userInteractive)
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var format: AVAudioFormat?
    private var sampleRate: Double = 0
    private var channels: AVAudioChannelCount = 0
    private var muted = false
    private var pending = 0
    private var generation = 0
    private let maxPending = 6
    private var configObserver: NSObjectProtocol?
    private var interruptObserver: NSObjectProtocol?

    private init() {
        configObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.queue.async { self?.restartIfNeeded() }
        }
        interruptObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: nil,
            queue: nil
        ) { [weak self] note in
            guard let info = note.userInfo,
                  let raw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
            if type == .ended {
                self?.queue.async { self?.restartIfNeeded() }
            }
        }
    }

    /// Feeds one base64-encoded Int16 little-endian PCM chunk at `sampleRate` Hz and `channels` (1 or 2).
    func feed(b64: String, sampleRate: Int, channels: Int) {
        let rate = Double(max(8000, min(96000, sampleRate)))
        let ch = AVAudioChannelCount(max(1, min(2, channels)))
        queue.async { [weak self] in
            guard let self, !self.muted else { return }
            guard let raw = Data(base64Encoded: b64), raw.count >= Int(ch) * 2 else { return }
            guard self.prepare(rate: rate, channels: ch), let fmt = self.format, let player = self.player else { return }
            // Drop excess queued buffers to keep latency tight if the network stalls and bursts.
            if self.pending >= self.maxPending { return }

            let frames = raw.count / (Int(ch) * 2)
            guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(frames)) else { return }
            buffer.frameLength = AVAudioFrameCount(frames)
            guard let channelData = buffer.floatChannelData else { return }

            raw.withUnsafeBytes { bytes in
                guard let samples = bytes.bindMemory(to: Int16.self).baseAddress else { return }
                let scale: Float = 1.0 / 32768.0
                if ch == 1 {
                    let dst = channelData[0]
                    for i in 0..<frames {
                        dst[i] = Float(Int16(littleEndian: samples[i])) * scale
                    }
                } else {
                    let left = channelData[0]
                    let right = channelData[1]
                    for i in 0..<frames {
                        left[i] = Float(Int16(littleEndian: samples[i * 2])) * scale
                        right[i] = Float(Int16(littleEndian: samples[i * 2 + 1])) * scale
                    }
                }
            }

            let gen = self.generation
            self.pending += 1
            player.scheduleBuffer(buffer) { [weak self] in
                self?.queue.async {
                    guard let self, self.generation == gen else { return }
                    self.pending = max(0, self.pending - 1)
                }
            }
            if !player.isPlaying {
                player.play()
            }
        }
    }

    func setMuted(_ muted: Bool) {
        queue.async { [weak self] in
            guard let self else { return }
            self.muted = muted
            self.engine?.mainMixerNode.outputVolume = muted ? 0.0 : 1.0
            if muted {
                self.player?.stop()
                self.generation += 1
                self.pending = 0
            }
        }
    }

    func stop() {
        queue.async { [weak self] in
            self?.teardown()
        }
    }

    private func prepare(rate: Double, channels ch: AVAudioChannelCount) -> Bool {
        if let engine, engine.isRunning, sampleRate == rate, channels == ch, format != nil, player != nil {
            return true
        }
        teardown()
        do {
            let session = AVAudioSession.sharedInstance()
            if session.category != .playback {
                try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
            }
            try session.setActive(true)

            guard let fmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: ch, interleaved: false) else {
                return false
            }
            let engine = AVAudioEngine()
            let player = AVAudioPlayerNode()
            engine.attach(player)
            engine.connect(player, to: engine.mainMixerNode, format: fmt)
            engine.mainMixerNode.outputVolume = muted ? 0.0 : 1.0
            engine.prepare()
            try engine.start()

            self.engine = engine
            self.player = player
            self.format = fmt
            self.sampleRate = rate
            self.channels = ch
            self.pending = 0
            return true
        } catch {
            teardown()
            return false
        }
    }

    private func restartIfNeeded() {
        guard let engine, !engine.isRunning, sampleRate > 0, channels > 0 else { return }
        _ = prepare(rate: sampleRate, channels: channels)
    }

    private func teardown() {
        generation += 1
        pending = 0
        player?.stop()
        engine?.stop()
        if let player, let engine {
            engine.detach(player)
        }
        player = nil
        engine = nil
        format = nil
        sampleRate = 0
        channels = 0
    }
}
