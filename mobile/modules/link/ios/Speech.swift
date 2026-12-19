import AVFoundation
import Foundation
import Speech

/// Instant on-device iOS speech-to-text dictation (SFSpeechRecognizer + AVAudioEngine), emitting live interim text
/// and audio loudness levels without a network round-trip to the Mac.
final class SpeechEngine {
    static let shared = SpeechEngine()
    var emit: ((String, [String: Any]) -> Void)?

    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var active = false
    private var lastLevelAt: TimeInterval = 0
    private var kept = ""  // words from segments iOS closed after a pause
    private var last = ""  // the current segment's latest text

    func supported() -> Bool {
        guard let rec = SFSpeechRecognizer(locale: Locale.current) else { return false }
        return rec.isAvailable
    }

    func start() async -> [String: Any] {
        guard let recognizer = SFSpeechRecognizer(locale: Locale.current), recognizer.isAvailable else {
            return ["ok": false, "error": "unavailable"]
        }
        let speechAuth = await withCheckedContinuation { (done: CheckedContinuation<SFSpeechRecognizerAuthorizationStatus, Never>) in
            SFSpeechRecognizer.requestAuthorization { done.resume(returning: $0) }
        }
        guard speechAuth == .authorized else {
            return ["ok": false, "error": "denied"]
        }
        let micAuth = await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
            AVAudioSession.sharedInstance().requestRecordPermission { done.resume(returning: $0) }
        }
        guard micAuth else {
            return ["ok": false, "error": "denied"]
        }

        return await MainActor.run {
            self.stopInternal(notify: false)
            do {
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.playAndRecord, mode: .measurement, options: [.duckOthers, .defaultToSpeaker, .allowBluetooth])
                try session.setActive(true, options: .notifyOthersOnDeactivation)

                let req = SFSpeechAudioBufferRecognitionRequest()
                req.shouldReportPartialResults = true
                if recognizer.supportsOnDeviceRecognition {
                    req.requiresOnDeviceRecognition = true
                }
                self.request = req
                self.kept = ""
                self.last = ""

                let input = self.engine.inputNode
                let format = input.outputFormat(forBus: 0)
                guard format.sampleRate > 0, format.channelCount > 0 else {
                    self.stopInternal(notify: false)
                    return ["ok": false, "error": "No audio input available"]
                }
                input.removeTap(onBus: 0)
                input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
                    req.append(buffer)
                    self?.reportLevel(buffer)
                }

                self.engine.prepare()
                try self.engine.start()
                self.active = true

                self.task = recognizer.recognitionTask(with: req) { [weak self] result, error in
                    DispatchQueue.main.async {
                        guard let self else { return }
                        if let result {
                            self.emit?("speech", [
                                "text": self.heard(result.bestTranscription.formattedString),
                                "final": result.isFinal,
                            ])
                            if result.isFinal {
                                self.stopInternal(notify: false)
                            }
                        } else if let error, self.active {
                            self.stopInternal(notify: false)
                            self.emit?("speech", ["error": error.localizedDescription, "final": true])
                        }
                    }
                }
                return ["ok": true, "onDevice": recognizer.supportsOnDeviceRecognition]
            } catch {
                self.stopInternal(notify: false)
                return ["ok": false, "error": error.localizedDescription]
            }
        }
    }

    func stop() {
        DispatchQueue.main.async {
            guard self.active else { return }
            self.active = false
            self.engine.stop()
            self.engine.inputNode.removeTap(onBus: 0)
            self.request?.endAudio()
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    func cancel() {
        DispatchQueue.main.async {
            self.stopInternal(notify: false)
        }
    }

    private func stopInternal(notify: Bool) {
        active = false
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
        request = nil
        task?.cancel()
        task = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        if notify { emit?("speech", ["final": true]) }
    }

    /// Recent iOS restarts the transcription after a pause, so a shorter text with a new first word starts a
    /// new segment and the old one is kept; a text that repeats the kept words is the full text again.
    private func heard(_ text: String) -> String {
        let firstWord = { (s: String) in s.split(separator: " ").first?.lowercased() }
        if !kept.isEmpty, text.lowercased().hasPrefix(kept.lowercased()) {
            kept = ""
        } else if !text.isEmpty, text.count < last.count, firstWord(text) != firstWord(last) {
            kept = [kept, last].filter { !$0.isEmpty }.joined(separator: " ")
        }
        if !text.isEmpty { last = text }
        return [kept, text].filter { !$0.isEmpty }.joined(separator: " ")
    }

    private func reportLevel(_ buffer: AVAudioPCMBuffer) {
        let now = Date().timeIntervalSince1970
        guard now - lastLevelAt >= 0.08 else { return }
        lastLevelAt = now
        guard let data = buffer.floatChannelData?[0] else { return }
        let count = Int(buffer.frameLength)
        guard count > 0 else { return }
        var sum: Float = 0
        for i in 0..<count { sum += data[i] * data[i] }
        let rms = sqrt(sum / Float(count))
        let db = rms > 0 ? 20 * log10(rms) : -160
        let level = max(0, min(1, Double(db + 50) / 50))
        DispatchQueue.main.async { [weak self] in
            self?.emit?("speech", ["level": level])
        }
    }
}
