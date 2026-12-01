import Cocoa
import ImageIO
import QuartzCore

/// Native `PIPStackController` & `PIPStackWindow` for 1Act:
/// - Non-activating borderless floating NSPanel (styleMask: .nonactivatingPanel | .borderless)
/// - Multi-card stack (up to 5 presentations: Browser Use cards + Computer Use live streams)
/// - Default maxDisplaySize = 200 pt (clamped [100, 400] pt, persisted in UserDefaults)
/// - 4 invisible 14x14 pt corner resize handles with genuine macOS diagonal resize cursors
/// - Drag anywhere (> 4.0 pt threshold) to reposition stack
/// - Click background card -> promotes to front of stack (no AI pause)
/// - Click lead card (or top-right Focus button) -> focuses underlying Chrome tab / IAB / macOS app window (AI KEEPS OPERATING!)
/// - Hover-only top-right buttons (Focus + Hide `✕` with native NSMenu) and bottom-left frosted target badge pill ("Chrome · <title>" / "App · <title>")
/// - Computer Use completion effect: 0.17 dark scrim (0.35s) -> app icon (1.0s) -> white checkmark -> 30s auto-expire
final class PIPStackCard {
  let presentationId: String
  var mode: String // "chrome" | "iab" | "browser" | "app"
  var title: String
  var pid: pid_t?
  var windowId: CGWindowID?
  var appIcon: NSImage?
  var aspectRatio: CGFloat = 16.0 / 10.0
  var takeoverMessage: String?
  var completed: Bool = false
  var expireWorkItem: DispatchWorkItem?
  /// True until the card has been laid out once, so it can "land" on top of the stack.
  var needsEntrance = true

  let containerLayer = CALayer()
  let imageLayer = CALayer()
  let cursorLayer = CAShapeLayer()
  let cursorGlowLayer = CAShapeLayer()
  let scrimLayer = CALayer()
  /// Darkens cards that are folded under the lead card so the stack reads as depth.
  let depthDimLayer = CALayer()
  let completionIconLayer = CALayer()
  let checkmarkLayer = CAShapeLayer()
  let completionBadgeLayer = CAShapeLayer()

  var lastNormCursor: CGPoint?

  var badgeText: String {
    let prefix: String
    switch mode.lowercased() {
    case "chrome":
      prefix = "Chrome"
    case "iab":
      prefix = "IAB"
    case "app":
      prefix = "App"
    default:
      prefix = "Browser"
    }
    let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    if cleanTitle.isEmpty || cleanTitle.caseInsensitiveCompare(prefix) == .orderedSame {
      return prefix
    }
    return "\(prefix) · \(cleanTitle)"
  }

  init(presentationId: String, mode: String, title: String, pid: pid_t? = nil, appIcon: NSImage? = nil) {
    self.presentationId = presentationId
    self.mode = mode
    self.title = title
    self.pid = pid
    self.appIcon = appIcon
    setupLayers()
  }

  private func setupLayers() {
    containerLayer.cornerRadius = 12
    containerLayer.masksToBounds = true
    containerLayer.backgroundColor = NSColor(calibratedWhite: 0.10, alpha: 0.96).cgColor
    containerLayer.borderWidth = 1.0
    containerLayer.borderColor = NSColor(calibratedWhite: 1.0, alpha: 0.18).cgColor
    containerLayer.shadowColor = NSColor.black.cgColor
    containerLayer.shadowOpacity = 0.42
    containerLayer.shadowRadius = 12
    containerLayer.shadowOffset = CGSize(width: 0, height: -4)

    imageLayer.contentsGravity = .resize
    imageLayer.masksToBounds = true
    containerLayer.addSublayer(imageLayer)

    depthDimLayer.backgroundColor = NSColor.black.cgColor
    depthDimLayer.opacity = 0
    containerLayer.addSublayer(depthDimLayer)

    // Glowing simulated cursor rendered cleanly inside the card
    cursorGlowLayer.path = CGPath(ellipseIn: CGRect(x: -10, y: -10, width: 20, height: 20), transform: nil)
    cursorGlowLayer.fillColor = NSColor(calibratedRed: 0.2, green: 0.61, blue: 1.0, alpha: 0.26).cgColor
    cursorGlowLayer.opacity = 0
    containerLayer.addSublayer(cursorGlowLayer)

    let ptr = CGMutablePath()
    ptr.move(to: CGPoint(x: 0, y: 0))
    ptr.addLine(to: CGPoint(x: 0, y: -14))
    ptr.addLine(to: CGPoint(x: 3.6, y: -10.8))
    ptr.addLine(to: CGPoint(x: 6.2, y: -16.0))
    ptr.addLine(to: CGPoint(x: 8.4, y: -15.0))
    ptr.addLine(to: CGPoint(x: 5.8, y: -9.8))
    ptr.addLine(to: CGPoint(x: 10.4, y: -9.8))
    ptr.closeSubpath()
    cursorLayer.path = ptr
    cursorLayer.fillColor = NSColor(calibratedRed: 0.12, green: 0.56, blue: 1.0, alpha: 1.0).cgColor
    cursorLayer.strokeColor = NSColor.white.cgColor
    cursorLayer.lineWidth = 1.3
    cursorLayer.lineJoin = .round
    cursorLayer.opacity = 0
    containerLayer.addSublayer(cursorLayer)

    // Completion effect scrim & badge
    scrimLayer.backgroundColor = NSColor.black.cgColor
    scrimLayer.opacity = 0
    containerLayer.addSublayer(scrimLayer)

    completionIconLayer.contentsGravity = .resizeAspect
    completionIconLayer.opacity = 0
    containerLayer.addSublayer(completionIconLayer)

    completionBadgeLayer.path = CGPath(ellipseIn: CGRect(x: -12, y: -12, width: 24, height: 24), transform: nil)
    completionBadgeLayer.fillColor = NSColor.systemGreen.cgColor
    completionBadgeLayer.opacity = 0
    containerLayer.addSublayer(completionBadgeLayer)
    let check = CGMutablePath()
    check.move(to: CGPoint(x: -5, y: 0))
    check.addLine(to: CGPoint(x: -1, y: -4))
    check.addLine(to: CGPoint(x: 6, y: 5))
    checkmarkLayer.path = check
    checkmarkLayer.strokeColor = NSColor.white.cgColor
    checkmarkLayer.fillColor = NSColor.clear.cgColor
    checkmarkLayer.lineWidth = 2.2
    checkmarkLayer.lineCap = .round
    checkmarkLayer.lineJoin = .round
    checkmarkLayer.opacity = 0
    containerLayer.addSublayer(checkmarkLayer)
  }

  func layoutSublayers(size: CGSize) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    imageLayer.frame = CGRect(origin: .zero, size: size)
    depthDimLayer.frame = CGRect(origin: .zero, size: size)
    scrimLayer.frame = CGRect(origin: .zero, size: size)
    completionIconLayer.frame = CGRect(x: (size.width - 42) / 2, y: (size.height - 42) / 2, width: 42, height: 42)
    let badgePoint = CGPoint(x: size.width / 2 + 21, y: size.height / 2 - 17)
    completionBadgeLayer.position = badgePoint
    checkmarkLayer.position = badgePoint
    if let norm = lastNormCursor {
      let pt = CGPoint(x: norm.x * size.width, y: (1.0 - norm.y) * size.height)
      cursorLayer.position = pt
      cursorGlowLayer.position = pt
    }
    CATransaction.commit()
  }

  func updateImage(_ cgImage: CGImage) {
    if cgImage.width > 0 && cgImage.height > 0 {
      let ar = CGFloat(cgImage.width) / CGFloat(cgImage.height)
      aspectRatio = max(0.75, min(2.2, ar))
    }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    imageLayer.contents = cgImage
    CATransaction.commit()
  }

  func animateCursor(nx: Double, ny: Double, click: Bool) {
    let clamped = CGPoint(x: max(0, min(1, nx)), y: max(0, min(1, ny)))
    let size = containerLayer.bounds.size
    guard size.width > 1 && size.height > 1 else {
      lastNormCursor = clamped
      return
    }
    let startPt = lastNormCursor.map { CGPoint(x: $0.x * size.width, y: (1.0 - $0.y) * size.height) }
      ?? CGPoint(x: size.width * 0.5, y: size.height * 0.5)
    let endPt = CGPoint(x: clamped.x * size.width, y: (1.0 - clamped.y) * size.height)
    lastNormCursor = clamped

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    cursorLayer.opacity = 1
    cursorGlowLayer.opacity = 1
    CATransaction.commit()

    let anim = CABasicAnimation(keyPath: "position")
    anim.fromValue = NSValue(point: startPt)
    anim.toValue = NSValue(point: endPt)
    anim.duration = 0.22
    anim.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
    cursorLayer.add(anim, forKey: "glide")
    cursorGlowLayer.add(anim, forKey: "glide")
    cursorLayer.position = endPt
    cursorGlowLayer.position = endPt

    if click {
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.18) { [weak self] in
        let bounce = CAKeyframeAnimation(keyPath: "transform.scale")
        bounce.values = [1.0, 0.78, 1.0]
        bounce.duration = 0.16
        self?.cursorLayer.add(bounce, forKey: "click")
      }
    }
  }

  func showCompletionEffect(onExpire: @escaping () -> Void) {
    completed = true
    completionBadgeLayer.opacity = 1
    expireWorkItem?.cancel()

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    cursorLayer.opacity = 0
    cursorGlowLayer.opacity = 0
    CATransaction.commit()

    // Completion effect: 0.17 scrim fade (0.35s) -> icon (1.0s) -> white checkmark -> short auto-expire
    let scrimAnim = CABasicAnimation(keyPath: "opacity")
    scrimAnim.fromValue = 0.0
    scrimAnim.toValue = 0.17
    scrimAnim.duration = 0.35
    scrimAnim.timingFunction = CAMediaTimingFunction(name: .easeOut)
    scrimLayer.add(scrimAnim, forKey: "completion-scrim-fade")
    scrimLayer.opacity = 0.17

    if let icon = appIcon, let cg = icon.cgImage(forProposedRect: nil, context: nil, hints: nil) {
      completionIconLayer.contents = cg
      let iconFade = CABasicAnimation(keyPath: "opacity")
      iconFade.fromValue = 0.0
      iconFade.toValue = 1.0
      iconFade.duration = 0.35
      completionIconLayer.add(iconFade, forKey: "completion-icon-fade")
      completionIconLayer.opacity = 1.0

      DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [weak self] in
        guard let self = self, self.completed else { return }
        self.completionIconLayer.opacity = 1.0
        self.checkmarkLayer.opacity = 1.0
      }
    } else {
      checkmarkLayer.opacity = 1.0
    }

    let expire = DispatchWorkItem {
      onExpire()
    }
    expireWorkItem = expire
    DispatchQueue.main.asyncAfter(deadline: .now() + PIPStackController.completionLingerSeconds, execute: expire)
  }
}

/// First-click-responsive circular translucent SF Symbol button for the PiP hover bar.
private final class PIPHoverButton: NSButton {
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
    return true
  }

  init(symbolName: String, tooltipText: String, target: AnyObject?, action: Selector?) {
    super.init(frame: NSRect(x: 0, y: 0, width: 22, height: 22))
    self.isBordered = false
    self.title = ""
    self.toolTip = tooltipText
    self.target = target
    self.action = action
    self.wantsLayer = true
    self.focusRingType = .none
    self.imagePosition = .imageOnly
    self.imageScaling = .scaleProportionallyDown

    if let sym = NSImage(systemSymbolName: symbolName, accessibilityDescription: tooltipText) {
      let cfg = NSImage.SymbolConfiguration(pointSize: 10.5, weight: .semibold)
      self.image = sym.withSymbolConfiguration(cfg) ?? sym
    }
    self.contentTintColor = .white

    layer?.backgroundColor = NSColor(calibratedWhite: 0.10, alpha: 0.82).cgColor
    layer?.cornerRadius = 11.0
    layer?.borderWidth = 0.75
    layer?.borderColor = NSColor(calibratedWhite: 1.0, alpha: 0.24).cgColor
    layer?.zPosition = 960
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }
}

/// Click-through frosted dark target badge pill shown at bottom-left on hover ("Chrome · <title>" / "App · <title>").
private final class PIPTargetBadgeView: NSView {
  private let blurView = NSVisualEffectView()
  private let label = NSTextField(labelWithString: "")

  override func hitTest(_ point: NSPoint) -> NSView? {
    return nil // Pass clicks/drags straight through to card
  }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer?.cornerRadius = 9.0
    layer?.masksToBounds = true
    layer?.borderWidth = 0.75
    layer?.borderColor = NSColor(calibratedWhite: 1.0, alpha: 0.20).cgColor
    layer?.backgroundColor = NSColor(calibratedWhite: 0.08, alpha: 0.72).cgColor
    layer?.zPosition = 950

    blurView.material = .hudWindow
    blurView.blendingMode = .withinWindow
    blurView.state = .active
    blurView.appearance = NSAppearance(named: .darkAqua)
    blurView.wantsLayer = true
    blurView.alphaValue = 0.88
    addSubview(blurView)

    label.font = NSFont.systemFont(ofSize: 10.5, weight: .medium)
    label.textColor = NSColor(calibratedWhite: 0.97, alpha: 0.96)
    label.lineBreakMode = .byTruncatingTail
    label.maximumNumberOfLines = 1
    label.isBezeled = false
    label.drawsBackground = false
    label.isEditable = false
    label.isSelectable = false
    addSubview(label)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  func setText(_ text: String, maxWidth: CGFloat) {
    label.stringValue = text
    let measured = label.sizeThatFits(NSSize(width: CGFloat.greatestFiniteMagnitude, height: 16))
    let padX: CGFloat = 8.0
    let pillW = min(maxWidth, max(44.0, ceil(measured.width) + padX * 2))
    let pillH: CGFloat = 20.0
    frame.size = NSSize(width: pillW, height: pillH)
    blurView.frame = bounds
    label.frame = NSRect(x: padX, y: 2.5, width: max(12.0, pillW - padX * 2), height: 15.0)
  }
}

/// Interactive view handling hover-only Focus & Hide buttons, bottom-left target badge pill,
/// 4-corner 14x14pt resize with genuine macOS diagonal cursors, >4pt drag repositioning,
/// and click-to-promote / click-to-focus (WITHOUT stopping AI!).
final class PIPStackContentView: NSView {
  weak var controller: PIPStackController?

  private let topHoverBarLayer = CAGradientLayer()
  private let bottomHoverBarLayer = CAGradientLayer()
  private lazy var focusButton = PIPHoverButton(
    symbolName: "arrow.up.forward.app",
    tooltipText: "Focus window",
    target: self,
    action: #selector(handleFocusButtonClicked)
  )
  private lazy var hideButton = PIPHoverButton(
    symbolName: "xmark",
    tooltipText: "Hide preview",
    target: self,
    action: #selector(handleHideButtonClicked)
  )
  private lazy var zoomButton = PIPHoverButton(
    symbolName: "arrow.up.left.and.arrow.down.right",
    tooltipText: "Enlarge preview",
    target: self,
    action: #selector(handleZoomButtonClicked)
  )
  private lazy var takeoverButton: NSButton = {
    let b = NSButton(title: "去处理", target: self, action: #selector(handleTakeover))
    b.bezelStyle = .rounded; b.contentTintColor = .systemOrange; b.isHidden = true
    return b
  }()
  private lazy var takeoverDoneButton: NSButton = {
    let b = NSButton(title: "完成", target: self, action: #selector(handleTakeoverDone))
    b.bezelStyle = .rounded; b.isHidden = true; return b
  }()
  @objc private func handleTakeover() { controller?.focusLeadCard() }
  @objc private func handleTakeoverDone() { controller?.completeLeadTakeover() }
  private let targetBadgeView = PIPTargetBadgeView(frame: .zero)

  private var trackingArea: NSTrackingArea?
  private var controlsVisible = false

  // Cached fallback diagonal cursors for macOS < 15
  private static let fallbackNWSECursor: NSCursor = PIPStackContentView.makeSymbolResizeCursor(
    primary: "arrow.up.left.and.arrow.down.right",
    secondary: "arrow.up.left.and.arrow.down.right"
  )
  private static let fallbackNESWCursor: NSCursor = PIPStackContentView.makeSymbolResizeCursor(
    primary: "arrow.down.left.and.arrow.up.right",
    secondary: "arrow.up.right.and.arrow.down.left"
  )

  private enum InteractionMode {
    case none
    case drag(startScreen: NSPoint, startOrigin: NSPoint, hitCardId: String?, moved: Bool)
    case resize(corner: Int, startScreen: NSPoint, startMaxSize: CGFloat, startFrame: NSRect)
  }
  private var interaction: InteractionMode = .none

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
    return true
  }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    setupHoverControls()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  private static func makeSymbolResizeCursor(primary: String, secondary: String) -> NSCursor {
    let size = NSSize(width: 18, height: 18)
    let sym = NSImage(systemSymbolName: primary, accessibilityDescription: "Resize")
      ?? NSImage(systemSymbolName: secondary, accessibilityDescription: "Resize")
    guard let symbol = sym else {
      return NSCursor.arrow
    }
    let cfg = NSImage.SymbolConfiguration(pointSize: 13, weight: .bold)
    let configured = symbol.withSymbolConfiguration(cfg) ?? symbol

    let img = NSImage(size: size)
    img.lockFocus()
    let rect = NSRect(x: 2, y: 2, width: 14, height: 14)
    // Crisp white shadow outline + black glyph for high contrast on any surface
    let shadow = NSShadow()
    shadow.shadowColor = NSColor.white
    shadow.shadowBlurRadius = 2.0
    shadow.shadowOffset = .zero
    shadow.set()
    NSColor.black.set()
    configured.draw(in: rect)
    img.unlockFocus()
    return NSCursor(image: img, hotSpot: NSPoint(x: size.width / 2, y: size.height / 2))
  }

  /// Genuine macOS diagonal resize cursor for each of the 4 corners (NEVER crosshair!).
  /// corner: 0 = top-left, 1 = top-right, 2 = bottom-left, 3 = bottom-right.
  private func resizeCursor(for corner: Int) -> NSCursor {
    if #available(macOS 15.0, *) {
      switch corner {
      case 0:
        return NSCursor.frameResize(position: .topLeft, directions: .all)
      case 1:
        return NSCursor.frameResize(position: .topRight, directions: .all)
      case 2:
        return NSCursor.frameResize(position: .bottomLeft, directions: .all)
      default:
        return NSCursor.frameResize(position: .bottomRight, directions: .all)
      }
    } else {
      return (corner == 0 || corner == 3) ? Self.fallbackNWSECursor : Self.fallbackNESWCursor
    }
  }

  private func setupHoverControls() {
    topHoverBarLayer.colors = [
      NSColor(calibratedWhite: 0.0, alpha: 0.56).cgColor,
      NSColor(calibratedWhite: 0.0, alpha: 0.0).cgColor
    ]
    topHoverBarLayer.startPoint = CGPoint(x: 0.5, y: 1.0)
    topHoverBarLayer.endPoint = CGPoint(x: 0.5, y: 0.0)
    topHoverBarLayer.opacity = 0
    topHoverBarLayer.cornerRadius = 12
    topHoverBarLayer.maskedCorners = [.layerMinXMaxYCorner, .layerMaxXMaxYCorner]
    topHoverBarLayer.zPosition = 900

    bottomHoverBarLayer.colors = [
      NSColor(calibratedWhite: 0.0, alpha: 0.52).cgColor,
      NSColor(calibratedWhite: 0.0, alpha: 0.0).cgColor
    ]
    bottomHoverBarLayer.startPoint = CGPoint(x: 0.5, y: 0.0)
    bottomHoverBarLayer.endPoint = CGPoint(x: 0.5, y: 1.0)
    bottomHoverBarLayer.opacity = 0
    bottomHoverBarLayer.cornerRadius = 12
    bottomHoverBarLayer.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
    bottomHoverBarLayer.zPosition = 900

    layer?.addSublayer(topHoverBarLayer)
    layer?.addSublayer(bottomHoverBarLayer)

    focusButton.alphaValue = 0
    focusButton.isHidden = true
    hideButton.alphaValue = 0
    hideButton.isHidden = true
    zoomButton.alphaValue = 0
    zoomButton.isHidden = true
    targetBadgeView.alphaValue = 0
    targetBadgeView.isHidden = true

    addSubview(takeoverButton)
    addSubview(takeoverDoneButton)
    addSubview(focusButton)
    addSubview(hideButton)
    addSubview(zoomButton)
    addSubview(targetBadgeView)
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let old = trackingArea { removeTrackingArea(old) }
    let ta = NSTrackingArea(
      rect: bounds,
      options: [.mouseEnteredAndExited, .mouseMoved, .activeAlways, .inVisibleRect],
      owner: self,
      userInfo: nil
    )
    addTrackingArea(ta)
    trackingArea = ta
  }

  func layoutHoverControls(leadRect: CGRect, badgeText: String) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    topHoverBarLayer.frame = CGRect(x: leadRect.minX, y: leadRect.maxY - 38, width: leadRect.width, height: 38)
    bottomHoverBarLayer.frame = CGRect(x: leadRect.minX, y: leadRect.minY, width: leadRect.width, height: 34)
    CATransaction.commit()

    // Two 22x22 pt buttons at top-right of lead card (8pt inset so the outer top-right corner rim stays easy to resize!)
    hideButton.frame = NSRect(x: leadRect.maxX - 30, y: leadRect.maxY - 30, width: 22, height: 22)
    takeoverButton.frame = NSRect(x: leadRect.minX + 12, y: leadRect.midY - 12, width: 80, height: 28)
    takeoverDoneButton.frame = NSRect(x: leadRect.minX + 96, y: leadRect.midY - 12, width: 64, height: 28)
    takeoverButton.isHidden = controller?.leadNeedsTakeover != true
    takeoverDoneButton.isHidden = takeoverButton.isHidden
    takeoverButton.layer?.zPosition = 980
    takeoverDoneButton.layer?.zPosition = 980
    focusButton.frame = NSRect(x: leadRect.maxX - 56, y: leadRect.maxY - 30, width: 22, height: 22)
    zoomButton.frame = NSRect(x: leadRect.maxX - 82, y: leadRect.maxY - 30, width: 22, height: 22)
    zoomButton.toolTip = (controller?.maxDisplaySize ?? 200) < 300 ? "Enlarge preview" : "Reduce preview"

    // Bottom-left frosted pill badge showing target ("Chrome · <title>" / "App · <title>")
    let maxBadgeW = max(44.0, leadRect.width - 16.0)
    targetBadgeView.setText(badgeText, maxWidth: maxBadgeW)
    targetBadgeView.frame.origin = NSPoint(x: leadRect.minX + 8.0, y: leadRect.minY + 8.0)

    // Keep hover views above all CALayer cards
    focusButton.layer?.zPosition = 960
    hideButton.layer?.zPosition = 960
    zoomButton.layer?.zPosition = 960
    targetBadgeView.layer?.zPosition = 950
  }

  private func setControlsVisible(_ visible: Bool) {
    guard controlsVisible != visible else { return }
    controlsVisible = visible

    CATransaction.begin()
    CATransaction.setAnimationDuration(0.16)
    topHoverBarLayer.opacity = visible ? 1.0 : 0.0
    bottomHoverBarLayer.opacity = visible ? 1.0 : 0.0
    CATransaction.commit()

    if visible {
      focusButton.isHidden = false
      hideButton.isHidden = false
      zoomButton.isHidden = false
      targetBadgeView.isHidden = false
    }

    NSAnimationContext.runAnimationGroup({ ctx in
      ctx.duration = 0.16
      focusButton.animator().alphaValue = visible ? 1.0 : 0.0
      hideButton.animator().alphaValue = visible ? 1.0 : 0.0
      zoomButton.animator().alphaValue = visible ? 1.0 : 0.0
      targetBadgeView.animator().alphaValue = (visible || controller?.leadNeedsTakeover == true) ? 1.0 : 0.0
    }, completionHandler: { [weak self] in
      DispatchQueue.main.async {
        guard let self = self, !self.controlsVisible else { return }
        self.focusButton.isHidden = true
        self.hideButton.isHidden = true
        self.zoomButton.isHidden = true
        self.targetBadgeView.isHidden = self.controller?.leadNeedsTakeover != true
      }
    })
  }

  @objc private func handleFocusButtonClicked() {
    controller?.focusLeadCard()
  }

  @objc private func handleHideButtonClicked() {
    controller?.hideForCurrentSession()
  }

  @objc private func handleZoomButtonClicked() {
    controller?.toggleDisplaySize()
  }

  override func rightMouseDown(with event: NSEvent) {
    controller?.showHideMenu(anchorPoint: convert(event.locationInWindow, from: nil), inView: self)
  }

  private func isOverHoverButton(at pt: CGPoint) -> Bool {
    guard controlsVisible else { return false }
    return (!takeoverButton.isHidden && (takeoverButton.frame.contains(pt) || takeoverDoneButton.frame.contains(pt))) || hideButton.frame.contains(pt) || focusButton.frame.contains(pt) || zoomButton.frame.contains(pt)
  }

  /// Four invisible 14x14 pt corner resize rects on the lead card (exact sky.node constant!)
  private func cornerHit(at pt: CGPoint) -> Int? {
    guard let leadRect = controller?.leadCardFrame else { return nil }
    if isOverHoverButton(at: pt) { return nil }
    let s: CGFloat = 14
    let corners: [(Int, CGRect)] = [
      (0, CGRect(x: leadRect.minX, y: leadRect.maxY - s, width: s, height: s)), // top-left
      (1, CGRect(x: leadRect.maxX - s, y: leadRect.maxY - s, width: s, height: s)), // top-right
      (2, CGRect(x: leadRect.minX, y: leadRect.minY, width: s, height: s)), // bottom-left
      (3, CGRect(x: leadRect.maxX - s, y: leadRect.minY, width: s, height: s)), // bottom-right
    ]
    for (idx, r) in corners {
      if r.contains(pt) {
        return idx
      }
    }
    return nil
  }

  override func mouseEntered(with event: NSEvent) {
    setControlsVisible(true)
  }

  override func mouseExited(with event: NSEvent) {
    if case .none = interaction {
      setControlsVisible(false)
      NSCursor.arrow.set()
    }
  }

  override func mouseMoved(with event: NSEvent) {
    let pt = convert(event.locationInWindow, from: nil)
    if isOverHoverButton(at: pt) {
      NSCursor.pointingHand.set()
    } else if let corner = cornerHit(at: pt) {
      resizeCursor(for: corner).set()
    } else {
      NSCursor.arrow.set()
    }
  }

  override func mouseDown(with event: NSEvent) {
    let pt = convert(event.locationInWindow, from: nil)
    let screenPt = NSEvent.mouseLocation

    // 1. Corner resize handle (14x14 pt)
    if let corner = cornerHit(at: pt), let win = window, let ctrl = controller {
      resizeCursor(for: corner).set()
      interaction = .resize(corner: corner, startScreen: screenPt, startMaxSize: ctrl.maxDisplaySize, startFrame: win.frame)
      return
    }

    // 2. Drag or Click card
    if let win = window {
      let hitCard = controller?.hitTestCard(at: pt)
      interaction = .drag(startScreen: screenPt, startOrigin: win.frame.origin, hitCardId: hitCard, moved: false)
    }
  }

  override func mouseDragged(with event: NSEvent) {
    let screenPt = NSEvent.mouseLocation
    switch interaction {
    case .none:
      return
    case .resize(let corner, let startScreen, let startMaxSize, _):
      resizeCursor(for: corner).set()
      let dx = screenPt.x - startScreen.x
      let dy = screenPt.y - startScreen.y
      // Outward drag grows card; inward shrinks
      let deltaX = (corner == 1 || corner == 3) ? dx : -dx
      let deltaY = (corner == 0 || corner == 1) ? dy : -dy
      let delta = abs(deltaX) > abs(deltaY) ? deltaX : deltaY
      controller?.applyMaxDisplaySize(startMaxSize + delta, persist: false)
    case .drag(let startScreen, let startOrigin, let hitCardId, let alreadyMoved):
      let dx = screenPt.x - startScreen.x
      let dy = screenPt.y - startScreen.y
      // Exact sky.node 4.0 pt drag threshold!
      let moved = alreadyMoved || hypot(dx, dy) > 4.0
      interaction = .drag(startScreen: startScreen, startOrigin: startOrigin, hitCardId: hitCardId, moved: moved)
      if moved, let win = window {
        win.setFrameOrigin(NSPoint(x: startOrigin.x + dx, y: startOrigin.y + dy))
        controller?.previewWasDragged(to: win.frame.origin)
      }
    }
  }

  override func mouseUp(with event: NSEvent) {
    defer {
      interaction = .none
      let pt = convert(event.locationInWindow, from: nil)
      if isOverHoverButton(at: pt) {
        NSCursor.pointingHand.set()
      } else if let corner = cornerHit(at: pt) {
        resizeCursor(for: corner).set()
      } else {
        NSCursor.arrow.set()
      }
    }
    switch interaction {
    case .none:
      return
    case .resize:
      if let ctrl = controller {
        ctrl.applyMaxDisplaySize(ctrl.maxDisplaySize, persist: true)
      }
    case .drag(_, _, let hitCardId, let moved):
      if !moved, let cardId = hitCardId {
        controller?.handleCardClick(presentationId: cardId)
      }
    }
  }
}

@MainActor
final class PIPStackController: NSObject {
  private static let maxSizeKey = "1act.pipMaxDisplaySize"
  private let maxStackCards = 5

  /// How long a completed card keeps its last frame + green check before disappearing.
  nonisolated static let completionLingerSeconds: Double = envSeconds("ONEACT_PIP_COMPLETION_LINGER_SECONDS", default: 6)
  /// Fallback when the agent never calls `turn_ended`: an app card with no new action for this
  /// long is marked completed (check mark), then expires. A later action re-opens it. 0 disables.
  static let idleCompleteSeconds: Double = envSeconds("ONEACT_PIP_IDLE_COMPLETE_SECONDS", default: 45)
  private var idleWorkItems: [String: DispatchWorkItem] = [:]

  nonisolated private static func envSeconds(_ key: String, default value: Double) -> Double {
    if let raw = ProcessInfo.processInfo.environment[key], let v = Double(raw), v >= 0 { return v }
    return value
  }

  private func scheduleIdleCompletion(_ presentationId: String) {
    idleWorkItems[presentationId]?.cancel()
    guard Self.idleCompleteSeconds > 0 else { return }
    let item = DispatchWorkItem { [weak self] in
      guard let self, let card = self.cardsById[presentationId], !card.completed, card.takeoverMessage == nil else { return }
      self.idleWorkItems[presentationId] = nil
      self.completePresentation(presentationId: presentationId)
    }
    idleWorkItems[presentationId] = item
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.idleCompleteSeconds, execute: item)
  }

  private var panel: NSPanel?
  private var contentView: PIPStackContentView?
  private var cardsById: [String: PIPStackCard] = [:]
  private var presentationOrder: [String] = [] // index 0 = lead/front card
  private var captureByPresentationId: [String: WindowStreamCapture] = [:]
  private weak var hostWindow: NSWindow?
  private var externalHost: (pid: pid_t, windowId: CGWindowID)?
  private var explicitExternalHost = false
  private var hostTimer: Timer?
  private var hostObserver: NSObjectProtocol?
  private var hostBaseOrigin: NSPoint?
  private var userHostOffset = NSPoint.zero

  private var globalEscMonitor: Any?
  private var localEscMonitor: Any?

  // Default (200 pt) & clamp ([100, 400] pt)
  private(set) var maxDisplaySize: CGFloat = 200.0
  private(set) var hiddenByUser: Bool = false
  private(set) var alwaysHide: Bool = false
  private(set) var leadCardFrame: CGRect = .zero

  var onTakeoverDone: ((String) -> Void)?
  var leadNeedsTakeover: Bool { leadPresentationId.flatMap { cardsById[$0]?.takeoverMessage } != nil }

  func requestTakeover(presentationId: String, message: String) {
    guard let card = cardsById[presentationId] else { return }
    idleWorkItems[presentationId]?.cancel()
    card.expireWorkItem?.cancel(); card.completed = false; card.takeoverMessage = message
    card.title = message
    card.containerLayer.borderColor = NSColor.systemOrange.cgColor
    card.containerLayer.borderWidth = 3
    promoteToLead(presentationId); layoutStack()
  }
  func completeLeadTakeover() {
    guard let id = leadPresentationId else { return }
    completeTakeover(presentationId: id, notify: true)
  }
  func completeTakeover(presentationId id: String, notify: Bool = false) {
    guard let card = cardsById[id] else { return }
    card.takeoverMessage = nil; card.containerLayer.borderWidth = 1
    if notify { onTakeoverDone?(id) }; layoutStack()
  }

  var onFocusPresentation: ((String) -> Void)?
  var onCancelByEsc: (() -> Void)?

  var leadPresentationId: String? {
    presentationOrder.first
  }

  /// Global mode: show bottom-right of the screen without any host window (see PIPHostRouter).
  var globalFloating = false
  private var globalPositioned = false

  /// Per-host routing (PIPHostRouter): which presentations this host's stack owns.
  func owns(_ presentationId: String) -> Bool { cardsById[presentationId] != nil }
  var isEmpty: Bool { presentationOrder.isEmpty }
  var hostPid: pid_t? { externalHost?.pid }
  var hostIsFrontmost: Bool {
    guard let pid = externalHost?.pid else { return hostWindow != nil }
    return NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
  }
  /// "Hide for all sessions" from this stack's menu applies to every host's stack.
  var onHideAllRequested: (() -> Void)?

  /// Release everything when the router drops this stack (its host app quit).
  func tearDown() {
    for id in presentationOrder { idleWorkItems.removeValue(forKey: id)?.cancel(); removeCardInternal(id) }
    presentationOrder.removeAll()
    hostTimer?.invalidate(); hostTimer = nil
    if let o = hostObserver { NSWorkspace.shared.notificationCenter.removeObserver(o); hostObserver = nil }
    hidePanelOnly()
    panel = nil; contentView = nil
  }

  override init() {
    super.init()
    let stored = UserDefaults.standard.double(forKey: Self.maxSizeKey)
    if stored >= 100.0 && stored <= 400.0 {
      maxDisplaySize = CGFloat(stored)
    } else {
      maxDisplaySize = 200.0
    }
  }

  // MARK: Public API

  func diagnosticState() -> [String: Any] {
    [
      "visible": panel?.isVisible ?? false,
      "windowId": panel.map { Int($0.windowNumber) } ?? 0,
      "pid": Int(ProcessInfo.processInfo.processIdentifier),
      "hosting": hostWindow != nil ? "owned-child" : (externalHost != nil ? "external-following" : "unregistered"),
      "hostSelection": hostWindow != nil || explicitExternalHost ? "explicit" : "automatic",
      "hostPID": externalHost.map { Int($0.pid) } ?? Int(ProcessInfo.processInfo.processIdentifier),
      "hostWindowId": externalHost.map { Int($0.windowId) } ?? hostWindow?.windowNumber ?? 0,
      "hiddenByUser": hiddenByUser,
      "presentations": presentationOrder.compactMap { id -> [String: Any]? in
        guard let card = cardsById[id] else { return nil }
        return ["id": id, "mode": card.mode, "completed": card.completed]
      }
    ]
  }

  func autoAttachHost(candidatePids: [pid_t]) -> Bool {
    guard hostWindow == nil else { return true }
    guard let caller = candidatePids.compactMap({ NSRunningApplication(processIdentifier: $0) }).first(where: {
      $0.activationPolicy == .regular && $0.bundleIdentifier != Bundle.main.bundleIdentifier
    }), let appId = caller.bundleIdentifier else { return false }
    // An explicit host choice applies to callers from that host app only. A call from a
    // different GUI host (e.g. Claude after T3 attached explicitly) must follow its own caller,
    // otherwise one stale explicit attach pins every later agent's preview to the wrong app.
    if explicitExternalHost, let current = externalHost, current.pid == caller.processIdentifier { return true }
    guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
    let info = windows.first(where: {
      guard ($0[kCGWindowOwnerPID as String] as? Int32) == caller.processIdentifier,
            ($0[kCGWindowLayer as String] as? Int) == 0,
            let bounds = $0[kCGWindowBounds as String] as? [String: Any],
            let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { return false }
      return rect.width >= 300 && rect.height >= 200
    }), let id = info[kCGWindowNumber as String] as? UInt32 else { return false }
    if let current = externalHost, current.pid == caller.processIdentifier, current.windowId == id { return true }
    do { try attachExternalHost(appId: appId, windowId: id, automatic: true); return true }
    catch { return false }
  }

  /// Same-process host integration: a real child window, owned by its host's window group.
  func registerHostWindow(_ host: NSWindow) {
    ensurePanel()
    if let panel = panel { hostWindow?.removeChildWindow(panel); host.addChildWindow(panel, ordered: .above) }
    hostWindow = host
    externalHost = nil
    userHostOffset = .zero
    showPanelIfNeeded()
  }

  /// External hosts cannot expose an embedded view through MCP alone. This explicit
  /// adapter follows the selected host window and is hidden immediately on deactivation.
  func attachExternalHost(appId: String, windowId: CGWindowID, automatic: Bool = false) throws {
    guard let app = NSWorkspace.shared.runningApplications.first(where: { $0.bundleIdentifier == appId }),
          let info = (CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]])?.first(where: {
            ($0[kCGWindowNumber as String] as? UInt32) == windowId && ($0[kCGWindowOwnerPID as String] as? Int32) == app.processIdentifier
          }), (info[kCGWindowLayer as String] as? Int) == 0 else {
      throw NSError(domain: "OneActHost", code: 404, userInfo: [NSLocalizedDescriptionKey: "Host window does not belong to the specified running app."])
    }
    if let panel = panel { hostWindow?.removeChildWindow(panel) }
    hostWindow = nil
    externalHost = (app.processIdentifier, windowId)
    explicitExternalHost = !automatic
    userHostOffset = .zero
    if hostObserver == nil {
      hostObserver = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.refreshHostVisibility() }
      }
    }
    hostTimer?.invalidate()
    hostTimer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.refreshHostVisibility() }
    }
    refreshHostVisibility()
  }

  private func refreshHostVisibility() {
    guard let host = externalHost, let panel = panel else { return }
    guard !hiddenByUser, !alwaysHide, !presentationOrder.isEmpty,
          NSWorkspace.shared.frontmostApplication?.processIdentifier == host.pid,
          let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
          let firstHost = windows.first(where: { ($0[kCGWindowOwnerPID as String] as? Int32) == host.pid && ($0[kCGWindowLayer as String] as? Int) == 0 }),
          (firstHost[kCGWindowNumber as String] as? UInt32) == host.windowId,
          let bounds = firstHost[kCGWindowBounds as String] as? [String: Any],
          let frame = CGRect(dictionaryRepresentation: bounds as CFDictionary) else {
      panel.orderOut(nil)
      return
    }
    let primaryHeight = NSScreen.screens.first?.frame.height ?? 0
    hostBaseOrigin = NSPoint(x: frame.maxX - panel.frame.width - 16, y: primaryHeight - frame.maxY + 16)
    if let base = hostBaseOrigin { panel.setFrameOrigin(NSPoint(x: base.x + userHostOffset.x, y: base.y + userHostOffset.y)) }
    panel.order(.above, relativeTo: Int(host.windowId))
  }

  func previewWasDragged(to origin: NSPoint) {
    if let base = hostBaseOrigin { userHostOffset = NSPoint(x: origin.x - base.x, y: origin.y - base.y) }
  }

  func upsertPresentation(presentationId: String, mode: String, title: String, base64: String? = nil, pid: pid_t? = nil, windowId: CGWindowID? = nil) {
    // CRITICAL: Never re-open if user clicked Hide!
    if alwaysHide { return }

    let card: PIPStackCard
    if let existing = cardsById[presentationId] {
      card = existing
      card.mode = mode
      card.title = title
      if card.completed {
        card.completed = false
        card.expireWorkItem?.cancel()
        card.scrimLayer.opacity = 0
        card.completionIconLayer.opacity = 0
        card.checkmarkLayer.opacity = 0
        card.completionBadgeLayer.opacity = 0
      }
      promoteToLead(presentationId)
    } else {
      let icon = pid.flatMap { NSRunningApplication(processIdentifier: $0)?.icon }
        ?? (mode == "chrome" ? NSWorkspace.shared.runningApplications.first(where: { $0.bundleIdentifier == "com.google.Chrome" })?.icon : nil)
      card = PIPStackCard(presentationId: presentationId, mode: mode, title: title, pid: pid, appIcon: icon)
      cardsById[presentationId] = card
      presentationOrder.insert(presentationId, at: 0)
      if presentationOrder.count > maxStackCards {
        let evicted = presentationOrder.removeLast()
        removeCardInternal(evicted)
      }
      ensurePanel()
      contentView?.layer?.addSublayer(card.containerLayer)
    }

    if let b64 = base64,
       let data = Data(base64Encoded: b64),
       let src = CGImageSourceCreateWithData(data as CFData, nil),
       let cgImage = CGImageSourceCreateImageAtIndex(src, 0, nil) {
      card.updateImage(cgImage)
    }

    if mode == "app" { scheduleIdleCompletion(presentationId) }

    if mode == "app", let targetPid = pid {
      if card.windowId != windowId { stopAppStream(presentationId: presentationId) }
      card.windowId = windowId
      startAppStreamIfNeeded(presentationId: presentationId, pid: targetPid, windowId: windowId)
    }

    layoutStack()
    if !hiddenByUser {
      showPanelIfNeeded()
    }
  }

  /// Live frame for an existing card (browser live preview). Unlike upsert it never reorders the
  /// stack, reopens a completed card, or touches the title, so frames from several tabs don't fight.
  func updateFrame(presentationId: String, base64: String) {
    guard !alwaysHide, let card = cardsById[presentationId], !card.completed,
          let data = Data(base64Encoded: base64),
          let src = CGImageSourceCreateWithData(data as CFData, nil),
          let cgImage = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return }
    let oldAspect = card.aspectRatio
    card.updateImage(cgImage)
    if abs(card.aspectRatio - oldAspect) > 0.01 { layoutStack() }
  }

  func updateCursor(presentationId: String, nx: Double, ny: Double, click: Bool) {
    guard !hiddenByUser && !alwaysHide else { return }
    guard let card = cardsById[presentationId] else { return }
    card.animateCursor(nx: nx, ny: ny, click: click)
  }

  func completePresentation(presentationId: String) {
    guard cardsById[presentationId]?.takeoverMessage == nil else { return }
    idleWorkItems.removeValue(forKey: presentationId)?.cancel()
    guard let card = cardsById[presentationId] else { return }
    stopAppStream(presentationId: presentationId)
    card.showCompletionEffect { [weak self] in
      DispatchQueue.main.async {
        self?.removePresentation(presentationId: presentationId)
      }
    }
  }

  func removePresentation(presentationId: String) {
    idleWorkItems.removeValue(forKey: presentationId)?.cancel()
    removeCardInternal(presentationId)
    presentationOrder.removeAll { $0 == presentationId }
    if presentationOrder.isEmpty {
      hidePanelOnly()
    } else {
      layoutStack()
    }
  }

  func showAll() {
    hiddenByUser = false
    alwaysHide = false
    if !presentationOrder.isEmpty {
      layoutStack()
      showPanelIfNeeded()
    }
  }

  func hideForCurrentSession() {
    hiddenByUser = true
    hidePanelOnly()
  }

  func hideAll() {
    hiddenByUser = true
    alwaysHide = true
    hidePanelOnly()
  }

  func resetSessionVisibility() {
    hiddenByUser = false
  }

  // MARK: Resize & Click Handling

  func applyMaxDisplaySize(_ rawSize: CGFloat, persist: Bool) {
    // Clamp: [100, 400] pt
    maxDisplaySize = max(100.0, min(400.0, rawSize.rounded()))
    if persist {
      UserDefaults.standard.set(Double(maxDisplaySize), forKey: Self.maxSizeKey)
    }
    layoutStack()
  }

  /// Toggle between default 200 pt and enlarged 400 pt (used when clicking a headless IAB card with no OS window).
  func toggleDisplaySize() {
    let next: CGFloat = maxDisplaySize < 300.0 ? 400.0 : 200.0
    applyMaxDisplaySize(next, persist: false)
  }

  func hitTestCard(at pt: CGPoint) -> String? {
    for id in presentationOrder {
      if let card = cardsById[id], card.containerLayer.frame.contains(pt) {
        return id
      }
    }
    return nil
  }

  func handleCardFocus(presentationId: String) {
    onFocusPresentation?(presentationId)
  }

  func focusLeadCard() {
    if let leadId = leadPresentationId {
      handleCardFocus(presentationId: leadId)
    }
  }

  func handleCardClick(presentationId: String) {
    guard let idx = presentationOrder.firstIndex(of: presentationId) else { return }
    if idx > 0 {
      // Background card click -> promote to front (exact sky.node behavior!)
      promoteToLead(presentationId)
      layoutStack()
    } else {
      // A click (not a drag: drags past 4 pt never reach here) on the lead card is the user's
      // explicit gesture to see the real window, like the Focus button. Earlier raises during
      // tasks were attributed to Codex's own CUA, not to this click (see investigation doc).
      handleCardFocus(presentationId: presentationId)
    }
  }

  func showHideMenu(anchorPoint: CGPoint, inView view: NSView) {
    let menu = NSMenu(title: "Hide")
    let hideSession = NSMenuItem(title: "Hide for this session", action: #selector(menuHideSession), keyEquivalent: "")
    hideSession.target = self
    menu.addItem(hideSession)

    let hideAllItem = NSMenuItem(title: "Hide for all sessions", action: #selector(menuHideAll), keyEquivalent: "")
    hideAllItem.target = self
    menu.addItem(hideAllItem)

    menu.popUp(positioning: nil, at: anchorPoint, in: view)
  }

  @objc private func menuHideSession() {
    hideForCurrentSession()
  }

  @objc private func menuHideAll() {
    if let all = onHideAllRequested { all() } else { hideAll() }
  }

  // MARK: Internals

  private func promoteToLead(_ id: String) {
    presentationOrder.removeAll { $0 == id }
    presentationOrder.insert(id, at: 0)
  }

  private func startAppStreamIfNeeded(presentationId: String, pid: pid_t, windowId: CGWindowID?) {
    if captureByPresentationId[presentationId] != nil { return }
    let cap = WindowStreamCapture()
    captureByPresentationId[presentationId] = cap
    cap.startStreaming(pid: pid, windowId: windowId) { [weak self] cgImage, _ in
      DispatchQueue.main.async {
        guard let self = self, let card = self.cardsById[presentationId], !card.completed, card.takeoverMessage == nil else { return }
        card.updateImage(cgImage)
      }
    }
  }

  private func stopAppStream(presentationId: String) {
    if let cap = captureByPresentationId.removeValue(forKey: presentationId) {
      cap.stopStreaming()
    }
  }

  private func removeCardInternal(_ id: String) {
    stopAppStream(presentationId: id)
    if let card = cardsById.removeValue(forKey: id) {
      card.expireWorkItem?.cancel()
      card.containerLayer.removeFromSuperlayer()
    }
  }

  private func ensurePanel() {
    if panel != nil { return }
    // styleMask: nonactivatingPanel + borderless
    let p = NSPanel(
      contentRect: NSRect(x: 0, y: 0, width: 228, height: 158),
      styleMask: [.nonactivatingPanel, .borderless],
      backing: .buffered,
      defer: false
    )
    p.isFloatingPanel = false
    p.level = .normal
    p.hidesOnDeactivate = false
    p.becomesKeyOnlyIfNeeded = true
    p.isOpaque = false
    p.backgroundColor = .clear
    p.hasShadow = false
    p.acceptsMouseMovedEvents = true
    p.collectionBehavior = [.transient, .fullScreenAuxiliary]

    let cv = PIPStackContentView(frame: NSRect(x: 0, y: 0, width: 228, height: 158))
    cv.controller = self
    p.contentView = cv
    self.panel = p
    self.contentView = cv
    positionBottomRight()
  }

  private func layoutStack() {
    ensurePanel()
    guard let p = panel, let cv = contentView, !presentationOrder.isEmpty else { return }

    let leadCard = cardsById[presentationOrder[0]]!
    let aspect = leadCard.aspectRatio
    let leadW: CGFloat = aspect >= 1.0 ? maxDisplaySize : (maxDisplaySize * aspect).rounded()
    let leadH: CGFloat = aspect >= 1.0 ? (maxDisplaySize / aspect).rounded() : maxDisplaySize

    let extraCards = max(0, presentationOrder.count - 1)
    let stackOffsetY: CGFloat = 12.0
    let pad: CGFloat = 14.0
    let totalW = leadW + pad * 2
    let totalH = leadH + CGFloat(extraCards) * stackOffsetY + pad * 2

    // Keep bottom-right anchor stable when resizing
    let oldFrame = p.frame
    let newOrigin = NSPoint(
      x: oldFrame.maxX - totalW,
      y: oldFrame.minY
    )
    p.setFrame(NSRect(origin: newOrigin, size: NSSize(width: totalW, height: totalH)), display: true)
    cv.frame = NSRect(origin: .zero, size: NSSize(width: totalW, height: totalH))

    let leadRect = CGRect(x: pad, y: pad, width: leadW, height: leadH)
    self.leadCardFrame = leadRect

    // Older presentations fold under the lead card: smaller, peeking out above it, alternately tilted
    // and dimmed, like a stack of pressed-down cards. A new lead card lands on top of the stack.
    let timing = CAMediaTimingFunction(controlPoints: 0.22, 1.0, 0.36, 1.0)
    for (idx, id) in presentationOrder.enumerated() {
      guard let card = cardsById[id] else { continue }
      let scale = pow(0.94, CGFloat(idx))
      let w = leadW * scale
      let h = leadH * scale
      let center = CGPoint(x: pad + leadW / 2.0, y: pad + CGFloat(idx) * stackOffsetY + leadH - h / 2.0)
      let angle: CGFloat = idx == 0 ? 0 : (idx % 2 == 1 ? -1 : 1) * min(2.0 + CGFloat(idx) * 0.8, 4.5) * .pi / 180
      let opacity: Float = idx == 0 ? 1.0 : max(0.5, 0.92 - Float(idx - 1) * 0.16)
      let layer = card.containerLayer
      layer.zPosition = CGFloat(100 - idx)

      if card.needsEntrance {
        card.needsEntrance = false
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer.bounds = CGRect(x: 0, y: 0, width: w, height: h)
        layer.position = CGPoint(x: center.x, y: center.y - 10)
        layer.transform = CATransform3DMakeScale(1.06, 1.06, 1)
        layer.opacity = 0
        CATransaction.commit()
      }

      CATransaction.begin()
      CATransaction.setAnimationDuration(idx == 0 ? 0.30 : 0.42)
      CATransaction.setAnimationTimingFunction(timing)
      layer.bounds = CGRect(x: 0, y: 0, width: w, height: h)
      layer.position = center
      layer.transform = CATransform3DMakeRotation(angle, 0, 0, 1)
      layer.opacity = opacity
      card.depthDimLayer.opacity = idx == 0 ? 0 : min(0.45, 0.22 + Float(idx - 1) * 0.12)
      CATransaction.commit()
      card.layoutSublayers(size: CGSize(width: w, height: h))
    }

    cv.layoutHoverControls(leadRect: leadRect, badgeText: leadCard.badgeText)
  }

  private func positionBottomRight() {
    guard let screen = NSScreen.main ?? NSScreen.screens.first, let p = panel else { return }
    let vis = screen.visibleFrame
    let margin: CGFloat = 18
    p.setFrameOrigin(NSPoint(x: vis.maxX - p.frame.width - margin, y: vis.minY + margin))
  }

  private func showPanelIfNeeded() {
    ensurePanel()
    guard !hiddenByUser, !alwaysHide else { return }
    if let host = hostWindow, host.isVisible, let panel = panel {
      let rect = host.contentLayoutRect
      let origin = host.convertPoint(toScreen: NSPoint(x: rect.maxX - panel.frame.width - 16, y: rect.minY + 16))
      hostBaseOrigin = origin
      panel.setFrameOrigin(NSPoint(x: origin.x + userHostOffset.x, y: origin.y + userHostOffset.y))
      panel.order(.above, relativeTo: host.windowNumber)
    } else if externalHost != nil {
      refreshHostVisibility()
    } else if globalFloating, let panel = panel {
      // Product decision: one preview for all agents, bottom-right of the screen, above other
      // windows while any agent is working; it disappears when the work completes.
      if !globalPositioned { positionBottomRight(); globalPositioned = true }
      panel.level = .floating
      panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
      panel.orderFrontRegardless()
    } else {
      // No registered host means no desktop-global overlay.
      panel?.orderOut(nil)
    }
    installEscMonitors()
  }

  private func hidePanelOnly() {
    removeEscMonitors()
    panel?.orderOut(nil)
  }

  private func installEscMonitors() {
    if globalEscMonitor == nil {
      globalEscMonitor = NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { [weak self] ev in
        if ev.keyCode == 53 {
          DispatchQueue.main.async { self?.onCancelByEsc?() }
        }
      }
    }
    if localEscMonitor == nil {
      localEscMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] ev in
        if ev.keyCode == 53 {
          DispatchQueue.main.async { self?.onCancelByEsc?() }
          return nil
        }
        return ev
      }
    }
  }

  private func removeEscMonitors() {
    if let m = globalEscMonitor { NSEvent.removeMonitor(m); globalEscMonitor = nil }
    if let m = localEscMonitor { NSEvent.removeMonitor(m); localEscMonitor = nil }
  }
}
