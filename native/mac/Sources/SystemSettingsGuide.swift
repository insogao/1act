import ApplicationServices
import Cocoa
import CoreGraphics
import CoreImage
import Foundation
import QuartzCore
import ScreenCaptureKit

/// Guided System Settings privacy-permission flow.
///
/// When the user explicitly asks to grant a permission, the wizard card "morphs" into the
/// System Settings window: a click-through overlay plays a replica (snapshot) of the card
/// flying to the Settings window frame with a glowing stroke, layered shadows and a blur
/// cross-fade, then fades away to reveal the real window. A small accessory panel then follows
/// the Settings window and offers a draggable 1Act icon for the privacy list.
///
/// Independent implementation using public AppKit / Core Animation / ScreenCaptureKit APIs.
/// The replica is only ever drawn over the user's explicit permission action; it never stays
/// over the real Settings window after the transition finishes.
@MainActor
final class SystemSettingsGuide {
  enum Pane: String {
    case accessibility
    case screenRecording

    var url: URL? {
      switch self {
      case .accessibility:
        return URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
      case .screenRecording:
        return URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
      }
    }

    var listName: String {
      switch self {
      case .accessibility: return "辅助功能"
      case .screenRecording: return "录屏与系统录音"
      }
    }
  }

  static let settingsBundleIdentifier = "com.apple.systempreferences"

  /// Debug/test hook: `ONEACT_GUIDE_TIME_SCALE=4` slows the transition for frame-by-frame review.
  private static let timeScale: Double = {
    if let raw = ProcessInfo.processInfo.environment["ONEACT_GUIDE_TIME_SCALE"], let v = Double(raw), v > 0 {
      return min(v, 20)
    }
    return 1
  }()

  private(set) var activePane: Pane?
  private var isPreview = false
  private var presentTask: Task<Void, Never>?
  private var overlay: GuideTransitionOverlay?
  private var accessory: GuideAccessoryPanel?
  private var followTimer: Timer?
  private var settingsWindowId: CGWindowID?
  private var lastSettingsFrame: CGRect?

  var onEvent: ((String, [String: Any]) -> Void)?

  /// Opens the given privacy pane and runs the transition from `sourceView`.
  /// Must only be called from an explicit user action (or an explicit preview command).
  func present(pane: Pane, from sourceView: NSView?, preview: Bool = false) {
    dismiss()
    activePane = pane
    isPreview = preview

    let source = Self.captureSource(sourceView)
    if let url = pane.url {
      NSWorkspace.shared.open(url)
    }

    presentTask = Task { [weak self] in
      guard let self else { return }
      guard let target = await Self.waitForSettingsWindow(timeout: 5.0) else {
        if Task.isCancelled { return }
        self.emit("settings_guide_failed", ["reason": "settings_window_not_found"])
        self.activePane = nil
        return
      }
      if Task.isCancelled { return }
      self.settingsWindowId = target.windowId
      self.lastSettingsFrame = target.cgFrame
      let snapshot = await Self.captureWindowImage(windowId: target.windowId)
      if Task.isCancelled { return }

      self.emit("settings_guide_transition_start", [
        "pane": pane.rawValue,
        "settingsWindowId": Int(target.windowId),
        "targetFrameCG": Self.describe(target.cgFrame),
        "hasTargetSnapshot": snapshot != nil,
        "hasSourceSnapshot": source != nil,
      ])

      let targetCocoa = Self.cocoaRect(fromCG: target.cgFrame)
      let overlay = GuideTransitionOverlay(
        sourceFrame: source?.frame ?? Self.defaultSourceFrame(near: targetCocoa),
        sourceImage: source?.image,
        targetFrame: targetCocoa,
        targetImage: snapshot,
        timeScale: Self.timeScale,
        liveTarget: { Self.windowInfo(windowId: target.windowId).map { Self.cocoaRect(fromCG: $0.cgFrame) } }
      )
      self.overlay = overlay
      await overlay.run()
      if Task.isCancelled { return }
      self.overlay = nil

      // The window may have moved during the transition: place the accessory from a fresh read.
      let finalCG = Self.windowInfo(windowId: target.windowId)?.cgFrame ?? target.cgFrame
      self.lastSettingsFrame = finalCG
      self.showAccessory(pane: pane, settingsFrame: Self.cocoaRect(fromCG: finalCG))
      self.emit("settings_guide_transition_end", [
        "pane": pane.rawValue,
        "finalFrameCG": Self.describe(finalCG),
        "landedFrameCocoa": Self.describe(overlay.landedFrame),
        "accessoryFrameCocoa": Self.describe(self.accessory?.frame ?? .zero),
      ])
    }
  }

  func dismiss() {
    presentTask?.cancel()
    presentTask = nil
    overlay?.close()
    overlay = nil
    accessory?.orderOut(nil)
    accessory?.close()
    accessory = nil
    followTimer?.invalidate()
    followTimer = nil
    settingsWindowId = nil
    lastSettingsFrame = nil
    activePane = nil
    isPreview = false
  }

  /// Called by the wizard whenever permission state refreshes.
  func permissionGranted(_ pane: Pane) {
    guard activePane == pane, !isPreview else { return }
    emit("settings_guide_granted", ["pane": pane.rawValue])
    dismiss()
  }

  private func emit(_ name: String, _ data: [String: Any]) {
    onEvent?(name, data)
  }

  // MARK: Accessory panel

  private func showAccessory(pane: Pane, settingsFrame: CGRect) {
    let panel = GuideAccessoryPanel(pane: pane)
    accessory = panel
    panel.position(relativeTo: settingsFrame)
    panel.alphaValue = 0
    panel.orderFrontRegardless()
    NSAnimationContext.runAnimationGroup { ctx in
      ctx.duration = 0.22 * Self.timeScale
      panel.animator().alphaValue = 1
    }

    followTimer?.invalidate()
    followTimer = Timer.scheduledTimer(withTimeInterval: 0.12, repeats: true) { [weak self] _ in
      Task { @MainActor [weak self] in self?.followSettingsWindow() }
    }
  }

  private func followSettingsWindow() {
    guard let wid = settingsWindowId, let panel = accessory else { return }
    guard let info = Self.windowInfo(windowId: wid) else {
      // Settings window closed: nothing left to guide.
      emit("settings_guide_closed", ["reason": "settings_window_closed"])
      dismiss()
      return
    }
    let settingsActive = NSWorkspace.shared.frontmostApplication?.bundleIdentifier == Self.settingsBundleIdentifier
    let ownActive = NSApp.isActive
    if !info.onScreen || (!settingsActive && !ownActive) {
      if panel.isVisible { panel.orderOut(nil) }
      return
    }
    if !panel.isVisible { panel.orderFrontRegardless() }
    if info.cgFrame != lastSettingsFrame {
      lastSettingsFrame = info.cgFrame
      panel.position(relativeTo: Self.cocoaRect(fromCG: info.cgFrame))
    }
  }

  // MARK: Window discovery

  struct SettingsWindow {
    let windowId: CGWindowID
    let cgFrame: CGRect
    let onScreen: Bool
  }

  private static func settingsPid() -> pid_t? {
    NSRunningApplication.runningApplications(withBundleIdentifier: settingsBundleIdentifier).first?.processIdentifier
  }

  static func windowInfo(windowId: CGWindowID) -> SettingsWindow? {
    guard let list = CGWindowListCopyWindowInfo([.optionIncludingWindow], windowId) as? [[String: Any]],
          let w = list.first,
          let boundsDict = w[kCGWindowBounds as String] as? NSDictionary,
          let frame = CGRect(dictionaryRepresentation: boundsDict)
    else { return nil }
    let onScreen = (w[kCGWindowIsOnscreen as String] as? Bool) ?? false
    return SettingsWindow(windowId: windowId, cgFrame: frame, onScreen: onScreen)
  }

  /// Finds the main System Settings window once it is on screen and its frame has settled.
  /// System Settings resizes/moves its window after switching to the requested pane, so an
  /// already-open window can look "stable" at its old frame. Require a minimum wait after the
  /// open request plus ~0.4 s of an unchanged frame before trusting it.
  static func waitForSettingsWindow(timeout: TimeInterval) async -> SettingsWindow? {
    let start = Date()
    let deadline = start.addingTimeInterval(timeout)
    let minimumWait: TimeInterval = 0.45
    var previous: SettingsWindow?
    var stableCount = 0
    while Date() < deadline {
      if Task.isCancelled { return nil }
      if let pid = settingsPid(), let current = mainWindow(pid: pid) {
        if let p = previous, p.windowId == current.windowId, p.cgFrame == current.cgFrame {
          stableCount += 1
          if stableCount >= 6 && Date().timeIntervalSince(start) >= minimumWait {
            // Let the privacy pane render its content before taking the target snapshot.
            try? await Task.sleep(nanoseconds: 180_000_000)
            return mainWindow(pid: pid) ?? current
          }
        } else {
          stableCount = 0
        }
        previous = current
      }
      try? await Task.sleep(nanoseconds: 70_000_000)
    }
    return previous
  }

  private static func mainWindow(pid: pid_t) -> SettingsWindow? {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
      return nil
    }
    var best: SettingsWindow?
    for w in list {
      guard (w[kCGWindowOwnerPID as String] as? pid_t) == pid,
            (w[kCGWindowLayer as String] as? Int) == 0,
            let num = w[kCGWindowNumber as String] as? CGWindowID,
            let boundsDict = w[kCGWindowBounds as String] as? NSDictionary,
            let frame = CGRect(dictionaryRepresentation: boundsDict),
            frame.width >= 300, frame.height >= 200
      else { continue }
      if best == nil || frame.width * frame.height > best!.cgFrame.width * best!.cgFrame.height {
        best = SettingsWindow(windowId: num, cgFrame: frame, onScreen: true)
      }
    }
    return best
  }

  // MARK: Snapshots

  private static func captureSource(_ view: NSView?) -> (image: NSImage, frame: CGRect)? {
    guard let view, let window = view.window, window.isVisible, view.bounds.width > 4 else { return nil }
    guard let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return nil }
    view.cacheDisplay(in: view.bounds, to: rep)
    let image = NSImage(size: view.bounds.size)
    image.addRepresentation(rep)
    let frame = window.convertToScreen(view.convert(view.bounds, to: nil))
    return (image, frame)
  }

  /// Snapshot of the real Settings window (requires Screen Recording). Returns nil otherwise,
  /// in which case the transition lands on a neutral material instead of a fake window.
  /// On macOS 26 the single-window capture of System Settings comes back as the whole window
  /// scaled down inside a transparent margin (the opaque box keeps the window's aspect ratio).
  /// Crop to the opaque box; the result is then stretched over the full window frame.
  private static func captureWindowImage(windowId: CGWindowID) async -> CGImage? {
    guard CGPreflightScreenCaptureAccess() else { return nil }
    do {
      let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
      guard let win = content.windows.first(where: { $0.windowID == windowId }) else { return nil }
      let cfg = SCStreamConfiguration()
      let scale = NSScreen.screens.first(where: { $0.frame.intersects(cocoaRect(fromCG: win.frame)) })?.backingScaleFactor ?? 2
      cfg.width = Int(win.frame.width * scale)
      cfg.height = Int(win.frame.height * scale)
      cfg.showsCursor = false
      cfg.ignoreShadowsSingleWindow = true
      let raw = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: win), configuration: cfg)
      guard let box = WindowStreamCapture.opaqueBounds(raw), box.width > 40, box.height > 40, let cropped = raw.cropping(to: box) else {
        return raw
      }
      return cropped
    } catch {
      return nil
    }
  }

  // MARK: Geometry

  static func describe(_ r: CGRect) -> [Double] {
    [Double(r.minX), Double(r.minY), Double(r.width), Double(r.height)]
  }

  static func cocoaRect(fromCG rect: CGRect) -> CGRect {
    let primaryHeight = NSScreen.screens.first?.frame.height ?? 0
    return CGRect(x: rect.origin.x, y: primaryHeight - rect.origin.y - rect.height, width: rect.width, height: rect.height)
  }

  private static func defaultSourceFrame(near target: CGRect) -> CGRect {
    CGRect(x: target.midX - 120, y: target.minY - 60, width: 240, height: 48)
  }
}

// MARK: - Transition overlay

/// Click-through, non-activating overlay that draws the replica transition.
@MainActor
private final class GuideTransitionOverlay {
  private let window: NSWindow
  private let replica = CALayer()        // carries the layered shadows (not clipped)
  private let ambientShadow = CALayer()
  private let clip = CALayer()           // rounded clip for image content
  private let sourceLayer = CALayer()
  private let targetLayer = CALayer()
  private let stroke = CALayer()         // glowing ring
  private let sourceFrame: CGRect
  private var targetFrame: CGRect
  private let liveTarget: () -> CGRect?
  private let origin: CGPoint
  private(set) var landedFrame: CGRect = .zero
  private let sourceRadius: CGFloat = 10
  private let targetRadius: CGFloat = 16
  private let maxBlur: CGFloat = 14
  private let timeScale: Double

  init(
    sourceFrame: CGRect,
    sourceImage: NSImage?,
    targetFrame: CGRect,
    targetImage: CGImage?,
    timeScale: Double,
    liveTarget: @escaping () -> CGRect?
  ) {
    self.sourceFrame = sourceFrame
    self.targetFrame = targetFrame
    self.liveTarget = liveTarget
    self.timeScale = timeScale

    let screen = NSScreen.screens.max(by: {
      $0.frame.intersection(targetFrame).area < $1.frame.intersection(targetFrame).area
    }) ?? NSScreen.main!
    let frame = screen.frame
    origin = frame.origin

    window = NSWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
    window.isOpaque = false
    window.backgroundColor = .clear
    window.hasShadow = false
    window.ignoresMouseEvents = true
    window.level = .statusBar
    window.isReleasedWhenClosed = false
    window.collectionBehavior = [.canJoinAllSpaces, .transient, .ignoresCycle, .fullScreenAuxiliary]
    window.title = "1Act Settings Guide Transition"

    let root = NSView(frame: NSRect(origin: .zero, size: frame.size))
    root.wantsLayer = true
    root.layerUsesCoreImageFilters = true
    window.contentView = root
    guard let host = root.layer else { return }
    let scale = screen.backingScaleFactor

    ambientShadow.shadowColor = NSColor.black.cgColor
    ambientShadow.shadowOpacity = 0.22
    ambientShadow.shadowRadius = 38
    ambientShadow.shadowOffset = CGSize(width: 0, height: -14)
    host.addSublayer(ambientShadow)

    // Key shadow + accent glow live on the replica container.
    replica.shadowColor = NSColor.black.cgColor
    replica.shadowOpacity = 0.32
    replica.shadowRadius = 10
    replica.shadowOffset = CGSize(width: 0, height: -4)
    host.addSublayer(replica)

    clip.masksToBounds = true
    clip.backgroundColor = NSColor.windowBackgroundColor.cgColor
    replica.addSublayer(clip)

    for layer in [sourceLayer, targetLayer] {
      layer.contentsGravity = .resize
      layer.contentsScale = scale
      layer.masksToBounds = true
      if let blur = CIFilter(name: "CIGaussianBlur") {
        blur.name = "blur"
        blur.setValue(0, forKey: kCIInputRadiusKey)
        layer.filters = [blur]
      }
      clip.addSublayer(layer)
    }
    if let sourceImage {
      sourceLayer.contents = sourceImage.cgImage(forProposedRect: nil, context: nil, hints: nil)
    } else {
      sourceLayer.backgroundColor = NSColor.controlAccentColor.withAlphaComponent(0.18).cgColor
    }
    if let targetImage {
      targetLayer.contents = targetImage
    } else {
      // Without Screen Recording we must not invent a fake Settings UI: land on neutral material.
      targetLayer.backgroundColor = NSColor.windowBackgroundColor.withAlphaComponent(0.92).cgColor
    }

    let accent = NSColor.controlAccentColor
    stroke.borderColor = accent.withAlphaComponent(0.95).cgColor
    stroke.borderWidth = 2
    stroke.shadowColor = accent.cgColor
    stroke.shadowOpacity = 0.9
    stroke.shadowRadius = 12
    stroke.shadowOffset = .zero
    host.addSublayer(stroke)

    apply(progress: 0, fade: 0, alpha: 1)
  }

  func close() {
    window.orderOut(nil)
    window.close()
  }

  /// Runs: spring morph (source → Settings frame), short glow hold, fade out to reveal the real window.
  func run() async {
    window.orderFrontRegardless()
    let morph = 0.78 * timeScale
    let hold = 0.16 * timeScale
    let fadeOut = 0.28 * timeScale
    let start = CACurrentMediaTime()
    var lastPoll = start
    while true {
      if Task.isCancelled { close(); return }
      let now = CACurrentMediaTime()
      let t = now - start
      // Keep landing on the real window even if System Settings is still resizing/moving.
      if now - lastPoll >= 0.04 {
        lastPoll = now
        if let live = liveTarget(), live.width > 0 { targetFrame = live }
      }
      if t >= morph + hold + fadeOut { break }
      let morphT = min(t / morph, 1)
      let p = Self.spring(morphT)
      let fade = Self.smoothstep(0.12, 0.62, CGFloat(morphT))
      let alpha: CGFloat = t > morph + hold ? 1 - CGFloat((t - morph - hold) / fadeOut) : 1
      apply(progress: CGFloat(p), fade: fade, alpha: max(alpha, 0))
      try? await Task.sleep(nanoseconds: 8_000_000)
    }
    close()
  }

  private func apply(progress p: CGFloat, fade: CGFloat, alpha: CGFloat) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    let rect = Self.lerp(sourceFrame, targetFrame, p).offsetBy(dx: -origin.x, dy: -origin.y)
    if p >= 0.999 { landedFrame = rect.offsetBy(dx: origin.x, dy: origin.y) }
    let radius = sourceRadius + (targetRadius - sourceRadius) * min(max(p, 0), 1)

    replica.frame = rect
    replica.cornerRadius = radius
    replica.shadowPath = CGPath(roundedRect: CGRect(origin: .zero, size: rect.size), cornerWidth: radius, cornerHeight: radius, transform: nil)
    ambientShadow.frame = rect
    ambientShadow.shadowPath = replica.shadowPath
    clip.frame = CGRect(origin: .zero, size: rect.size)
    clip.cornerRadius = radius
    sourceLayer.frame = clip.bounds
    targetLayer.frame = clip.bounds
    stroke.frame = rect.insetBy(dx: -1, dy: -1)
    stroke.cornerRadius = radius + 1

    // Blur peaks mid-flight and clears as the replica lands.
    let blur = maxBlur * sin(.pi * min(max(fade, 0), 1))
    sourceLayer.setValue(blur, forKeyPath: "filters.blur.inputRadius")
    targetLayer.setValue(blur, forKeyPath: "filters.blur.inputRadius")
    sourceLayer.opacity = Float(1 - fade)
    targetLayer.opacity = Float(fade)

    // Glow ring brightens on landing, then fades with the replica.
    let landing = Self.smoothstep(0.55, 1.0, p)
    stroke.opacity = Float((0.55 + 0.45 * landing) * alpha)
    stroke.shadowRadius = 8 + 10 * landing
    replica.opacity = Float(alpha)
    ambientShadow.opacity = Float(alpha)
    CATransaction.commit()
  }

  /// Lightly under-damped spring (response ≈ 0.5 s, damping 0.82) sampled over the 0.78 s morph;
  /// normalized time 0…1 → progress 0…~1 (a small overshoot is intentional).
  private static func spring(_ x: Double) -> Double {
    let t = x * 0.78
    let response = 0.5
    let damping = 0.82
    let omega = 2 * Double.pi / response
    let decay = damping * omega
    let wd = omega * sqrt(1 - damping * damping)
    let v = 1 - exp(-decay * t) * (cos(wd * t) + (decay / wd) * sin(wd * t))
    return x >= 1 ? 1 : v
  }

  private static func smoothstep(_ a: CGFloat, _ b: CGFloat, _ x: CGFloat) -> CGFloat {
    let t = min(max((x - a) / (b - a), 0), 1)
    return t * t * (3 - 2 * t)
  }

  private static func lerp(_ a: CGRect, _ b: CGRect, _ t: CGFloat) -> CGRect {
    CGRect(
      x: a.minX + (b.minX - a.minX) * t,
      y: a.minY + (b.minY - a.minY) * t,
      width: a.width + (b.width - a.width) * t,
      height: a.height + (b.height - a.height) * t
    )
  }
}

private extension CGRect {
  var area: CGFloat { isNull ? 0 : width * height }
}

// MARK: - Accessory panel

/// Non-activating panel attached to the right of the System Settings window with a draggable
/// 1Act item. Falls back to the left side, then to the inside of the right edge, if off-screen.
@MainActor
private final class GuideAccessoryPanel: NSPanel {
  private let size = NSSize(width: 250, height: 128)
  private let arrow = NSImageView()
  private var arrowSymbol = ""

  init(pane: SystemSettingsGuide.Pane) {
    super.init(
      contentRect: NSRect(origin: .zero, size: size),
      styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered,
      defer: false
    )
    isOpaque = false
    backgroundColor = .clear
    hasShadow = true
    level = .floating
    isFloatingPanel = true
    hidesOnDeactivate = false
    becomesKeyOnlyIfNeeded = true
    isReleasedWhenClosed = false
    collectionBehavior = [.canJoinAllSpaces, .transient, .fullScreenAuxiliary]
    title = "1Act Settings Guide"

    let effect = NSVisualEffectView(frame: NSRect(origin: .zero, size: size))
    effect.material = .popover
    effect.blendingMode = .behindWindow
    effect.state = .active
    effect.wantsLayer = true
    effect.layer?.cornerRadius = 14
    effect.layer?.masksToBounds = true
    effect.layer?.borderWidth = 1
    effect.layer?.borderColor = NSColor.controlAccentColor.withAlphaComponent(0.55).cgColor
    // Keep text readable over busy content behind the panel.
    effect.layer?.backgroundColor = NSColor.windowBackgroundColor.withAlphaComponent(0.82).cgColor
    contentView = effect

    arrow.contentTintColor = .controlAccentColor
    arrow.translatesAutoresizingMaskIntoConstraints = false
    setArrow("arrow.left")

    let title = NSTextField(wrappingLabelWithString: "把 1Act 拖进「\(pane.listName)」列表")
    title.font = .systemFont(ofSize: 12.5, weight: .semibold)
    title.translatesAutoresizingMaskIntoConstraints = false
    let hint = NSTextField(wrappingLabelWithString: "如已在列表中，直接打开 1Act 右侧的开关即可。")
    hint.font = .systemFont(ofSize: 11)
    hint.textColor = .secondaryLabelColor
    hint.translatesAutoresizingMaskIntoConstraints = false

    let drag = DraggableAppView()
    drag.translatesAutoresizingMaskIntoConstraints = false

    for v in [arrow, title, hint, drag] { effect.addSubview(v) }
    NSLayoutConstraint.activate([
      arrow.leadingAnchor.constraint(equalTo: effect.leadingAnchor, constant: 12),
      arrow.topAnchor.constraint(equalTo: effect.topAnchor, constant: 13),
      arrow.widthAnchor.constraint(equalToConstant: 18),
      title.leadingAnchor.constraint(equalTo: arrow.trailingAnchor, constant: 6),
      title.topAnchor.constraint(equalTo: effect.topAnchor, constant: 12),
      title.trailingAnchor.constraint(equalTo: effect.trailingAnchor, constant: -12),
      hint.leadingAnchor.constraint(equalTo: title.leadingAnchor),
      hint.trailingAnchor.constraint(equalTo: title.trailingAnchor),
      hint.topAnchor.constraint(equalTo: title.bottomAnchor, constant: 3),
      drag.leadingAnchor.constraint(equalTo: effect.leadingAnchor, constant: 12),
      drag.trailingAnchor.constraint(equalTo: effect.trailingAnchor, constant: -12),
      drag.bottomAnchor.constraint(equalTo: effect.bottomAnchor, constant: -10),
      drag.heightAnchor.constraint(equalToConstant: 30),
    ])

  }

  /// Points the arrow at the Settings window and nudges it in that direction.
  private func setArrow(_ symbol: String) {
    guard symbol != arrowSymbol else { return }
    arrowSymbol = symbol
    arrow.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 15, weight: .bold))
    arrow.wantsLayer = true
    arrow.layer?.removeAnimation(forKey: "bounce")
    let bounce = CABasicAnimation(keyPath: "transform.translation.x")
    bounce.fromValue = 0
    bounce.toValue = symbol == "arrow.right" ? 3 : -3
    bounce.duration = 0.55
    bounce.autoreverses = true
    bounce.repeatCount = .infinity
    bounce.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
    arrow.layer?.add(bounce, forKey: "bounce")
  }

  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }

  /// `settings` is the Settings window frame in Cocoa coordinates.
  /// Preferred: just outside the right edge, top-aligned with the app list area.
  func position(relativeTo settings: CGRect) {
    let screen = NSScreen.screens.first(where: { $0.frame.intersects(settings) }) ?? NSScreen.main
    let visible = screen?.visibleFrame ?? settings
    let gap: CGFloat = 12
    var y = settings.maxY - 64 - size.height
    y = min(max(y, visible.minY + 8), visible.maxY - size.height - 8)
    let x: CGFloat
    if settings.maxX + gap + size.width <= visible.maxX - 4 {
      x = settings.maxX + gap
      setArrow("arrow.left")
    } else if settings.minX - gap - size.width >= visible.minX + 4 {
      x = settings.minX - gap - size.width
      setArrow("arrow.right")
    } else {
      x = settings.maxX - size.width - 16
      setArrow("arrow.left")
    }
    setFrameOrigin(CGPoint(x: x, y: y))
  }
}

/// Row with the 1Act icon that can be dragged into the privacy list (provides the app bundle URL).
private final class DraggableAppView: NSView, NSDraggingSource {
  private let icon = NSImageView()
  private let label = NSTextField(labelWithString: "1Act")
  private let handle = NSImageView()
  private let bundleURL = Bundle.main.bundleURL

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    layer?.cornerRadius = 8
    layer?.backgroundColor = NSColor.controlBackgroundColor.withAlphaComponent(0.85).cgColor
    layer?.borderWidth = 1
    layer?.borderColor = NSColor.separatorColor.cgColor

    icon.image = NSWorkspace.shared.icon(forFile: bundleURL.path)
    label.font = .systemFont(ofSize: 12, weight: .medium)
    handle.image = NSImage(systemSymbolName: "line.3.horizontal", accessibilityDescription: "拖动")
    handle.contentTintColor = .tertiaryLabelColor
    for v in [icon, label, handle] {
      v.translatesAutoresizingMaskIntoConstraints = false
      addSubview(v)
    }
    NSLayoutConstraint.activate([
      icon.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8),
      icon.centerYAnchor.constraint(equalTo: centerYAnchor),
      icon.widthAnchor.constraint(equalToConstant: 20),
      icon.heightAnchor.constraint(equalToConstant: 20),
      label.leadingAnchor.constraint(equalTo: icon.trailingAnchor, constant: 8),
      label.centerYAnchor.constraint(equalTo: centerYAnchor),
      handle.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10),
      handle.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
    toolTip = "按住并拖到系统设置的列表中"
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }

  override func mouseDragged(with event: NSEvent) {
    let item = NSDraggingItem(pasteboardWriter: bundleURL as NSURL)
    let image = icon.image ?? NSImage()
    let iconFrame = NSRect(x: icon.frame.minX, y: icon.frame.minY, width: 32, height: 32)
    item.setDraggingFrame(iconFrame, contents: image)
    beginDraggingSession(with: [item], event: event, source: self)
  }

  func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
    context == .outsideApplication ? [.copy, .link, .generic] : []
  }
}
