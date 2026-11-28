import Cocoa
import QuartzCore

/// Dedicated click-through transparent NSWindow displaying the 1Act glowing
/// simulated mouse cursor over macOS native app windows during Computer Use.
@MainActor
final class ComputerUseCursorWindowController {
  private var window: NSWindow?
  private var cursorLayer: CAShapeLayer?
  private var glowLayer: CAShapeLayer?
  private var currentPoint: CGPoint = .zero
  private var hasPosition = false

  private func ensureWindow() {
    if window != nil { return }
    let screenFrame = NSScreen.screens.reduce(CGRect.zero) { $0.union($1.frame) }
    let w = NSWindow(
      contentRect: screenFrame,
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    w.level = .floating
    w.isOpaque = false
    w.backgroundColor = .clear
    w.hasShadow = false
    w.ignoresMouseEvents = true
    w.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]

    let rootView = NSView(frame: NSRect(origin: .zero, size: screenFrame.size))
    rootView.wantsLayer = true
    w.contentView = rootView

    let glow = CAShapeLayer()
    glow.path = CGPath(ellipseIn: CGRect(x: -14, y: -14, width: 28, height: 28), transform: nil)
    glow.fillColor = NSColor(calibratedRed: 0.2, green: 0.61, blue: 1.0, alpha: 0.28).cgColor
    glow.opacity = 0
    rootView.layer?.addSublayer(glow)
    self.glowLayer = glow

    let ptr = CGMutablePath()
    ptr.move(to: CGPoint(x: 0, y: 0))
    ptr.addLine(to: CGPoint(x: 0, y: -20))
    ptr.addLine(to: CGPoint(x: 5.0, y: -15.2))
    ptr.addLine(to: CGPoint(x: 8.6, y: -22.4))
    ptr.addLine(to: CGPoint(x: 11.6, y: -21.0))
    ptr.addLine(to: CGPoint(x: 8.0, y: -13.8))
    ptr.addLine(to: CGPoint(x: 14.5, y: -13.8))
    ptr.closeSubpath()

    let cursor = CAShapeLayer()
    cursor.path = ptr
    cursor.fillColor = NSColor(calibratedRed: 0.10, green: 0.56, blue: 1.0, alpha: 1.0).cgColor
    cursor.strokeColor = NSColor.white.cgColor
    cursor.lineWidth = 1.7
    cursor.lineJoin = .round
    cursor.shadowColor = NSColor(calibratedRed: 0.2, green: 0.61, blue: 1.0, alpha: 1.0).cgColor
    cursor.shadowOpacity = 0.85
    cursor.shadowRadius = 7
    cursor.shadowOffset = .zero
    cursor.opacity = 0
    rootView.layer?.addSublayer(cursor)
    self.cursorLayer = cursor

    self.window = w
  }

  /// Move simulated cursor to global CG screen coordinates (top-left origin).
  func moveTo(cgPoint: CGPoint, click: Bool = false) {
    ensureWindow()
    guard let w = window, let cursor = cursorLayer, let glow = glowLayer else { return }
    let primaryHeight = NSScreen.screens.first?.frame.height ?? 900
    // Convert CG top-left origin -> NSWindow bottom-left origin
    let nsGlobal = CGPoint(x: cgPoint.x, y: primaryHeight - cgPoint.y)
    let localPt = CGPoint(x: nsGlobal.x - w.frame.origin.x, y: nsGlobal.y - w.frame.origin.y)

    if !w.isVisible {
      w.orderFrontRegardless()
    }

    let startPt = hasPosition ? currentPoint : localPt
    hasPosition = true
    currentPoint = localPt

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    cursor.opacity = 1
    glow.opacity = 1
    CATransaction.commit()

    let anim = CABasicAnimation(keyPath: "position")
    anim.fromValue = NSValue(point: startPt)
    anim.toValue = NSValue(point: localPt)
    anim.duration = 0.24
    anim.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
    cursor.add(anim, forKey: "glide")
    glow.add(anim, forKey: "glide")
    cursor.position = localPt
    glow.position = localPt

    if click {
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.21) {
        let bounce = CAKeyframeAnimation(keyPath: "transform.scale")
        bounce.values = [1.0, 0.80, 1.0]
        bounce.duration = 0.18
        cursor.add(bounce, forKey: "clickBounce")
      }
    }
  }

  func hide() {
    hasPosition = false
    window?.orderOut(nil)
  }
}
