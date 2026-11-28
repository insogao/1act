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

  /// Bounding box (top-left pixel coordinates) of pixels with alpha > 200.
  static func opaqueBounds(_ image: CGImage) -> CGRect? {
    let w = image.width, h = image.height
    guard let ctx = CGContext(
      data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ), let data = ctx.data else { return nil }
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    let p = data.assumingMemoryBound(to: UInt8.self)
    var minX = w, minY = h, maxX = -1, maxY = -1
    for y in 0..<h {
      let row = y * w * 4
      for x in 0..<w where p[row + x * 4 + 3] > 200 {
        if x < minX { minX = x }
        if x > maxX { maxX = x }
        if y < minY { minY = y }
        if y > maxY { maxY = y }
      }
    }
    guard maxX >= minX, maxY >= minY else { return nil }
    return CGRect(x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1)
  }

  /// Crops a saved window PNG to a sub-rectangle given in screen points (AX coordinates).
  /// The capture draws the window scaled inside a transparent margin, so the window's opaque box
  /// is located first and the sub-rectangle is mapped through it. Returns false if unchanged.
  static func cropPng(atPath path: String, windowFrame: CGRect, to subFrame: CGRect) -> Bool {
    guard windowFrame.width > 0, windowFrame.height > 0,
          let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(src, 0, nil),
          let box = opaqueBounds(image) else { return false }
    // Uniform scale: a window partly off-screen comes back clipped (transparent) on that side, so
    // take the less-clipped dimension and anchor at the top-left of the opaque box.
    let scale = max(box.width / windowFrame.width, box.height / windowFrame.height)
    let sx = scale, sy = scale
    let rel = subFrame.intersection(windowFrame)
    guard !rel.isNull, rel.width > 20, rel.height > 20 else { return false }
    let crop = CGRect(
      x: box.minX + (rel.minX - windowFrame.minX) * sx,
      y: box.minY + (rel.minY - windowFrame.minY) * sy,
      width: rel.width * sx, height: rel.height * sy
    ).integral.intersection(CGRect(x: 0, y: 0, width: image.width, height: image.height))
    guard crop.width > 20, crop.height > 20, let cropped = image.cropping(to: crop) else { return false }
    let rep = NSBitmapImageRep(cgImage: cropped)
    guard let png = rep.representation(using: .png, properties: [:]) else { return false }
    return (try? png.write(to: URL(fileURLWithPath: path))) != nil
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
