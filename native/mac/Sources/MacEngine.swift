import ApplicationServices
import Cocoa
import CoreGraphics
import Foundation

struct CachedElement {
  let element: AXUIElement
  let role: String
  let frame: CGRect?
  let window: AXUIElement
}

/// Native macOS Computer Use engine for 1Act:
/// - Background-first input via AXUIElement + CGEvent.postToPid + target window coordinate tagging
/// - Focus-steal protection (`FocusRestoreTarget`) restoring user's real frontmost app if stolen
/// - Dedicated transparent floating `ComputerUseCursorWindowController` + live PiP stack card
/// - Automatic clipboard snapshot & restore on paste()
/// - Turn-end completion lifecycle (`turnEnded`) triggering 30s checkmark fadeout
final class MacComputerUseEngine: @unchecked Sendable {
  var actionRecorder: ActionWindowRecorder?
  private var elementCache: [String: [Int: CachedElement]] = [:]
  private var appWindowFrameCache: [String: CGRect] = [:]
  private var targetWindows: [String: AXUIElement] = [:]
  // A private source keeps synthetic modifier state independent of the user's keyboard.
  private let eventSource = CGEventSource(stateID: .privateState)
  private let backgroundInput = BackgroundInput()
  private var inputDestination: BackgroundInput.Destination?
  private var activeAppPresentationIds: Set<String> = []
  /// Agent session of the request being handled (set per RPC on rpcQueue).
  var currentSession = "default"
  /// App card -> sessions that are using it. One agent's turn end must not complete another
  /// agent's card in the shared preview.
  private var appCardSessions: [String: Set<String>] = [:]
  private var focusRestoreTarget: NSRunningApplication?

  private let cancelLock = NSLock()
  private var _cancelled = false

  weak var pipStack: PIPHostRouter?
  weak var cursorWindow: ComputerUseCursorWindowController?
  var hudEnabled: Bool = (ProcessInfo.processInfo.environment["ONEACT_NO_HUD"] != "1")

  private let interactiveRoles: Set<String> = [
    "AXButton", "AXTextField", "AXTextArea", "AXSecureTextField", "AXSearchField",
    "AXLink", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXComboBox",
    "AXMenuButton", "AXMenuItem", "AXTab", "AXSlider", "AXIncrementor",
    "AXDisclosureTriangle", "AXColorWell", "AXSegmentedControl", "AXSwitch",
    "AXRow", "AXCell", "AXOutlineRow", "AXToolbarButton", "AXMenuBarItem"
  ]
  private let structuralRoles: Set<String> = [
    "AXWindow", "AXSheet", "AXDialog", "AXDrawer", "AXToolbar", "AXTabGroup",
    "AXScrollArea", "AXTable", "AXOutline", "AXList", "AXWebArea", "AXMenu",
    "AXRadioGroup", "AXSplitGroup", "AXGroup", "AXStaticText", "AXHeading",
    "AXImage", "AXBrowser", "AXColumn"
  ]
  /// The app's actual keyboard focus for the snapshot being built. Many list cells report
  /// AXFocused=true whenever their list has focus, so per-element AXFocused is not trusted.
  private var snapshotFocusedElement: AXUIElement?
  /// Generic actions every row/cell exposes; they carry no task information.
  private let noiseActions: Set<String> = ["AXShowDefaultUI", "AXShowAlternateUI", "AXScrollToVisible"]

  private let ignoredRoles: Set<String> = [
    "AXScrollBar", "AXValueIndicator", "AXGrowArea", "AXSplitter"
  ]

  func markCancelled() {
    cancelLock.lock()
    _cancelled = true
    cancelLock.unlock()
    DispatchQueue.main.async { [weak self] in
      self?.cursorWindow?.hide()
    }
  }

  func clearCancelled() {
    cancelLock.lock()
    _cancelled = false
    cancelLock.unlock()
  }

  func checkNotCancelled() throws {
    cancelLock.lock()
    let c = _cancelled
    cancelLock.unlock()
    if c {
      throw NSError(domain: "OneActMac", code: 499, userInfo: [
        NSLocalizedDescriptionKey: "Session cancelled by user (Esc)."
      ])
    }
  }

  // MARK: Permissions & App Discovery

  func checkPermissions() -> [String: Any] {
    [
      "accessibility": AXIsProcessTrusted(),
      "screenRecording": CGPreflightScreenCaptureAccess(),
      "pid": Int(ProcessInfo.processInfo.processIdentifier),
      "bundleId": Bundle.main.bundleIdentifier ?? "(unbundled)",
      "executable": Bundle.main.executablePath ?? CommandLine.arguments.first ?? "",
      "platform": "darwin",
      "frontmostPID": Int(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0)
    ]
  }

  /// Read-only recorder metadata; never launches, restores or raises a window.
  func recordingMetadata(appQuery: String, elementIndex: Int?) throws -> [String: Any] {
    guard let app = findRunningApp(appQuery), let bundle = app.bundleIdentifier,
          let window = targetWindows[bundle], !isMinimized(window),
          let id = windowID(window, pid: app.processIdentifier), let frame = axFrame(window) else {
      throw NSError(domain: "1ActRecording", code: 1, userInfo: [NSLocalizedDescriptionKey: "Recorder needs a known non-minimized window; getAXState first"])
    }
    func rect(_ r: CGRect) -> [String: Double] { ["x": Double(r.minX), "y": Double(r.minY), "width": Double(r.width), "height": Double(r.height)] }
    var result: [String: Any] = ["windowId": Int(id), "windowFrame": rect(frame)]
    if let idx = elementIndex, let el = elementCache[bundle]?[idx] {
      if let r = axFrame(el.element) { result["elementBounds"] = rect(r); result["screenPoint"] = [Double(r.midX), Double(r.midY)]; result["windowPoint"] = [Double(r.midX-frame.minX), Double(r.midY-frame.minY)] }
      result["role"] = el.role
      result["label"] = axString(el.element, kAXTitleAttribute as String) ?? axString(el.element, kAXDescriptionAttribute as String) ?? ""
    }
    return result
  }

  func listApps() -> [[String: Any]] {
    let running = NSWorkspace.shared.runningApplications
    var byId: [String: [String: Any]] = [:]
    let windowMap = collectVisibleWindowsByPid()

    for app in running where app.activationPolicy == .regular {
      guard let bundleId = app.bundleIdentifier, !bundleId.isEmpty else { continue }
      let name = app.localizedName ?? bundleId
      let pid = Int(app.processIdentifier)
      byId[bundleId] = [
        "id": bundleId,
        "displayName": name,
        "isRunning": true,
        "pid": pid,
        "path": app.bundleURL?.path ?? "",
        "windows": windowMap[pid] ?? []
      ]
    }

    let fm = FileManager.default
    let appDirs = [
      "/Applications",
      "/System/Applications",
      "/System/Applications/Utilities",
      (NSHomeDirectory() as NSString).appendingPathComponent("Applications")
    ]
    for dir in appDirs {
      guard let items = try? fm.contentsOfDirectory(atPath: dir) else { continue }
      for item in items where item.hasSuffix(".app") {
        let fullPath = (dir as NSString).appendingPathComponent(item)
        guard let bundle = Bundle(path: fullPath),
              let bundleId = bundle.bundleIdentifier,
              byId[bundleId] == nil
        else { continue }
        let displayName =
          (bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
          ?? (bundle.object(forInfoDictionaryKey: "CFBundleName") as? String)
          ?? (item as NSString).deletingPathExtension
        byId[bundleId] = [
          "id": bundleId,
          "displayName": displayName,
          "isRunning": false,
          "path": fullPath
        ]
      }
    }

    return byId.values.sorted { a, b in
      let ar = (a["isRunning"] as? Bool) ?? false
      let br = (b["isRunning"] as? Bool) ?? false
      if ar != br { return ar }
      let an = (a["displayName"] as? String) ?? ""
      let bn = (b["displayName"] as? String) ?? ""
      return an.localizedCaseInsensitiveCompare(bn) == .orderedAscending
    }
  }

  private func collectVisibleWindowsByPid() -> [Int: [[String: Any]]] {
    var result: [Int: [[String: Any]]] = [:]
    guard let infoList = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
      return result
    }
    for win in infoList {
      let layer = (win[kCGWindowLayer as String] as? Int) ?? 0
      if layer != 0 { continue }
      guard let pid = win[kCGWindowOwnerPID as String] as? Int,
            let winId = win[kCGWindowNumber as String] as? Int
      else { continue }
      if let bounds = win[kCGWindowBounds as String] as? [String: Any],
         let w = bounds["Width"] as? Double, let h = bounds["Height"] as? Double,
         w < 100 || h < 50 {
        continue
      }
      result[pid, default: []].append([
        "id": winId,
        "app": (win[kCGWindowOwnerName as String] as? String) ?? "",
        "title": (win[kCGWindowName as String] as? String) ?? "",
        "bounds": win[kCGWindowBounds as String] ?? [:]
      ])
    }
    return result
  }

  private func findRunningApp(_ query: String) -> NSRunningApplication? {
    let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
    let qLower = q.lowercased()
    let running = NSWorkspace.shared.runningApplications
    if let m = running.first(where: { $0.bundleIdentifier?.lowercased() == qLower }) { return m }
    if let m = running.first(where: { $0.bundleURL?.path.lowercased() == qLower }) { return m }
    if let m = running.first(where: { ($0.localizedName ?? "").lowercased() == qLower }) { return m }
    let qNoExt = qLower.hasSuffix(".app") ? String(qLower.dropLast(4)) : qLower
    if let m = running.first(where: { ($0.localizedName ?? "").lowercased() == qNoExt }) { return m }
    if let m = running.first(where: { $0.activationPolicy == .regular && ($0.localizedName ?? "").lowercased().contains(qNoExt) }) { return m }
    return nil
  }

  private func findAppURL(_ query: String) -> URL? {
    let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
    if q.hasPrefix("/") && FileManager.default.fileExists(atPath: q) { return URL(fileURLWithPath: q) }
    if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: q) { return url }
    let all = listApps()
    let qLower = q.lowercased()
    let qNoExt = qLower.hasSuffix(".app") ? String(qLower.dropLast(4)) : qLower
    for entry in all {
      let id = ((entry["id"] as? String) ?? "").lowercased()
      let name = ((entry["displayName"] as? String) ?? "").lowercased()
      let path = (entry["path"] as? String) ?? ""
      if !path.isEmpty && (id == qLower || name == qLower || name == qNoExt) { return URL(fileURLWithPath: path) }
    }
    for entry in all {
      let name = ((entry["displayName"] as? String) ?? "").lowercased()
      let path = (entry["path"] as? String) ?? ""
      if !path.isEmpty && name.contains(qNoExt) { return URL(fileURLWithPath: path) }
    }
    return nil
  }

  /// Launches or locates target app WITHOUT bringing it to foreground unless explicitly requested.
  func ensureApp(_ query: String, activate: Bool = false) throws -> NSRunningApplication {
    try checkNotCancelled()
    if focusRestoreTarget == nil {
      if let front = NSWorkspace.shared.frontmostApplication,
         front.bundleIdentifier != Bundle.main.bundleIdentifier {
        focusRestoreTarget = front
      }
    }
    if let existing = findRunningApp(query) {
      if activate {
        existing.activate(options: [.activateAllWindows])
        usleep(120_000)
      }
      return existing
    }
    guard let url = findAppURL(query) else {
      throw NSError(domain: "OneActMac", code: 404, userInfo: [
        NSLocalizedDescriptionKey: "Application not found: '\(query)'. Try listApps() to see available bundle IDs or names."
      ])
    }
    let config = NSWorkspace.OpenConfiguration()
    config.activates = activate
    config.hides = false
    let sem = DispatchSemaphore(value: 0)
    var launched: NSRunningApplication?
    var launchErr: Error?
    NSWorkspace.shared.openApplication(at: url, configuration: config) { app, err in
      launched = app
      launchErr = err
      sem.signal()
    }
    _ = sem.wait(timeout: .now() + 10)
    if let err = launchErr { throw err }
    guard let app = launched ?? findRunningApp(query) else {
      throw NSError(domain: "OneActMac", code: 500, userInfo: [NSLocalizedDescriptionKey: "Failed to launch application: '\(query)'"])
    }
    for _ in 0..<25 {
      if app.isFinishedLaunching { break }
      usleep(100_000)
    }
    usleep(350_000)
    return app
  }

  /// Focus target app when user clicks the Computer Use PiP card (WITHOUT stopping AI!).
  func focusPresentation(presentationId: String) {
    guard presentationId.hasPrefix("app:") else { return }
    let bundleId = String(presentationId.dropFirst(4))
    guard let app = findRunningApp(bundleId) else { return }
    let axApp = AXUIElementCreateApplication(app.processIdentifier)
    if let window = targetWindows[bundleId] ?? orderedWindows(axApp).first {
      AXUIElementPerformAction(window, kAXRaiseAction as CFString)
    }
    app.activate(options: [.activateAllWindows])
  }

  /// `turn_ended` for Computer Use: hide floating cursor, restore focus if stolen, trigger 30s checkmark on PiP cards.
  func handleTurnEnded(status: String) {
    let session = currentSession
    var ids: [String] = []
    for id in activeAppPresentationIds {
      var users = appCardSessions[id] ?? []
      users.remove(session)
      if users.isEmpty { ids.append(id); appCardSessions[id] = nil } else { appCardSessions[id] = users }
    }
    activeAppPresentationIds.subtract(ids)
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      self.cursorWindow?.hide()
      for id in ids {
        if status == "completed" {
          self.pipStack?.completePresentation(presentationId: id)
        } else {
          self.pipStack?.removePresentation(presentationId: id)
        }
      }
    }
    focusRestoreTarget = nil
  }

  // MARK: PiP & Cursor Helpers

  private func ensurePipForApp(_ app: NSRunningApplication) {
    guard hudEnabled else { return }
    let bundleId = app.bundleIdentifier ?? "unknown"
    let presentationId = "app:\(bundleId)"
    let name = app.localizedName ?? bundleId
    let pid = app.processIdentifier
    let windowId = targetWindows[bundleId].flatMap { windowID($0, pid: pid) }
    activeAppPresentationIds.insert(presentationId)
    appCardSessions[presentationId, default: []].insert(currentSession)
    DispatchQueue.main.async { [weak self] in
      self?.pipStack?.upsertPresentation(presentationId: presentationId, mode: "app", title: name, base64: nil, pid: pid, windowId: windowId)
    }
  }

  private func animateCursors(bundleId: String, point: CGPoint, click: Bool) {
    guard hudEnabled else { return }
    let presentationId = "app:\(bundleId)"
    let winFrame = appWindowFrameCache[bundleId]
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      // Render the agent cursor inside the preview only; never over the user's desktop.
      if let f = winFrame, f.width > 1, f.height > 1 {
        let nx = Double((point.x - f.origin.x) / f.width)
        let ny = Double((point.y - f.origin.y) / f.height)
        self.pipStack?.updateCursor(presentationId: presentationId, nx: nx, ny: ny, click: click)
      }
    }
  }

  // MARK: AX State Capture

  func getAppState(appQuery: String, includeScreenshot: Bool, screenshotPath: String?) throws -> [String: Any] {
    try checkNotCancelled()
    guard AXIsProcessTrusted() else {
      throw NSError(domain: "OneActMac", code: 403, userInfo: [
        NSLocalizedDescriptionKey: "macOS Accessibility permission is not granted for 1Act.app. Enable 1Act in System Settings -> Privacy & Security -> Accessibility."
      ])
    }

    let app = try ensureApp(appQuery, activate: false)
    let bundleId = app.bundleIdentifier ?? appQuery
    let displayName = app.localizedName ?? bundleId
    let pid = app.processIdentifier
    let axApp = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(axApp, 1.0)
    var focusedRef: CFTypeRef?
    if AXUIElementCopyAttributeValue(axApp, kAXFocusedUIElementAttribute as CFString, &focusedRef) == .success,
       let ref = focusedRef, CFGetTypeID(ref) == AXUIElementGetTypeID() {
      snapshotFocusedElement = (ref as! AXUIElement)
    } else {
      snapshotFocusedElement = nil
    }
    defer { snapshotFocusedElement = nil }

    var cache: [Int: CachedElement] = [:]
    var nextId = 1
    var lines: [String] = []
    lines.append("App: \(displayName) (\(bundleId)) [pid=\(pid)]")

    var windows = orderedWindows(axApp)
    var modalFrameForCapture: CGRect?
    var noWindowReason: String?
    var restoreNote: String?
    // Only minimized windows: restore one in the background (AXMinimized=false keeps the app
    // inactive and the window behind the current front window on macOS 26), then treat it as a
    // normal visible window so screenshots, sheets and routed input work.
    if let first = windows.first, isMinimized(first), restoreWindowInBackground(first, app: app) {
      restoreNote = restoredNoteText(app: app)
      windows = orderedWindows(axApp)
    }
    // Keep the selected background window consistent across AX, input and capture.
    if let selected = targetWindows[bundleId],
       let i = windows.firstIndex(where: { CFEqual($0, selected) }),
       modalChildren(windows[0]).isEmpty,
       NSWorkspace.shared.frontmostApplication?.processIdentifier != pid {
      windows.insert(windows.remove(at: i), at: 0)
    }
    targetWindows[bundleId] = windows.first
    ensurePipForApp(app)

    if let note = restoreNote { lines.append(note) }
    if windows.isEmpty {
      let minimized = axElements(axApp, kAXWindowsAttribute).filter { axBool($0, kAXMinimizedAttribute) == true }
      if minimized.isEmpty {
        lines.append("  (no open window)")
        noWindowReason = "\(displayName) has no open window."
      } else {
        for win in minimized {
          lines.append("  (minimized) \"\(escapeText(axString(win, kAXTitleAttribute) ?? "(untitled)"))\"")
        }
        lines.append("  (all windows are minimized; 1Act does not restore them because that would bring the window to the front. Ask the user to restore one, then read the state again.)")
        noWindowReason = "all \(minimized.count) window(s) of \(displayName) are minimized; ask the user to restore one (1Act does not restore windows)."
      }
    } else {
      if let firstFrame = axFrame(windows[0]) {
        appWindowFrameCache[bundleId] = firstFrame
      }
      if isMinimized(windows[0]) {
        noWindowReason = "the only usable window of \(displayName) is minimized; macOS does not draw minimized windows, so there is nothing to capture. Accessibility reads and actions still work. 1Act does not restore windows (that would bring them to the front)."
      }
      var totalNodes = 0
      var visited = Set<AXUIElement>()
      let maxNodes = 600

      // A sheet/dialog (file picker, confirmation) blocks its window: show only the innermost
      // one, like the user sees it, instead of the whole window and other windows behind it.
      var modal: AXUIElement?
      var cursor = windows[0]
      for _ in 0..<4 {
        guard let next = modalChildren(cursor).last else { break }
        modal = next
        cursor = next
      }
      if let modal {
        let win = windows[0]
        modalFrameForCapture = visualFrame(of: modal, depth: 2)
        let winTitle = axString(win, kAXTitleAttribute) ?? "(untitled)"
        let frameStr = axFrame(win).map { "[\(Int($0.origin.x)), \(Int($0.origin.y)), \(Int($0.size.width)), \(Int($0.size.height))]" } ?? ""
        let focusedFlag = (axBool(win, kAXMainAttribute) == true) ? " (main)" : ""
        lines.append("Window 1: \"\(escapeText(winTitle))\" \(frameStr)\(focusedFlag)")
        let role = simplifyRole(axString(modal, kAXRoleAttribute) ?? "AXSheet", subrole: axString(modal, kAXSubroleAttribute))
        let label = firstNonEmpty(axString(modal, kAXTitleAttribute), axString(modal, kAXDescriptionAttribute), nil)
        var header = "  \(role)"
        if let label { header += " \"\(escapeText(truncate(label, 120)))\"" }
        if let ident = axString(modal, "AXIdentifier"), !ident.isEmpty, !ident.hasPrefix("_NS:") { header += " id=\"\(escapeText(ident))\"" }
        lines.append(header + " (modal: only this is shown; the window behind it is blocked until it closes)")
        walkAX(
          element: modal,
          window: modal,
          clipFrame: nil,
          depth: 2,
          maxDepth: 24,
          nextId: &nextId,
          totalNodes: &totalNodes,
          maxNodes: maxNodes,
          visited: &visited,
          cache: &cache,
          lines: &lines
        )
        if totalNodes >= maxNodes { lines.append("  ... (truncated at \(maxNodes) elements)") }
      }

      for (wIdx, win) in windows.prefix(6).enumerated() where modal == nil {
        let winTitle = axString(win, kAXTitleAttribute) ?? "(untitled)"
        let frame = axFrame(win)
        let frameStr = frame.map { "[\(Int($0.origin.x)), \(Int($0.origin.y)), \(Int($0.size.width)), \(Int($0.size.height))]" } ?? ""
        let focusedFlag = (axBool(win, kAXMainAttribute) == true) ? " (main)" : ""
        let minimizedFlag = isMinimized(win) ? " (minimized: accessibility actions only — no screenshots; keys limited to typing and Return)" : ""
        lines.append("Window \(wIdx + 1): \"\(escapeText(winTitle))\" \(frameStr)\(focusedFlag)\(minimizedFlag)")
        walkAX(
          element: win,
          window: win,
          clipFrame: nil,
          depth: 1,
          maxDepth: 24,
          nextId: &nextId,
          totalNodes: &totalNodes,
          maxNodes: maxNodes,
          visited: &visited,
          cache: &cache,
          lines: &lines
        )
        if totalNodes >= maxNodes {
          lines.append("  ... (truncated at \(maxNodes) elements)")
          break
        }
      }
    }

    elementCache[bundleId] = cache

    var result: [String: Any] = [
      "app": bundleId,
      "displayName": displayName,
      "pid": Int(pid),
      "text": lines.joined(separator: "\n"),
      "elementCount": cache.count
    ]

    if includeScreenshot {
      let outPath = screenshotPath ?? "/tmp/1act-app-\(pid)-\(Int(Date().timeIntervalSince1970 * 1000)).png"
      if let id = windows.first.flatMap({ windowID($0, pid: pid) }),
         let captured = WindowStreamCapture.captureSingleWindowPng(pid: pid, windowId: id, outputPath: outPath) {
        result["screenshotPath"] = captured
        // While a sheet/dialog blocks the window, the image shows only that modal (matches the AX scope).
        if let modalFrame = modalFrameForCapture, let windowFrame = windows.first.flatMap({ axFrame($0) }),
           WindowStreamCapture.cropPng(atPath: captured, windowFrame: windowFrame, to: modalFrame) {
          result["screenshotScope"] = "modal"
        }
      } else {
        result["screenshotError"] = noWindowReason ?? "Could not capture the selected window. Verify screen capture in 1Act setup."
      }
    }

    return result
  }

  private func walkAX(
    element: AXUIElement,
    window: AXUIElement,
    clipFrame: CGRect?,
    depth: Int,
    maxDepth: Int,
    nextId: inout Int,
    totalNodes: inout Int,
    maxNodes: Int,
    visited: inout Set<AXUIElement>,
    cache: inout [Int: CachedElement],
    lines: inout [String]
  ) {
    if depth > maxDepth || totalNodes >= maxNodes { return }
    // Count traversed nodes, including invisible wrappers, and deduplicate alternate AX paths.
    guard visited.insert(element).inserted else { return }
    guard let children = axChildren(element) else { return }

    for child in children {
      if totalNodes >= maxNodes { break }
      if visited.contains(child) { continue }
      let role = axString(child, kAXRoleAttribute) ?? ""
      if ignoredRoles.contains(role) { continue }
      let frame = axFrame(child)
      if let clip = clipFrame, let frame = frame, frame.width > 0, frame.height > 0, !clip.intersects(frame) { continue }
      totalNodes += 1

      let subrole = axString(child, kAXSubroleAttribute)
      let title = axString(child, kAXTitleAttribute)
      let desc = axString(child, kAXDescriptionAttribute)
      let value = axValueString(child)
      let placeholder = axString(child, kAXPlaceholderValueAttribute)
      let help = axString(child, kAXHelpAttribute)
      let enabled = axBool(child, kAXEnabledAttribute)
      let focused: Bool? = snapshotFocusedElement.map { CFEqual($0, child) }
      let selected = axBool(child, kAXSelectedAttribute)
      let actions = axActionNames(child)

      let isInteractive = interactiveRoles.contains(role) || actions.contains("AXPress")
      let hasText = !(title ?? "").isEmpty || !(desc ?? "").isEmpty || !(value ?? "").isEmpty || !(placeholder ?? "").isEmpty
      let isVisibleFrame = frame == nil || (frame!.size.width > 0 && frame!.size.height > 0)

      let shouldEmit: Bool
      if role == "AXCell" && !hasText && focused != true && selected != true {
        // Empty wrapper cell: its text is reported on the row / child text instead.
        shouldEmit = false
      } else if !isVisibleFrame && !isInteractive {
        shouldEmit = false
      } else if isInteractive {
        shouldEmit = true
      } else if role == "AXStaticText" || role == "AXHeading" {
        shouldEmit = hasText
      } else if structuralRoles.contains(role) {
        shouldEmit = hasText || role == "AXToolbar" || role == "AXTabGroup" || role == "AXWebArea" || role == "AXSheet" || role == "AXDialog"
      } else {
        shouldEmit = hasText
      }

      if shouldEmit {
        let shortRole = simplifyRole(role, subrole: subrole)
        let indent = String(repeating: "  ", count: depth)
        var parts: [String] = []

        if isInteractive || role == "AXStaticText" || role == "AXHeading" || role == "AXWebArea" || role == "AXScrollArea" {
          let id = nextId
          nextId += 1
          cache[id] = CachedElement(element: child, role: role, frame: frame, window: window)
          parts.append("[\(id)]")
        }

        parts.append(shortRole)
        var label = firstNonEmpty(title, desc, help)
        if label == nil, (value ?? "").isEmpty, role == "AXRow" || role == "AXOutlineRow" {
          label = firstDescendantText(child, depth: 3)
        }
        if let label = label { parts.append("\"\(escapeText(truncate(label, 120)))\"") }
        if let val = value, !val.isEmpty, val != label {
          parts.append("value=\"\(escapeText(truncate(val, 160)))\"")
        } else if let ph = placeholder, !ph.isEmpty, (value ?? "").isEmpty {
          parts.append("placeholder=\"\(escapeText(truncate(ph, 80)))\"")
        }

        var flags: [String] = []
        if enabled == false { flags.append("disabled") }
        if focused == true { flags.append("focused") }
        if selected == true { flags.append("selected") }
        if !flags.isEmpty { parts.append("(\(flags.joined(separator: ", ")))") }
        // Stable developer identifier (e.g. OKButton, CancelButton, PathTextField); survives
        // localization unlike titles. AppKit's auto-generated "_NS:" identifiers are noise.
        if let ident = axString(child, "AXIdentifier"), !ident.isEmpty, !ident.hasPrefix("_NS:"), ident.count <= 60 {
          parts.append("id=\"\(escapeText(ident))\"")
        }

        var extraActions = actions.filter { $0 != "AXPress" && $0 != "AXShowMenu" && $0.hasPrefix("AX") && !noiseActions.contains($0) }
          .map { String($0.dropFirst(2)) }
        if actions.contains("AXShowMenu") { extraActions.append("ShowMenu") }
        if !extraActions.isEmpty { parts.append("[actions: \(extraActions.prefix(4).joined(separator: ", "))]") }

        lines.append("\(indent)\(parts.joined(separator: " "))")
      }

      walkAX(
        element: child,
        window: (role == "AXSheet" || role == "AXDialog") ? child : window,
        clipFrame: (role == "AXScrollArea" || role == "AXBrowser") ? frame : clipFrame,
        depth: depth + 1,
        maxDepth: maxDepth,
        nextId: &nextId,
        totalNodes: &totalNodes,
        maxNodes: maxNodes,
        visited: &visited,
        cache: &cache,
        lines: &lines
      )
    }
  }

  private func simplifyRole(_ role: String, subrole: String?) -> String {
    let base = role.hasPrefix("AX") ? String(role.dropFirst(2)) : role
    let lower = base.prefix(1).lowercased() + base.dropFirst()
    if let sub = subrole, !sub.isEmpty, sub != "AXStandardWindow" && sub != "AXUnknown" {
      let s = sub.hasPrefix("AX") ? String(sub.dropFirst(2)) : sub
      if s.lowercased() != lower.lowercased() && (lower == "group" || lower == "button" || lower == "textField") {
        return "\(lower)(\(s))"
      }
    }
    return lower
  }

  // MARK: Actions (Background-First + Window-Targeted PostToPid)

  private func resolveCachedElement(appQuery: String, elementIndex: Int) throws -> (NSRunningApplication, CachedElement) {
    let app = try ensureApp(appQuery, activate: false)
    let bundleId = app.bundleIdentifier ?? appQuery
    guard let map = elementCache[bundleId], let cached = map[elementIndex] else {
      throw NSError(domain: "OneActMac", code: 404, userInfo: [
        NSLocalizedDescriptionKey: "Element index \(elementIndex) not found for \(bundleId). Call getAXState() first."
      ])
    }
    return (app, cached)
  }

  private func primaryWindowId(for pid: pid_t) -> Int64? {
    let app = NSRunningApplication(processIdentifier: pid)
    let window = app?.bundleIdentifier.flatMap { targetWindows[$0] }
      ?? orderedWindows(AXUIElementCreateApplication(pid)).first
    return window.flatMap { windowID($0, pid: pid) }.map(Int64.init)
  }

  private func modalChildren(_ window: AXUIElement) -> [AXUIElement] {
    axElements(window, "AXSheets") + axElements(window, "AXChildren").filter {
      let role = axString($0, kAXRoleAttribute) ?? ""
      return role == "AXSheet" || role == "AXDialog"
    }
  }

  private func orderedWindows(_ axApp: AXUIElement) -> [AXUIElement] {
    let windows = axElements(axApp, kAXWindowsAttribute).filter {
      guard let frame = axFrame($0) else { return true }
      return frame.width >= 100 && frame.height >= 50
    }
    func rank(_ window: AXUIElement) -> Int {
      // Minimized windows stay usable through accessibility actions, but a visible window wins.
      if axBool(window, kAXMinimizedAttribute) == true { return -1 }
      if !modalChildren(window).isEmpty { return 3 }
      if axBool(window, kAXFocusedAttribute) == true { return 2 }
      if axBool(window, kAXMainAttribute) == true { return 1 }
      return 0
    }
    return windows.enumerated().sorted {
      let a = rank($0.element), b = rank($1.element)
      return a == b ? $0.offset < $1.offset : a > b
    }.map(\.element)
  }

  private func windowCandidates(pid: pid_t) -> [WindowIdentity.Candidate] {
    let candidates = collectVisibleWindowsByPid()[Int(pid)] ?? []
    return candidates.compactMap { item -> WindowIdentity.Candidate? in
      guard let id = item["id"] as? Int, let bounds = item["bounds"] as? [String: Any],
            let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { return nil }
      return WindowIdentity.Candidate(id: CGWindowID(id), title: item["title"] as? String ?? "", frame: rect)
    }
  }

  /// Match public AX and CG frames; never guess by the first process window.
  private func windowID(_ window: AXUIElement, pid: pid_t) -> CGWindowID? {
    guard let frame = axFrame(window) else { return nil }
    return WindowIdentity.choose(frame: frame, title: axString(window, kAXTitleAttribute) ?? "", candidates: windowCandidates(pid: pid))
  }

  /// Input routing only: exact match first, then a unique containing window for in-window dialogs.
  private func inputWindowID(_ window: AXUIElement, pid: pid_t) -> CGWindowID? {
    if let id = windowID(window, pid: pid) { return id }
    guard let frame = axFrame(window) else { return nil }
    return WindowIdentity.chooseContaining(frame: frame, candidates: windowCandidates(pid: pid))
  }

  private func prepareInput(_ app: NSRunningApplication, window: AXUIElement? = nil, foreground: Bool) throws {
    let bundleId = app.bundleIdentifier ?? ""
    let windows = orderedWindows(AXUIElementCreateApplication(app.processIdentifier))
    let selected = window ?? windows.first(where: { !modalChildren($0).isEmpty })
      ?? targetWindows[bundleId] ?? windows.first
    if let selected = selected {
      targetWindows[bundleId] = selected
      appWindowFrameCache[bundleId] = axFrame(selected)

    }
    guard !foreground else {
      throw NSError(domain: "OneActMac", code: 409, userInfo: [NSLocalizedDescriptionKey: "Foreground input is disabled. 1Act never activates an app as an input fallback."])
    }
    guard var inputWindow = selected else {
      throw NSError(domain: "OneActMac", code: 404, userInfo: [NSLocalizedDescriptionKey: "No observed input window. Read the app state first."])
    }
    for _ in 0..<4 {
      guard let modal = modalChildren(inputWindow).last else { break }
      inputWindow = modal
    }
    guard let id = inputWindowID(inputWindow, pid: app.processIdentifier) else {
      throw NSError(domain: "OneActMac", code: 409, userInfo: [NSLocalizedDescriptionKey: "Could not identify the exact background input window. No input was sent."])
    }
    inputDestination = try backgroundInput.prepare(pid: app.processIdentifier, windowId: id)
  }

  private func postEvent(_ event: CGEvent?, pid: pid_t, windowId: Int64? = nil, foreground: Bool) {
    guard let ev = event else { return }
    guard !foreground, let destination = inputDestination else { return }
    backgroundInput.post(ev, to: destination)
  }

  func click(
    appQuery: String,
    elementIndex: Int?,
    x: Double?,
    y: Double?,
    mouseButton: String,
    clickCount: Int,
    key: String?,
    durationMs: Int?,
    foreground: Bool = false
  ) throws {
    try checkNotCancelled()
    let app = try ensureApp(appQuery, activate: false)
    let bundleId = app.bundleIdentifier ?? appQuery
    let pid = app.processIdentifier
    var wid = primaryWindowId(for: pid)
    ensurePipForApp(app)

    let isPlainLeftSingle = (mouseButton == "left" || mouseButton == "l") && clickCount == 1 && key == nil && (durationMs ?? 0) == 0

    var targetPoint: CGPoint?
    if let idx = elementIndex {
      guard let cached = elementCache[bundleId]?[idx] else {
        throw NSError(domain: "OneActMac", code: 404, userInfo: [
          NSLocalizedDescriptionKey: "Element index \(idx) not found for \(bundleId). Call getAXState() first."
        ])
      }
      if isMinimized(cached.window) {
        guard !foreground else { throw minimizedError("Foreground input") }
        targetWindows[bundleId] = cached.window
        let actions = axActionNames(cached.element)
        if isPlainLeftSingle, actions.contains("AXPress"),
           AXUIElementPerformAction(cached.element, kAXPressAction as CFString) == .success {
          usleep(130_000)
          return
        }
        let textRoles: Set<String> = ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"]
        if isPlainLeftSingle, textRoles.contains(cached.role),
           AXUIElementSetAttributeValue(cached.element, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success {
          return
        }
        throw minimizedError("Clicking element \(idx)")
      }
      try prepareInput(app, window: cached.window, foreground: foreground)
      wid = windowID(cached.window, pid: pid).map(Int64.init)
      if let liveFrame = axFrame(cached.element) ?? cached.frame {
        targetPoint = CGPoint(x: liveFrame.midX, y: liveFrame.midY)
        animateCursors(bundleId: bundleId, point: targetPoint!, click: true)
      }
      if isPlainLeftSingle {
        let actions = axActionNames(cached.element)
        if actions.contains("AXPress") {
          usleep(220_000)
          try checkNotCancelled()
          let err = AXUIElementPerformAction(cached.element, kAXPressAction as CFString)
          if err == .success {
            usleep(130_000)
            return
          }
        }
      }
      if targetPoint == nil {
        throw NSError(domain: "OneActMac", code: 422, userInfo: [NSLocalizedDescriptionKey: "Element \(idx) has no clickable screen frame and AXPress failed."])
      }
    } else if let px = x, let py = y {
      try prepareInput(app, foreground: foreground)
      wid = primaryWindowId(for: pid)
      targetPoint = CGPoint(x: px, y: py)
      animateCursors(bundleId: bundleId, point: targetPoint!, click: true)
    } else {
      throw NSError(domain: "OneActMac", code: 400, userInfo: [NSLocalizedDescriptionKey: "click requires elementIndex or [x, y]."])
    }

    guard let pt = targetPoint else { return }
    usleep(220_000)
    try checkNotCancelled()

    let (downType, upType, button): (CGEventType, CGEventType, CGMouseButton)
    switch mouseButton.lowercased() {
    case "right", "r": (downType, upType, button) = (.rightMouseDown, .rightMouseUp, .right)
    case "middle", "m": (downType, upType, button) = (.otherMouseDown, .otherMouseUp, .center)
    default: (downType, upType, button) = (.leftMouseDown, .leftMouseUp, .left)
    }

    let (flags, holdKeyCode) = parseKeyChord(key)
    if let hk = holdKeyCode {
      postKeyEvent(keyCode: hk, flags: flags, down: true, pid: pid, foreground: foreground)
      usleep(20_000)
    }

    let holdUs = UInt32(max(0, min(durationMs ?? 0, 30_000))) * 1000
    for c in 1...max(1, clickCount) {
      let down = CGEvent(mouseEventSource: eventSource, mouseType: downType, mouseCursorPosition: pt, mouseButton: button)
      down?.setIntegerValueField(.mouseEventClickState, value: Int64(c))
      down?.flags = flags
      postEvent(down, pid: pid, windowId: wid, foreground: foreground)
      if holdUs > 0 { usleep(holdUs) } else { usleep(25_000) }

      let up = CGEvent(mouseEventSource: eventSource, mouseType: upType, mouseCursorPosition: pt, mouseButton: button)
      up?.setIntegerValueField(.mouseEventClickState, value: Int64(c))
      up?.flags = flags
      postEvent(up, pid: pid, windowId: wid, foreground: foreground)
      usleep(35_000)
    }

    if let hk = holdKeyCode {
      postKeyEvent(keyCode: hk, flags: flags, down: false, pid: pid, foreground: foreground)
    }
    usleep(120_000)
  }

  func drag(appQuery: String, fromX: Double, fromY: Double, toX: Double, toY: Double, foreground: Bool = false) throws {
    try checkNotCancelled()
    let app = try ensureApp(appQuery, activate: false)
    try prepareInput(app, foreground: foreground)
    let bundleId = app.bundleIdentifier ?? appQuery
    let pid = app.processIdentifier
    let wid = primaryWindowId(for: pid)
    ensurePipForApp(app)

    let start = CGPoint(x: fromX, y: fromY)
    let end = CGPoint(x: toX, y: toY)
    animateCursors(bundleId: bundleId, point: start, click: false)
    usleep(200_000)

    postEvent(CGEvent(mouseEventSource: eventSource, mouseType: .leftMouseDown, mouseCursorPosition: start, mouseButton: .left), pid: pid, windowId: wid, foreground: foreground)
    usleep(40_000)
    animateCursors(bundleId: bundleId, point: end, click: false)

    let steps = 12
    for i in 1...steps {
      try checkNotCancelled()
      let t = Double(i) / Double(steps)
      let pt = CGPoint(x: fromX + (toX - fromX) * t, y: fromY + (toY - fromY) * t)
      postEvent(CGEvent(mouseEventSource: eventSource, mouseType: .leftMouseDragged, mouseCursorPosition: pt, mouseButton: .left), pid: pid, windowId: wid, foreground: foreground)
      usleep(18_000)
    }
    postEvent(CGEvent(mouseEventSource: eventSource, mouseType: .leftMouseUp, mouseCursorPosition: end, mouseButton: .left), pid: pid, windowId: wid, foreground: foreground)
    usleep(120_000)
  }

  func scroll(appQuery: String, elementIndex: Int?, x: Double?, y: Double?, direction: String, pages: Double, foreground: Bool = false) throws {
    try checkNotCancelled()
    let app = try ensureApp(appQuery, activate: false)
    let bundleId = app.bundleIdentifier ?? appQuery
    let pid = app.processIdentifier
    let wid = primaryWindowId(for: pid)
    ensurePipForApp(app)

    var pt: CGPoint?
    if let idx = elementIndex {
      guard let cached = elementCache[bundleId]?[idx] else {
        throw NSError(domain: "OneActMac", code: 404, userInfo: [NSLocalizedDescriptionKey: "Element index \(idx) not found."])
      }
      try prepareInput(app, window: cached.window, foreground: foreground)
      if let f = axFrame(cached.element) ?? cached.frame { pt = CGPoint(x: f.midX, y: f.midY) }
    } else if let px = x, let py = y {
      try prepareInput(app, foreground: foreground)
      pt = CGPoint(x: px, y: py)
    } else {
      throw NSError(domain: "OneActMac", code: 400, userInfo: [NSLocalizedDescriptionKey: "scroll requires an observed element or coordinates."])
    }

    if let p = pt {
      animateCursors(bundleId: bundleId, point: p, click: false)
      usleep(150_000)
    }

    let totalPixels = Int32(max(40.0, pages * 360.0))
    let chunks: Int32 = 6
    let step = max(10, totalPixels / chunks)
    var dy: Int32 = 0
    var dx: Int32 = 0
    switch direction.lowercased() {
    case "down", "d": dy = -step
    case "up", "u": dy = step
    case "right", "r": dx = -step
    case "left", "l": dx = step
    default: throw NSError(domain: "OneActMac", code: 400, userInfo: [NSLocalizedDescriptionKey: "Invalid direction: \(direction)"])
    }

    for _ in 0..<chunks {
      try checkNotCancelled()
      let ev = CGEvent(scrollWheelEvent2Source: eventSource, units: .pixel, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0)
      if let p = pt { ev?.location = p }
      postEvent(ev, pid: pid, windowId: wid, foreground: foreground)
      usleep(25_000)
    }
    usleep(120_000)
  }

  func setValue(appQuery: String, elementIndex: Int, value: String) throws {
    try checkNotCancelled()
    let (app, cached) = try resolveCachedElement(appQuery: appQuery, elementIndex: elementIndex)
    let bundleId = app.bundleIdentifier ?? appQuery
    ensurePipForApp(app)
    if let f = axFrame(cached.element) ?? cached.frame {
      animateCursors(bundleId: bundleId, point: CGPoint(x: f.midX, y: f.midY), click: true)
      usleep(180_000)
    }
    AXUIElementSetAttributeValue(cached.element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    let err = AXUIElementSetAttributeValue(cached.element, kAXValueAttribute as CFString, value as CFTypeRef)
    if err != .success {
      try click(appQuery: appQuery, elementIndex: elementIndex, x: nil, y: nil, mouseButton: "left", clickCount: 1, key: nil, durationMs: nil, foreground: false)
      try pressKey(appQuery: appQuery, key: "super+a", durationMs: nil, foreground: false)
      try paste(appQuery: appQuery, text: value, format: "text", foreground: false)
    }
    usleep(120_000)
  }

  func selectText(appQuery: String, elementIndex: Int, text: String, prefix: String?, suffix: String?, selectionType: String) throws {
    try checkNotCancelled()
    let (app, cached) = try resolveCachedElement(appQuery: appQuery, elementIndex: elementIndex)
    ensurePipForApp(app)
    guard let fullValue = axValueString(cached.element) else {
      throw NSError(domain: "OneActMac", code: 422, userInfo: [NSLocalizedDescriptionKey: "Element \(elementIndex) has no readable text value."])
    }
    let outerRange = (fullValue as NSString).range(of: (prefix ?? "") + text + (suffix ?? ""))
    guard outerRange.location != NSNotFound else {
      throw NSError(domain: "OneActMac", code: 404, userInfo: [NSLocalizedDescriptionKey: "Text not found in element \(elementIndex)."])
    }
    let start = outerRange.location + ((prefix ?? "") as NSString).length
    let len = (text as NSString).length
    var cfRange: CFRange
    switch selectionType {
    case "cursor_before": cfRange = CFRange(location: start, length: 0)
    case "cursor_after": cfRange = CFRange(location: start + len, length: 0)
    default: cfRange = CFRange(location: start, length: len)
    }
    AXUIElementSetAttributeValue(cached.element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    if let axVal = AXValueCreate(.cfRange, &cfRange) {
      AXUIElementSetAttributeValue(cached.element, kAXSelectedTextRangeAttribute as CFString, axVal)
    }
    usleep(80_000)
  }

  func performSecondaryAction(appQuery: String, elementIndex: Int, action: String) throws {
    try checkNotCancelled()
    let (app, cached) = try resolveCachedElement(appQuery: appQuery, elementIndex: elementIndex)
    let bundleId = app.bundleIdentifier ?? appQuery
    ensurePipForApp(app)
    if let f = axFrame(cached.element) ?? cached.frame {
      animateCursors(bundleId: bundleId, point: CGPoint(x: f.midX, y: f.midY), click: true)
      usleep(180_000)
    }
    let available = axActionNames(cached.element)
    let norm = action.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let axAction = available.first(where: {
      $0.caseInsensitiveCompare(norm) == .orderedSame || $0.caseInsensitiveCompare("AX\(norm)") == .orderedSame
    }) else {
      throw NSError(domain: "OneActMac", code: 400, userInfo: [
        NSLocalizedDescriptionKey: "Action '\(action)' not exposed. Available: \(available.joined(separator: ", "))"
      ])
    }
    let err = AXUIElementPerformAction(cached.element, axAction as CFString)
    if err != .success {
      throw NSError(domain: "OneActMac", code: 500, userInfo: [NSLocalizedDescriptionKey: "AXError \(err.rawValue)"])
    }
    usleep(120_000)
  }

  func pressKey(appQuery: String, key: String, durationMs: Int?, foreground: Bool = false) throws {
    try checkNotCancelled()
    let app = try ensureApp(appQuery, activate: false)
    if minimizedInputWindow(app) != nil {
      let k = key.lowercased()
      guard k == "return" || k == "enter" || k == "kp_enter",
            let field = focusedElement(app),
            AXUIElementPerformAction(field, "AXConfirm" as CFString) == .success else {
        throw minimizedError("Key '\(key)'")
      }
      ensurePipForApp(app)
      return
    }
    try prepareInput(app, foreground: foreground)
    let pid = app.processIdentifier
    ensurePipForApp(app)
    let (flags, keyCodeOpt) = parseKeyChord(key)
    guard let keyCode = keyCodeOpt else {
      throw NSError(domain: "OneActMac", code: 400, userInfo: [NSLocalizedDescriptionKey: "Unsupported key: '\(key)'"])
    }
    let holdUs = UInt32(max(0, min(durationMs ?? 0, 30_000))) * 1000
    withModifiers(flags, pid: pid, foreground: foreground) {
      postKeyEvent(keyCode: keyCode, flags: flags, down: true, pid: pid, foreground: foreground)
      if holdUs > 0 { usleep(holdUs) } else { usleep(25_000) }
      postKeyEvent(keyCode: keyCode, flags: flags, down: false, pid: pid, foreground: foreground)
    }
    usleep(100_000)
  }

  func typeText(appQuery: String, text: String, foreground: Bool = false) throws {
    try checkNotCancelled()
    let app = try ensureApp(appQuery, activate: false)
    if minimizedInputWindow(app) != nil {
      // No window to receive key events: write into the focused field (replaces its value).
      guard let field = focusedElement(app),
            AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, text as CFTypeRef) == .success else {
        throw minimizedError("Typing (no settable focused field)")
      }
      ensurePipForApp(app)
      return
    }
    try prepareInput(app, foreground: foreground)
    let pid = app.processIdentifier
    ensurePipForApp(app)
    let utf16 = Array(text.utf16)
    var offset = 0
    while offset < utf16.count {
      try checkNotCancelled()
      var end = min(offset + 16, utf16.count)
      if end < utf16.count && (0xD800...0xDBFF).contains(utf16[end - 1]) { end -= 1 }
      var slice = Array(utf16[offset..<end])
      let down = CGEvent(keyboardEventSource: eventSource, virtualKey: 0, keyDown: true)
      down?.keyboardSetUnicodeString(stringLength: slice.count, unicodeString: &slice)
      postEvent(down, pid: pid, foreground: foreground)
      let up = CGEvent(keyboardEventSource: eventSource, virtualKey: 0, keyDown: false)
      up?.keyboardSetUnicodeString(stringLength: slice.count, unicodeString: &slice)
      postEvent(up, pid: pid, foreground: foreground)
      usleep(15_000)
      offset = end
    }
    usleep(100_000)
  }

  func paste(appQuery: String, text: String, format: String, foreground: Bool = false) throws {
    try checkNotCancelled()
    // Plain text can be delivered directly to the routed input process. A remote
    // ViewBridge paste may read the shared pasteboard only after we have restored
    // it, inserting the user's old clipboard instead. Direct Unicode delivery
    // avoids that race entirely and leaves the user's pasteboard untouched.
    if format != "html" {
      try typeText(appQuery: appQuery, text: text, foreground: foreground)
      return
    }
    let app = try ensureApp(appQuery, activate: false)
    try prepareInput(app, foreground: foreground)
    let pid = app.processIdentifier
    ensurePipForApp(app)
    let pb = NSPasteboard.general

    var savedItems: [[NSPasteboard.PasteboardType: Data]] = []
    if let items = pb.pasteboardItems {
      for item in items {
        var dict: [NSPasteboard.PasteboardType: Data] = [:]
        for t in item.types {
          if let data = item.data(forType: t) { dict[t] = data }
        }
        if !dict.isEmpty { savedItems.append(dict) }
      }
    }

    pb.clearContents()
    if format == "html" {
      pb.setString(text, forType: .html)
      pb.setString(text, forType: .string)
    } else {
      pb.setString(text, forType: .string)
    }
    let pasteChangeCount = pb.changeCount
    defer {
      // Do not overwrite something the user copied while the paste was running.
      if pb.changeCount == pasteChangeCount {
        pb.clearContents()
        let restored: [NSPasteboardItem] = savedItems.map { dict in
          let item = NSPasteboardItem()
          for (t, data) in dict { item.setData(data, forType: t) }
          return item
        }
        if !restored.isEmpty { pb.writeObjects(restored) }
      }
    }
    withModifiers(.maskCommand, pid: pid, foreground: foreground) {
      postKeyEvent(keyCode: 9, flags: .maskCommand, down: true, pid: pid, foreground: foreground)
      usleep(25_000)
      postKeyEvent(keyCode: 9, flags: .maskCommand, down: false, pid: pid, foreground: foreground)
    }
    usleep(250_000)
  }

  // MARK: Keycode & AX Helpers

  private func withModifiers(_ flags: CGEventFlags, pid: pid_t, foreground: Bool, body: () -> Void) {
    let modifiers: [(CGEventFlags, CGKeyCode)] = [(.maskCommand, 55), (.maskControl, 59), (.maskAlternate, 58), (.maskShift, 56)]
    let pressed = modifiers.filter { flags.contains($0.0) }
    var current: CGEventFlags = []
    func transition(_ code: CGKeyCode, down: Bool) {
      let event = CGEvent(keyboardEventSource: eventSource, virtualKey: code, keyDown: down)
      event?.type = .flagsChanged
      event?.flags = current
      postEvent(event, pid: pid, foreground: foreground)
      usleep(12_000)
    }
    for (flag, code) in pressed {
      current.insert(flag)
      transition(code, down: true)
    }
    defer {
      for (flag, code) in pressed.reversed() {
        current.remove(flag)
        transition(code, down: false)
      }
    }
    body()
  }

  private func postKeyEvent(keyCode: CGKeyCode, flags: CGEventFlags, down: Bool, pid: pid_t, foreground: Bool) {
    let ev = CGEvent(keyboardEventSource: eventSource, virtualKey: keyCode, keyDown: down)
    ev?.flags = flags
    postEvent(ev, pid: pid, foreground: foreground)
  }

  private func parseKeyChord(_ raw: String?) -> (CGEventFlags, CGKeyCode?) {
    guard let raw = raw, !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return ([], nil) }
    let tokens = raw.split(separator: "+").map { String($0).trimmingCharacters(in: .whitespaces) }
    var flags: CGEventFlags = []
    var mainKey: CGKeyCode?
    for token in tokens {
      switch token.lowercased() {
      case "super", "cmd", "command", "meta": flags.insert(.maskCommand)
      case "ctrl", "control": flags.insert(.maskControl)
      case "alt", "option": flags.insert(.maskAlternate)
      case "shift": flags.insert(.maskShift)
      default:
        let (code, needsShift) = lookupKeyCode(token)
        if needsShift { flags.insert(.maskShift) }
        mainKey = code
      }
    }
    return (flags, mainKey)
  }

  private func lookupKeyCode(_ token: String) -> (CGKeyCode?, Bool) {
    let lower = token.lowercased()
    let named: [String: CGKeyCode] = [
      "return": 36, "enter": 36, "tab": 48, "space": 49, "backspace": 51,
      "delete": 117, "escape": 53, "esc": 53,
      "left": 123, "right": 124, "down": 125, "up": 126,
      "home": 115, "end": 119, "page_up": 116, "pageup": 116, "page_down": 121, "pagedown": 121,
      "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97,
      "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
      "kp_0": 82, "kp_1": 83, "kp_2": 84, "kp_3": 85, "kp_4": 86,
      "kp_5": 87, "kp_6": 88, "kp_7": 89, "kp_8": 91, "kp_9": 92,
      "kp_enter": 76, "kp_add": 69, "kp_subtract": 78, "kp_multiply": 67, "kp_divide": 75,
      "minus": 27, "equal": 24, "plus": 24, "comma": 43, "period": 47, "slash": 44,
      "semicolon": 41, "apostrophe": 39, "grave": 50, "backslash": 42, "bracketleft": 33, "bracketright": 30
    ]
    if let code = named[lower] { return (code, lower == "plus") }
    if token.count == 1, let ch = token.first {
      let map: [Character: CGKeyCode] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
        "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19,
        "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28,
        "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "l": 37, "j": 38,
        "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "`": 50, " ": 49
      ]
      let shifted: [Character: CGKeyCode] = [
        "!": 18, "@": 19, "#": 20, "$": 21, "%": 23, "^": 22, "&": 26, "*": 28,
        "(": 25, ")": 29, "_": 27, "+": 24, "{": 33, "}": 30, "|": 42, ":": 41,
        "\"": 39, "<": 43, ">": 47, "?": 44, "~": 50
      ]
      if let code = shifted[ch] { return (code, true) }
      if let code = map[Character(String(ch).lowercased())] { return (code, ch.isUppercase) }
    }
    return (nil, false)
  }

  private func axChildren(_ el: AXUIElement) -> [AXUIElement]? {
    let role = axString(el, kAXRoleAttribute) ?? ""
    var children = axElements(el, kAXChildrenAttribute)
    if ["AXBrowser", "AXColumn", "AXScrollArea", "AXList", "AXTable", "AXOutline"].contains(role) {
      children = axElements(el, kAXVisibleChildrenAttribute) + children
        + axElements(el, "AXVisibleColumns") + axElements(el, "AXVisibleRows")
        + axElements(el, kAXColumnsAttribute) + axElements(el, kAXRowsAttribute)
        + axElements(el, "AXContents")
    }
    var seen = Set<AXUIElement>()
    children = (modalChildren(el) + children).filter { seen.insert($0).inserted }
    return children.isEmpty ? nil : children
  }

  private func axElements(_ el: AXUIElement, _ attribute: String) -> [AXUIElement] {
    var ref: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, attribute as CFString, &ref) == .success else { return [] }
    return ref as? [AXUIElement] ?? []
  }
  private func axString(_ el: AXUIElement, _ attr: String) -> String? {
    var ref: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, attr as CFString, &ref) == .success else { return nil }
    return ref as? String
  }
  private func axBool(_ el: AXUIElement, _ attr: String) -> Bool? {
    var ref: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, attr as CFString, &ref) == .success else { return nil }
    if let b = ref as? Bool { return b }
    if let n = ref as? NSNumber { return n.boolValue }
    return nil
  }
  private func axValueString(_ el: AXUIElement) -> String? {
    var ref: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, kAXValueAttribute as CFString, &ref) == .success, let v = ref else { return nil }
    if let s = v as? String { return s }
    if let n = v as? NSNumber { return n.stringValue }
    return nil
  }
  private func axFrame(_ el: AXUIElement) -> CGRect? {
    var posRef: CFTypeRef?, sizeRef: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, kAXPositionAttribute as CFString, &posRef) == .success,
          AXUIElementCopyAttributeValue(el, kAXSizeAttribute as CFString, &sizeRef) == .success,
          let posVal = posRef, let sizeVal = sizeRef,
          CFGetTypeID(posVal) == AXValueGetTypeID(), CFGetTypeID(sizeVal) == AXValueGetTypeID()
    else { return nil }
    var pos = CGPoint.zero, size = CGSize.zero
    guard AXValueGetValue(posVal as! AXValue, .cgPoint, &pos), AXValueGetValue(sizeVal as! AXValue, .cgSize, &size) else { return nil }
    return CGRect(origin: pos, size: size)
  }
  private func axActionNames(_ el: AXUIElement) -> [String] {
    var arr: CFArray?
    guard AXUIElementCopyActionNames(el, &arr) == .success, let names = arr as? [String] else { return [] }
    return names
  }
  private var frontBeforeRestore: pid_t?

  /// Un-minimizes a window without activating its app. Returns true once it is no longer minimized.
  private func restoreWindowInBackground(_ window: AXUIElement, app: NSRunningApplication) -> Bool {
    frontBeforeRestore = NSWorkspace.shared.frontmostApplication?.processIdentifier
    guard AXUIElementSetAttributeValue(window, kAXMinimizedAttribute as CFString, kCFBooleanFalse) == .success else { return false }
    var restored = false
    for _ in 0..<40 {  // the Dock animation takes ~0.3-0.6 s
      if !isMinimized(window), windowID(window, pid: app.processIdentifier) != nil {
        restored = true
        break
      }
      usleep(25_000)
    }
    if !restored { restored = !isMinimized(window) }
    // The restored window may be ordered above other apps (observed on macOS 26) even though its
    // app stays inactive. Re-raise the already-front app's windows, bottom-up to keep their order,
    // so the target ends up behind again. This acts only on the app the user is already using.
    if restored, let frontPid = frontBeforeRestore, frontPid != app.processIdentifier,
       frontPid != ProcessInfo.processInfo.processIdentifier {
      usleep(80_000)
      let frontWindows = axElements(AXUIElementCreateApplication(frontPid), kAXWindowsAttribute)
        .filter { !isMinimized($0) }
      for w in frontWindows.reversed() { AXUIElementPerformAction(w, kAXRaiseAction as CFString) }
      usleep(60_000)
    }
    return restored
  }

  private func restoredNoteText(app: NSRunningApplication) -> String {
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    if front == app.processIdentifier && frontBeforeRestore != app.processIdentifier {
      return "  (restored a minimized window from the Dock, but \(app.localizedName ?? "the app") became the frontmost app — report this as a foreground intrusion)"
    }
    return "  (restored a minimized window from the Dock in the background; the frontmost app did not change)"
  }

  private func isMinimized(_ window: AXUIElement) -> Bool {
    axBool(window, kAXMinimizedAttribute) == true
  }

  /// The window input would go to, if it is minimized (no WindowServer window to route events to).
  private func minimizedInputWindow(_ app: NSRunningApplication) -> AXUIElement? {
    let bundleId = app.bundleIdentifier ?? ""
    let windows = orderedWindows(AXUIElementCreateApplication(app.processIdentifier))
    let selected = targetWindows[bundleId] ?? windows.first
    guard let window = selected, isMinimized(window) else { return nil }
    return window
  }

  private func focusedElement(_ app: NSRunningApplication) -> AXUIElement? {
    var ref: CFTypeRef?
    guard AXUIElementCopyAttributeValue(AXUIElementCreateApplication(app.processIdentifier), kAXFocusedUIElementAttribute as CFString, &ref) == .success,
          let value = ref, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
  }

  private func minimizedError(_ what: String) -> NSError {
    NSError(domain: "OneActMac", code: 409, userInfo: [NSLocalizedDescriptionKey:
      "\(what) is not possible while the window is minimized (no event target). Accessibility press/focus, typing into the focused field and Return work; otherwise ask the user to restore the window. No input was sent."])
  }

  /// Remote (XPC-hosted) sheets such as the file picker can report a frame smaller than what is
  /// drawn; the union with their children's frames covers the visible panel including its buttons.
  private func visualFrame(of element: AXUIElement, depth: Int) -> CGRect? {
    var result = axFrame(element).flatMap { $0.width > 0 && $0.height > 0 ? $0 : nil }
    guard depth > 0, let children = axChildren(element) else { return result }
    for child in children {
      if let f = visualFrame(of: child, depth: depth - 1) {
        result = result.map { $0.union(f) } ?? f
      }
    }
    return result
  }

  /// Text of the first static text / labelled descendant, used to label textless rows.
  private func firstDescendantText(_ element: AXUIElement, depth: Int) -> String? {
    guard depth > 0, let children = axChildren(element) else { return nil }
    for child in children {
      if let text = firstNonEmpty(axString(child, kAXTitleAttribute), axString(child, kAXDescriptionAttribute), axValueString(child)) {
        return text
      }
      if let nested = firstDescendantText(child, depth: depth - 1) { return nested }
    }
    return nil
  }

  private func firstNonEmpty(_ values: String?...) -> String? {
    for v in values {
      if let s = v?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty { return s }
    }
    return nil
  }
  private func escapeText(_ s: String) -> String {
    s.replacingOccurrences(of: "\n", with: "\\n").replacingOccurrences(of: "\r", with: "").replacingOccurrences(of: "\"", with: "\\\"")
  }
  private func truncate(_ s: String, _ maxLen: Int) -> String {
    s.count <= maxLen ? s : String(s.prefix(maxLen)) + "…"
  }
}
