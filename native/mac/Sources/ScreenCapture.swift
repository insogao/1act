import Cocoa
import CoreGraphics
import CoreMedia
import Foundation
import ScreenCaptureKit
import VideoToolbox

/// Captures a single macOS app window cleanly in the background (even when occluded!)
/// using ScreenCaptureKit, both for live PiP thumbnail streaming and one-shot PNG screenshots.
final class WindowStreamCapture: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
  private var stream: SCStream?
  private var activePid: pid_t?
  private var activeWindowId: CGWindowID?
  private var generation = UUID()
  private var activeWindowFrame: CGRect = .zero
  private let queue = DispatchQueue(label: "com.1act.screencapture", qos: .userInteractive)
  private var onFrame: (@Sendable (CGImage, CGRect) -> Void)?
  private var lastFrameTime: CFAbsoluteTime = 0

  var currentWindowFrame: CGRect { activeWindowFrame }

  /// Exercise the same capture path as Computer Use while the setup window is visible.
  /// A TCC preflight alone does not prove that ScreenCaptureKit can deliver a frame.
  static func validateAccess(windowId: CGWindowID) async throws {
    guard CGPreflightScreenCaptureAccess() else {
      throw NSError(domain: "OneActCapture", code: 403, userInfo: [NSLocalizedDescriptionKey: "请先在系统设置中允许 1Act 录制屏幕。"])
    }
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    guard let window = content.windows.first(where: { $0.windowID == windowId }) else {
      throw NSError(domain: "OneActCapture", code: 404, userInfo: [NSLocalizedDescriptionKey: "未找到设置窗口，请保持窗口可见并重试。"])
    }
    let configuration = SCStreamConfiguration()
    configuration.width = 16
    configuration.height = 16
    configuration.showsCursor = false
    configuration.capturesAudio = false
    _ = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: configuration)
  }

  func startStreaming(pid: pid_t, windowId: CGWindowID? = nil, onFrame: @escaping @Sendable (CGImage, CGRect) -> Void) {
    guard windowId != nil else { stopStreaming(); return }
    if activePid == pid && activeWindowId == windowId && stream != nil {
      self.onFrame = onFrame
      return
    }
    stopStreaming()
    self.activePid = pid
    self.activeWindowId = windowId
    let token = generation
    self.onFrame = onFrame

    Task {
      await self.beginSCStream(pid: pid, windowId: windowId, token: token)
    }
  }

  private func beginSCStream(pid: pid_t, windowId: CGWindowID?, token: UUID) async {
    guard CGPreflightScreenCaptureAccess() else { return }
    do {
      let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
      // Pick the largest normal-layer window owned by target pid
      let candidates = content.windows.filter { win in
        win.owningApplication?.processID == pid
          && (windowId == nil || win.windowID == windowId)
          && win.windowLayer == 0
          && win.frame.width >= 60
          && win.frame.height >= 60
      }
      guard let target = candidates.max(by: { ($0.frame.width * $0.frame.height) < ($1.frame.width * $1.frame.height) }) else {
        return
      }

      self.activeWindowFrame = target.frame
      let filter = SCContentFilter(desktopIndependentWindow: target)
      let config = SCStreamConfiguration()
      let aspect = target.frame.height / max(target.frame.width, 1)
      let capWidth = min(Int(target.frame.width * 2), 840)
      let capHeight = max(120, Int(Double(capWidth) * Double(aspect)))
      config.width = capWidth
      config.height = capHeight
      config.minimumFrameInterval = CMTime(value: 1, timescale: 15)
      config.showsCursor = false
      config.queueDepth = 3
      config.pixelFormat = kCVPixelFormatType_32BGRA

      let scStream = SCStream(filter: filter, configuration: config, delegate: self)
      try scStream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
      try await scStream.startCapture()
      guard generation == token else {
        try? await scStream.stopCapture()
        return
      }
      self.stream = scStream
    } catch {
      // Gracefully ignore if window cannot be streamed yet
    }
  }

  func stopStreaming() {
    generation = UUID()
    let old = self.stream
    self.stream = nil
    self.activePid = nil
    self.activeWindowId = nil
    self.onFrame = nil
    if let old = old {
      Task {
        try? await old.stopCapture()
      }
    }
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen, sampleBuffer.isValid else { return }
    let now = CFAbsoluteTimeGetCurrent()
    if now - lastFrameTime < 0.055 { return } // ~18fps cap
    lastFrameTime = now

    guard let imageBuffer = sampleBuffer.imageBuffer else { return }
    var cgImage: CGImage?
    let status = VTCreateCGImageFromCVPixelBuffer(imageBuffer, options: nil, imageOut: &cgImage)
    guard status == noErr, let img = cgImage else { return }
    onFrame?(img, activeWindowFrame)
  }

  /// One-shot background window capture using ScreenCaptureKit (works even when window is behind other apps!).
  static func captureSingleWindowPng(pid: pid_t, windowId: CGWindowID? = nil, outputPath: String) -> String? {
    guard windowId != nil else { return nil }
    if CGPreflightScreenCaptureAccess() {
      let sem = DispatchSemaphore(value: 0)
      var savedPath: String?
      Task {
        defer { sem.signal() }
        do {
          let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
          let candidates = content.windows.filter { win in
            win.owningApplication?.processID == pid
              && (windowId == nil || win.windowID == windowId)
              && win.windowLayer == 0
              && win.frame.width >= 40
              && win.frame.height >= 40
          }
          guard let target = candidates.max(by: { ($0.frame.width * $0.frame.height) < ($1.frame.width * $1.frame.height) }) else {
            return
          }
          let filter = SCContentFilter(desktopIndependentWindow: target)
          let cfg = SCStreamConfiguration()
          cfg.width = Int(target.frame.width * 2)
          cfg.height = Int(target.frame.height * 2)
          cfg.showsCursor = false
          let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
          let rep = NSBitmapImageRep(cgImage: image)
          if let png = rep.representation(using: .png, properties: [:]) {
            try png.write(to: URL(fileURLWithPath: outputPath))
            savedPath = outputPath
          }
        } catch {
          savedPath = nil
        }
      }
      _ = sem.wait(timeout: .now() + 15)
      if let p = savedPath {
        return p
      }
    }

    // Never silently capture another window or the entire desktop.
    return nil
  }
}
