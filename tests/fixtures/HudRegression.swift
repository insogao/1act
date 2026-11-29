import Cocoa

@main
struct HudRegression {
  static func main() {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let card = PIPStackCard(presentationId: "completion-test", mode: "browser", title: "Completion")
    card.layoutSublayers(size: CGSize(width: 200, height: 125))
    precondition(card.completionBadgeLayer.opacity == 0, "Active work must not display a completion badge")
    card.showCompletionEffect(onExpire: {})
    precondition(card.completionBadgeLayer.opacity == 1 && card.checkmarkLayer.opacity == 1, "Completed work must show a green badge and check")
    let hud = PIPStackController()
    hud.applyMaxDisplaySize(200, persist: false)
    hud.upsertPresentation(presentationId: "test", mode: "iab", title: "HUD regression")
    precondition(!app.windows.contains(where: { $0.contentView is PIPStackContentView && $0.isVisible }), "Unregistered previews must not appear globally")
    let host = NSWindow(contentRect: NSRect(x: 100, y: 100, width: 800, height: 600), styleMask: [.titled], backing: .buffered, defer: false)
    host.orderBack(nil)
    hud.registerHostWindow(host)
    guard let window = app.windows.first(where: { $0.contentView is PIPStackContentView }),
          let view = window.contentView else { fatalError("PiP window not created") }
    precondition(window.parent == host, "PiP must be owned by the registered host window")
    precondition(window.level == .normal && (window as? NSPanel)?.isFloatingPanel == false, "Host preview must not retain floating-panel behavior")
    let buttons = view.subviews.compactMap { $0 as? NSButton }
    guard let zoom = buttons.first(where: { $0.toolTip == "Enlarge preview" }) else {
      fputs("FAIL: PiP has no enlarge button\n", stderr)
      exit(1)
    }
    var takeoverDone = false
    hud.onTakeoverDone = { _ in takeoverDone = true }
    hud.requestTakeover(presentationId: "test", message: "需要你登录")
    precondition(hud.leadNeedsTakeover, "Takeover must show needs-you state")
    hud.completePresentation(presentationId: "test")
    precondition(hud.leadNeedsTakeover, "Turn completion must preserve pending takeover")
    guard let handle = buttons.first(where: { $0.title == "去处理" }),
          let done = buttons.first(where: { $0.title == "完成" }) else { fatalError("Missing takeover controls") }
    precondition(!handle.isHidden && !done.isHidden, "Takeover actions must be prominent without hover")
    done.performClick(nil)
    precondition(takeoverDone && !hud.leadNeedsTakeover, "Done must emit the completion action")
    let width = window.frame.width
    zoom.performClick(nil)
    precondition(window.frame.width > width, "Zoom must enlarge the preview")
    zoom.performClick(nil)
    precondition(window.frame.width == width, "Zoom must restore preview size")
    guard let close = buttons.first(where: { $0.toolTip == "Hide preview" }) else {
      fatalError("PiP has no close button")
    }
    close.performClick(nil)
    precondition(!window.isVisible, "X must hide immediately")
    hud.upsertPresentation(presentationId: "test", mode: "iab", title: "Updated")
    precondition(!window.isVisible, "Subsequent updates must respect dismissal")
    precondition(!window.canBecomeKey && !window.canBecomeMain, "PiP must never take keyboard focus")
    host.orderOut(nil)
    precondition(!window.isVisible, "Hiding the host must also hide its preview")
    print("PASS: PiP zoom, immediate close, persistent dismissal, nonactivation")
  }
}
