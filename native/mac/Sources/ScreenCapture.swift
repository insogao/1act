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
  private var activeWindowFrame: CGRect = .zero
  private let queue = DispatchQueue(label: "com.1act.screencapture", qos: .userInteractive)
  private var onFrame: (@Sendable (CGImage, CGRect) -> Void)?
  private var lastFrameTime: CFAbsoluteTime = 0

  var currentWindowFrame: CGRect { activeWindowFrame }

  func startStreaming(pid: pid_t, onFrame: @escaping @Sendable (CGImage, CGRect) -> Void) {
    if activePid == pid && stream != nil {
      self.onFrame = onFrame
      return
    }
    stopStreaming()
    self.activePid = pid
    self.onFrame = onFrame

    Task {
      await self.beginSCStream(pid: pid)
    }
  }

  private func beginSCStream(pid: pid_t) async {
    guard CGPreflightScreenCaptureAccess() else { return }
    do {
      let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
      // Pick the largest normal-layer window owned by target pid
      let candidates = content.windows.filter { win in
        win.owningApplication?.processID == pid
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
      self.stream = scStream
    } catch {
      // Gracefully ignore if window cannot be streamed yet
    }
  }

  func stopStreaming() {
    let old = self.stream
    self.stream = nil
    self.activePid = nil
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
  static func captureSingleWindowPng(pid: pid_t, outputPath: String) -> String? {
    if CGPreflightScreenCaptureAccess() {
      let sem = DispatchSemaphore(value: 0)
      var savedPath: String?
      Task {
        defer { sem.signal() }
        do {
          let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
          let candidates = content.windows.filter { win in
            win.owningApplication?.processID == pid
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
      _ = sem.wait(timeout: .now() + 5)
      if let p = savedPath {
        return p
      }
    }

    // Fallback to screencapture CLI
    return fallbackScreencapture(pid: pid, outputPath: outputPath)
  }

  private static func fallbackScreencapture(pid: pid_t, outputPath: String) -> String? {
    var winId: Int?
    if let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] {
      for w in list {
        if (w[kCGWindowLayer as String] as? Int) == 0,
           (w[kCGWindowOwnerPID as String] as? Int) == Int(pid),
           let id = w[kCGWindowNumber as String] as? Int {
          winId = id
          break
        }
      }
    }
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    proc.arguments = winId != nil ? ["-x", "-o", "-l", "\(winId!)", outputPath] : ["-x", outputPath]
    proc.standardOutput = Pipe()
    proc.standardError = Pipe()
    do {
      try proc.run()
      proc.waitUntilExit()
      if proc.terminationStatus == 0 && FileManager.default.fileExists(atPath: outputPath) {
        return outputPath
      }
    } catch {
      return nil
    }
    return nil
  }
}
