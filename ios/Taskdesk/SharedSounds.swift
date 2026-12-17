import AVFoundation
import Foundation

/// Caches shared notification sounds (server/sounds.ts) in the app's Library/Sounds directory as Linear PCM `.caf`
/// files (<= 29 s) so both `UNNotificationSound` (from the notification service extension) and `AudioServices` preview
/// can play them. Main app only (not compiled into TaskdeskNotify).
enum SharedSounds {
    static let maxBytes = 1_000_000

    /// Ensures the shared sound `id` is cached in Library/Sounds and returns its file name.
    static func ensure(_ id: String, api: API) async throws -> String {
        let name = PushSound.sharedFile(id)
        if let dst = PushSound.soundsDir()?.appendingPathComponent(name), FileManager.default.fileExists(atPath: dst.path) {
            return name
        }
        let bytes = try await api.soundBytes(id)
        return try save(id: id, bytes: bytes)
    }

    /// Converts raw uploaded/downloaded audio bytes (MP3, WAV, M4A, OGG) into Library/Sounds/shared_<id>.caf.
    static func save(id: String, bytes: Data) throws -> String {
        guard let dir = PushSound.soundsDir() else { throw NSError(domain: "SharedSounds", code: 1, userInfo: [NSLocalizedDescriptionKey: "Sounds folder unavailable"]) }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let ext = audioExtension(bytes)
        let tmpIn = FileManager.default.temporaryDirectory.appendingPathComponent("td-sound-\(UUID().uuidString).\(ext)")
        try bytes.write(to: tmpIn)
        defer { try? FileManager.default.removeItem(at: tmpIn) }

        let fileName = PushSound.sharedFile(id)
        let dst = dir.appendingPathComponent(fileName)
        let tmpOut = dir.appendingPathComponent(".\(fileName).tmp")
        try? FileManager.default.removeItem(at: tmpOut)

        do {
            try transcodeToCAF(from: tmpIn, to: tmpOut)
            if FileManager.default.fileExists(atPath: dst.path) { try? FileManager.default.removeItem(at: dst) }
            try FileManager.default.moveItem(at: tmpOut, to: dst)
            return fileName
        } catch {
            try? FileManager.default.removeItem(at: tmpOut)
            // Fallback for already-valid PCM WAV files if AVAudioFile conversion fails.
            if ext == "wav" {
                let wavName = "shared_\(id).wav"
                let wavDst = dir.appendingPathComponent(wavName)
                try bytes.write(to: wavDst, options: .atomic)
                return wavName
            }
            throw error
        }
    }

    /// Removes any cached file for `id` and evicts its preview sound ID.
    @MainActor static func remove(_ id: String) {
        PushSound.evictPreview(id)
        guard let dir = PushSound.soundsDir() else { return }
        for f in [PushSound.sharedFile(id), "shared_\(id).wav"] {
            try? FileManager.default.removeItem(at: dir.appendingPathComponent(f))
        }
    }

    /// Detects the container extension from magic bytes (matching server/sounds.ts audioType).
    private static func audioExtension(_ data: Data) -> String {
        guard data.count >= 12 else { return "mp3" }
        let b = [UInt8](data.prefix(12))
        if (b[0] == 0x49 && b[1] == 0x44 && b[2] == 0x33) || (b[0] == 0xff && (b[1] & 0xe0) == 0xe0) { return "mp3" }
        if b[0] == 0x52 && b[1] == 0x49 && b[2] == 0x46 && b[3] == 0x46 && b[8] == 0x57 && b[9] == 0x41 && b[10] == 0x56 && b[11] == 0x45 { return "wav" }
        if b[0] == 0x4f && b[1] == 0x67 && b[2] == 0x67 && b[3] == 0x53 { return "ogg" }
        if b[4] == 0x66 && b[5] == 0x74 && b[6] == 0x79 && b[7] == 0x70 { return "m4a" }
        return "mp3"
    }

    /// Decodes via AVAudioFile and writes 16-bit Linear PCM `.caf` capped at 29 seconds (iOS notification limit is 30 s).
    private static func transcodeToCAF(from srcURL: URL, to dstURL: URL) throws {
        let reader = try AVAudioFile(forReading: srcURL)
        let inFormat = reader.processingFormat
        let sampleRate = inFormat.sampleRate > 0 ? inFormat.sampleRate : 44_100
        let channels = max(1, min(inFormat.channelCount, 2))
        let outSettings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: sampleRate,
            AVNumberOfChannelsKey: channels,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false,
        ]
        guard let outFormat = AVAudioFormat(settings: outSettings),
              let converter = AVAudioConverter(from: inFormat, to: outFormat) else {
            throw NSError(domain: "SharedSounds", code: 2, userInfo: [NSLocalizedDescriptionKey: "Cannot convert audio format"])
        }
        let writer = try AVAudioFile(forWriting: dstURL, settings: outSettings, commonFormat: .pcmFormatInt16, interleaved: true)
        let maxFrames = AVAudioFramePosition(sampleRate * 29.0)
        var written: AVAudioFramePosition = 0
        let chunk: AVAudioFrameCount = 4096
        guard let inBuf = AVAudioPCMBuffer(pcmFormat: inFormat, frameCapacity: chunk),
              let outBuf = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: chunk) else {
            throw NSError(domain: "SharedSounds", code: 3, userInfo: [NSLocalizedDescriptionKey: "Cannot allocate audio buffer"])
        }
        while written < maxFrames && reader.framePosition < reader.length {
            let remaining = AVAudioFrameCount(min(AVAudioFramePosition(chunk), reader.length - reader.framePosition))
            try reader.read(into: inBuf, frameCount: remaining)
            if inBuf.frameLength == 0 { break }
            var consumed = false
            var convErr: NSError?
            let status = converter.convert(to: outBuf, error: &convErr) { _, outStatus in
                if consumed {
                    outStatus.pointee = .noDataNow
                    return nil
                }
                consumed = true
                outStatus.pointee = .haveData
                return inBuf
            }
            if let convErr { throw convErr }
            if status == .error { break }
            if outBuf.frameLength > 0 {
                let allow = AVAudioFrameCount(min(AVAudioFramePosition(outBuf.frameLength), maxFrames - written))
                if allow < outBuf.frameLength { outBuf.frameLength = allow }
                try writer.write(from: outBuf)
                written += AVAudioFramePosition(outBuf.frameLength)
            }
            if status == .endOfStream { break }
        }
    }
}
