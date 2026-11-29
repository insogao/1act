import Cocoa
import ScreenCaptureKit
import AVFoundation

/// Independently written from Apple's ScreenCaptureKit / AVAssetWriter documentation.
/// Runs on the RPC queue; sample and writer state is confined to `queue`.
final class ActionWindowRecorder: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
  private var stream: SCStream?
  private var writer: AVAssetWriter?
  private var input: AVAssetWriterInput?
  private let queue = DispatchQueue(label: "com.1act.recording")
  private let firstFrame = DispatchSemaphore(value: 0)
  private var firstAt: Double = 0
  private var frameCount = 0
  private var failure: String?
  private var metadata: [String: Any] = [:]

  func start(windowId: CGWindowID, path: String) throws -> [String: Any] {
    guard CGPreflightScreenCaptureAccess() else { throw err("Screen Recording permission missing; no prompt requested") }
    guard stream == nil else { throw err("Recording already active") }
    let done = DispatchSemaphore(value: 0)
    var startError: Error?
    Task {
      defer { done.signal() }
      do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        guard let window = content.windows.first(where: { $0.windowID == windowId && $0.windowLayer == 0 && $0.isOnScreen }) else { throw self.err("Target window not on screen; refusing restore or fallback") }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let scale = Double(filter.pointPixelScale)
        let cfg = SCStreamConfiguration()
        cfg.width = Int(window.frame.width * scale) / 2 * 2
        cfg.height = Int(window.frame.height * scale) / 2 * 2
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: 30)
        cfg.showsCursor = false
        cfg.capturesAudio = false
        cfg.ignoreShadowsSingleWindow = true
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        cfg.queueDepth = 6
        let w = try AVAssetWriter(outputURL: URL(fileURLWithPath: path), fileType: .mp4)
        let i = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: cfg.width, AVVideoHeightKey: cfg.height, AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 16000000]])
        i.expectsMediaDataInRealTime = true
        guard w.canAdd(i) else { throw self.err("Cannot add H.264 writer input") }
        w.add(i)
        guard w.startWriting() else { throw w.error ?? self.err("Writer start failed") }
        self.writer = w; self.input = i
        self.metadata = ["videoPath": path, "windowId": Int(windowId), "scale": scale, "width": cfg.width, "height": cfg.height, "windowFrame": ["x": Double(window.frame.minX), "y": Double(window.frame.minY), "width": Double(window.frame.width), "height": Double(window.frame.height)]]
        let s = SCStream(filter: filter, configuration: cfg, delegate: self)
        try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: self.queue)
        self.stream = s
        try await s.startCapture()
      } catch { startError = error }
    }
    done.wait()
    if let e = startError { throw e }
    guard firstFrame.wait(timeout: .now() + 10) == .success else {
      _ = try? stop(); throw err("No complete window frame within 10 seconds")
    }
    return queue.sync { metadata.merging(["startedAt": firstAt]) { _, new in new } }
  }
  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen, sample.isValid,
      let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
      attachments.first?[.status] as? Int == SCFrameStatus.complete.rawValue,
      let w = writer, let i = input else { return }
    let pts = CMSampleBufferGetPresentationTimeStamp(sample)
    if firstAt == 0 {
      // SCStream presentation timestamps use the host clock. Account for callback latency.
      let age = CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock())) - CMTimeGetSeconds(pts)
      firstAt = Date().timeIntervalSince1970 * 1000 - age * 1000
      w.startSession(atSourceTime: pts); firstFrame.signal()
    }
    if i.isReadyForMoreMediaData {
      if i.append(sample) { frameCount += 1 } else { failure = w.error?.localizedDescription ?? "append failed" }
    }
  }
  func stream(_ stream: SCStream, didStopWithError error: Error) { queue.async { self.failure = error.localizedDescription } }
  func stop() throws -> [String: Any] {
    guard let s = stream else { throw err("No recording active") }
    let done = DispatchSemaphore(value: 0)
    Task { try? await s.stopCapture(); done.signal() }; done.wait()
    let finish = DispatchSemaphore(value: 0)
    queue.sync { input?.markAsFinished(); writer?.finishWriting { finish.signal() } }
    finish.wait()
    stream = nil
    let result = queue.sync { metadata.merging(["startedAt": firstAt, "frameCount": frameCount, "writerStatus": writer?.status.rawValue ?? -1, "error": failure ?? writer?.error?.localizedDescription ?? ""]) { _, new in new } }
    writer = nil; input = nil
    return result
  }
  private func err(_ message: String) -> NSError { NSError(domain: "1ActRecording", code: 1, userInfo: [NSLocalizedDescriptionKey: message]) }
}
