import UserNotifications
import Cocoa
import Darwin
import Foundation

struct LaunchConfig {
  var useStdio: Bool = false
  var socketPath: String
  var showSetupOnLaunch: Bool = false
  var noHud: Bool = false
  var bridgeUrl: String? = nil
  var extensionDir: String? = nil
  /// Explicit visual preview of the System Settings permission guide (`accessibility` | `screenRecording`).
  var previewSettingsGuide: String? = nil

  static func defaultSocketPath() -> String {
    if let runtimeDir = ProcessInfo.processInfo.environment["ONEACT_RUNTIME_DIR"], !runtimeDir.isEmpty {
      return (runtimeDir as NSString).appendingPathComponent("mac.sock")
    }
    return ((NSHomeDirectory() as NSString)
      .appendingPathComponent(".1act/runtime") as NSString)
      .appendingPathComponent("mac.sock")
  }

  static func parse(arguments: [String]) -> LaunchConfig {
    // Strip executable path and macOS LaunchServices -psn_* arguments
    let rawArgs = Array(arguments.dropFirst()).filter { !$0.hasPrefix("-psn_") }
    var config = LaunchConfig(socketPath: defaultSocketPath())

    if rawArgs.isEmpty {
      // Launched directly (e.g., user double-clicked ~/.1act/1Act.app in Finder):
      // listen on default Unix socket AND open the Permission Wizard window!
      config.showSetupOnLaunch = true
      return config
    }

    var i = 0
    while i < rawArgs.count {
      let arg = rawArgs[i]
      switch arg {
      case "--stdio":
        config.useStdio = true
      case "--setup":
        config.showSetupOnLaunch = true
      case "--no-hud":
        config.noHud = true
      case "--socket":
        if i + 1 < rawArgs.count {
          config.socketPath = rawArgs[i + 1]
          i += 1
        }
      case "--bridge-url":
        if i + 1 < rawArgs.count {
          config.bridgeUrl = rawArgs[i + 1]
          i += 1
        }
      case "--extension-dir":
        if i + 1 < rawArgs.count {
          config.extensionDir = rawArgs[i + 1]
          i += 1
        }
      case "--preview-settings-guide":
        if i + 1 < rawArgs.count {
          config.previewSettingsGuide = rawArgs[i + 1]
          i += 1
        }
      default:
        break
      }
      i += 1
    }

    return config
  }
}

@MainActor
final class OneActAppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
  let config: LaunchConfig
  let writer = StdoutWriter()
  let pipStack = PIPHostRouter()
  let cursorWindow = ComputerUseCursorWindowController()
  let permissionWizard = PermissionWindowController()
  let engine = MacComputerUseEngine()

  private var statusItem: NSStatusItem?
  private var socketServer: UnixSocketServer?
  private var sigTermSource: DispatchSourceSignal?
  private var sigIntSource: DispatchSourceSignal?
  private let rpcQueue = DispatchQueue(label: "com.1act.rpc", qos: .userInitiated)

  init(config: LaunchConfig) {
    self.config = config
    super.init()
  }

  private func broadcastEvent(_ name: String, data: [String: Any] = [:]) {
    if config.useStdio {
      writer.sendEvent(name, data: data)
    }
    socketServer?.broadcastEvent(name, data: data)
  }

  private func setupMainMenu() {
    let mainMenu = NSMenu()

    let appMenuItem = NSMenuItem()
    let appMenu = NSMenu(title: "1Act")
    let openPanelItem = NSMenuItem(title: "打开 1Act 权限与状态面板", action: #selector(menuOpenPanel), keyEquivalent: ",")
    openPanelItem.target = self
    appMenu.addItem(openPanelItem)
    appMenu.addItem(NSMenuItem.separator())
    let hideItem = NSMenuItem(title: "隐藏 1Act", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    appMenu.addItem(hideItem)
    appMenu.addItem(NSMenuItem.separator())
    let quitItem = NSMenuItem(title: "退出 1Act", action: #selector(menuQuitApp), keyEquivalent: "q")
    quitItem.target = self
    appMenu.addItem(quitItem)
    appMenuItem.submenu = appMenu
    mainMenu.addItem(appMenuItem)

    let windowMenuItem = NSMenuItem()
    let windowMenu = NSMenu(title: "窗口")
    windowMenu.addItem(NSMenuItem(title: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m"))
    windowMenu.addItem(NSMenuItem(title: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w"))
    windowMenuItem.submenu = windowMenu
    mainMenu.addItem(windowMenuItem)

    NSApp.mainMenu = mainMenu
  }

  private func setupStatusItem() {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    if let button = item.button {
      if let img = NSImage(systemSymbolName: "cursorarrow.click.2", accessibilityDescription: "1Act") {
        let cfg = NSImage.SymbolConfiguration(pointSize: 14, weight: .medium)
        let configured = img.withSymbolConfiguration(cfg) ?? img
        configured.isTemplate = true
        button.image = configured
      } else {
        button.title = "1A"
      }
      button.toolTip = "1Act"
    }

    let menu = NSMenu(title: "1Act")

    let openPanelItem = NSMenuItem(title: "打开 1Act 权限与状态面板", action: #selector(menuOpenPanel), keyEquivalent: "")
    openPanelItem.target = self
    menu.addItem(openPanelItem)

    let showPipItem = NSMenuItem(title: "显示画中画缩略图", action: #selector(menuShowPip), keyEquivalent: "")
    showPipItem.target = self
    menu.addItem(showPipItem)

    let hidePipItem = NSMenuItem(title: "隐藏画中画缩略图", action: #selector(menuHidePip), keyEquivalent: "")
    hidePipItem.target = self
    menu.addItem(hidePipItem)

    menu.addItem(NSMenuItem.separator())

    let restartItem = NSMenuItem(title: "重启 1Act", action: #selector(menuRestartApp), keyEquivalent: "")
    restartItem.target = self
    menu.addItem(restartItem)

    let quitItem = NSMenuItem(title: "退出 1Act", action: #selector(menuQuitApp), keyEquivalent: "")
    quitItem.target = self
    menu.addItem(quitItem)

    item.menu = menu
    self.statusItem = item
  }

  private func openPermissionWizard(bridgeUrl: String? = nil, extensionDir: String? = nil, verifyImmediately: Bool = false) {
    permissionWizard.configure(
      socketPath: config.socketPath,
      bridgeUrl: bridgeUrl ?? config.bridgeUrl,
      extensionDir: extensionDir ?? config.extensionDir,
      onBeforeRestart: { [weak self] in
        self?.socketServer?.stop()
      }
    )
    // Background service: menu bar only. The Dock icon appears only while the setup window is open.
    NSApp.setActivationPolicy(.regular)
    permissionWizard.onWindowClosed = {
      DispatchQueue.main.async { NSApp.setActivationPolicy(.accessory) }
    }
    permissionWizard.showWindow(verifyImmediately: verifyImmediately)
  }

  private func relaunchSelf(showSetup: Bool) {
    let bundlePath = Bundle.main.bundlePath
    let sock = config.socketPath
    let bridge = config.bridgeUrl ?? "http://127.0.0.1:18923"
    let extDir = config.extensionDir ?? Bundle.main.resourceURL?.appendingPathComponent("extension").path ?? ""

    socketServer?.stop()

    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/bin/sh")
    if showSetup {
      proc.arguments = [
        "-c",
        "sleep 0.4; open -a \"$1\" --args --socket \"$2\" --setup --bridge-url \"$3\" --extension-dir \"$4\"",
        "_",
        bundlePath,
        sock,
        bridge,
        extDir,
      ]
    } else {
      proc.arguments = [
        "-c",
        "sleep 0.4; open -g -a \"$1\" --args --socket \"$2\" --bridge-url \"$3\" --extension-dir \"$4\"",
        "_",
        bundlePath,
        sock,
        bridge,
        extDir,
      ]
    }
    proc.standardOutput = nil
    proc.standardError = nil
    try? proc.run()

    NSApp.terminate(nil)
  }

  @objc private func menuOpenPanel() {
    openPermissionWizard()
  }

  @objc private func menuShowPip() {
    pipStack.showAll()
  }

  @objc private func menuHidePip() {
    pipStack.hideForCurrentSession()
  }

  @objc private func menuRestartApp() {
    relaunchSelf(showSetup: permissionWizard.hasOpenWindow)
  }

  @objc private func menuQuitApp() {
    socketServer?.stop()
    NSApp.terminate(nil)
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
    if let id = response.notification.request.content.userInfo["presentationId"] as? String {
      DispatchQueue.main.async { self.pipStack.handleCardFocus(presentationId: id) }
    }
    completionHandler()
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    engine.pipStack = pipStack
    engine.cursorWindow = cursorWindow
    if config.noHud {
      engine.hudEnabled = false
    }

    pipStack.onCancelByEsc = { [weak self] in
      guard let self = self else { return }
      self.engine.markCancelled()
      self.broadcastEvent("user_cancelled", data: ["reason": "esc"])
    }

    permissionWizard.settingsGuide.onEvent = { [weak self] name, data in
      if ProcessInfo.processInfo.environment["ONEACT_GUIDE_LOG"] != nil,
         let json = try? JSONSerialization.data(withJSONObject: data),
         let text = String(data: json, encoding: .utf8) {
        fputs("[settings-guide] \(name) \(text)\n", stderr)
      }
      self?.broadcastEvent(name, data: data)
    }

    UNUserNotificationCenter.current().delegate = self
    pipStack.onTakeoverDone = { [weak self] id in
      self?.broadcastEvent("pip_focus", data: ["presentationId": id, "takeoverDone": true])
    }
    pipStack.onFocusPresentation = { [weak self] presentationId in
      guard let self = self else { return }
      if presentationId.hasPrefix("app:") {
        let engine = self.engine
        self.rpcQueue.async { engine.focusPresentation(presentationId: presentationId) }
      }
      self.broadcastEvent("pip_focus", data: ["presentationId": presentationId])
    }

    installSignalHandlers()

    if !config.useStdio {
      // Like ego lite: on every launch, (re)link the bundled 1Act skill into installed agents.
      AgentIntegration.setupOnStartup()
    }

    if !config.useStdio {
      setupMainMenu()
      setupStatusItem()
    }

    if config.useStdio {
      startStdioLoop()
    } else {
      startSocketServer()
    }

    if let raw = config.previewSettingsGuide, let pane = SystemSettingsGuide.Pane(rawValue: raw) {
      openPermissionWizard()
      permissionWizard.previewSettingsGuide(pane: pane)
    } else if config.showSetupOnLaunch {
      openPermissionWizard()
    }
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    if !config.useStdio {
      openPermissionWizard()
    }
    return true
  }

  func applicationWillTerminate(_ notification: Notification) {
    if let item = statusItem {
      NSStatusBar.system.removeStatusItem(item)
      statusItem = nil
    }
    cursorWindow.hide()
    pipStack.hideAll()
    socketServer?.stop()
  }

  private func installSignalHandlers() {
    signal(SIGTERM, SIG_IGN)
    signal(SIGINT, SIG_IGN)

    let termSrc = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
    termSrc.setEventHandler { [weak self] in
      self?.socketServer?.stop()
      NSApp.terminate(nil)
    }
    termSrc.resume()
    sigTermSource = termSrc

    let intSrc = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
    intSrc.setEventHandler { [weak self] in
      self?.socketServer?.stop()
      NSApp.terminate(nil)
    }
    intSrc.resume()
    sigIntSource = intSrc
  }

  private func startSocketServer() {
    // If another live 1Act.app is already listening on this exact socket,
    // forward --setup (if requested) and exit cleanly without clobbering the live socket.
    if UnixSocketServer.probeExistingServer(
      socketPath: config.socketPath,
      sendShowSetup: config.showSetupOnLaunch,
      bridgeUrl: config.bridgeUrl,
      extensionDir: config.extensionDir
    ) {
      NSApp.terminate(nil)
      return
    }

    let server = UnixSocketServer(socketPath: config.socketPath) { [weak self] lineData, respond in
      self?.dispatchRpcData(lineData, respond: respond)
    }
    do {
      try server.start()
      self.socketServer = server
    } catch {
      fputs("1Act socket server error: \(error.localizedDescription)\n", stderr)
      NSApp.terminate(nil)
    }
  }

  private func startStdioLoop() {
    let writer = self.writer
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      while let line = readLine(strippingNewline: true) {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { continue }
        guard let data = trimmed.data(using: .utf8) else { continue }
        self?.dispatchRpcData(data) { resp in
          writer.sendResponse(resp)
        }
      }
      DispatchQueue.main.async {
        NSApp.terminate(nil)
      }
    }
  }

  /// Unified NDJSON RPC router shared by both Unix Domain Socket mode and `--stdio` mode.
  nonisolated private func dispatchRpcData(_ data: Data, respond: @escaping @Sendable (RpcResponse) -> Void) {
    let decoder = JSONDecoder()
    let req: RpcRequest
    do {
      req = try decoder.decode(RpcRequest.self, from: data)
    } catch {
      respond(RpcResponse(id: -1, result: nil, error: RpcError(code: "PARSE_ERROR", message: error.localizedDescription)))
      return
    }

    let p = req.params ?? [:]

    // Fast-path UI commands directly onto MainActor
    if req.method == "show_setup" {
      let bridgeUrl = p.str("bridgeUrl")
      let extensionDir = p.str("extensionDir")
      let verifyImmediately = p.bool("verifyImmediately") ?? false
      DispatchQueue.main.async { [weak self] in
        guard let self = self else { return }
        self.openPermissionWizard(
          bridgeUrl: bridgeUrl,
          extensionDir: extensionDir,
          verifyImmediately: verifyImmediately
        )
        var perms = self.engine.checkPermissions()
        perms["ok"] = true
        perms["socketPath"] = self.config.useStdio ? "" : self.config.socketPath
        respond(RpcResponse(id: req.id, result: AnyCodable(perms), error: nil))
      }
      return
    }

    if req.method == "shutdown" {
      respond(RpcResponse(id: req.id, result: AnyCodable(["ok": true]), error: nil))
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
        self?.socketServer?.stop()
        NSApp.terminate(nil)
      }
      return
    }

    if req.method.hasPrefix("pip_") {
      DispatchQueue.main.async { [weak self] in
        guard let self = self else { return }
        let pipStack = self.pipStack
        switch req.method {
        case "pip_state":
          let state = pipStack.diagnosticState()
          if let path = p.str("screenshotPath"), state["visible"] as? Bool == true,
             let id = state["windowId"] as? Int, id > 0 {
            DispatchQueue.global(qos: .userInitiated).async {
              var result = state
              if let image = WindowStreamCapture.captureSingleWindowPng(pid: ProcessInfo.processInfo.processIdentifier, windowId: UInt32(id), outputPath: path) {
                result["screenshotPath"] = image
              }
              respond(RpcResponse(id: req.id, result: AnyCodable(result), error: nil))
            }
          } else {
            respond(RpcResponse(id: req.id, result: AnyCodable(state), error: nil))
          }
          return
        case "pip_auto_attach_host":
          let pids = (p["candidatePids"]?.value as? [Int] ?? []).compactMap { Int32(exactly: $0) }
          let attached = pipStack.autoAttachHost(candidatePids: pids)
          respond(RpcResponse(id: req.id, result: AnyCodable(["attached": attached]), error: nil))
          return
        case "pip_attach_host":
          do {
            guard let appId = p.str("appId"), let windowId = p.int("windowId"), windowId > 0,
                  let nativeId = UInt32(exactly: windowId) else {
              throw NSError(domain: "OneActHost", code: 400, userInfo: [NSLocalizedDescriptionKey: "attach requires appId and a positive windowId."])
            }
            try pipStack.attachExternalHost(appId: appId, windowId: nativeId)
          } catch {
            respond(RpcResponse(id: req.id, result: nil, error: RpcError(code: "HOST_ERROR", message: error.localizedDescription)))
            return
          }
        case "pip_upsert":
          pipStack.upsertPresentation(
            presentationId: p.str("presentationId") ?? "default",
            mode: p.str("mode") ?? "browser",
            title: p.str("title") ?? "1Act",
            base64: p.str("base64"),
            pid: p.int("pid").map { pid_t($0) }
          )
        case "pip_takeover_complete":
          pipStack.completeTakeover(presentationId: p.str("presentationId") ?? "default")
        case "pip_takeover":
          let presentationId = p.str("presentationId") ?? "default"
          let message = p.str("message") ?? "需要你处理"
          pipStack.requestTakeover(presentationId: presentationId, message: message)
          let center = UNUserNotificationCenter.current()
          center.getNotificationSettings { settings in
            // Never present a system permission prompt during an agent task.
            guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return }
            let content = UNMutableNotificationContent()
            content.title = "1Act · 需要你"; content.body = message
            content.userInfo = ["presentationId": presentationId]
            center.add(UNNotificationRequest(identifier: presentationId, content: content, trigger: nil))
          }
        case "pip_frame":
          if let id = p.str("presentationId"), let b64 = p.str("base64") {
            pipStack.updateFrame(presentationId: id, base64: b64)
          }
        case "pip_cursor":
          pipStack.updateCursor(
            presentationId: p.str("presentationId") ?? "default",
            nx: p.dbl("nx") ?? 0.5,
            ny: p.dbl("ny") ?? 0.5,
            click: p.bool("click") ?? false
          )
        case "pip_remove":
          if let id = p.str("presentationId") {
            pipStack.removePresentation(presentationId: id)
          }
        case "pip_complete":
          if let id = p.str("presentationId") {
            pipStack.completePresentation(presentationId: id)
          }
        case "pip_show":
          pipStack.showAll()
        case "pip_hide":
          pipStack.hideForCurrentSession()
        case "pip_resize":
          if let sz = p.dbl("maxDisplaySize") {
            pipStack.applyMaxDisplaySize(CGFloat(sz), persist: true)
          }
        case "pip_toggle_size":
          pipStack.toggleDisplaySize()
        default:
          break
        }
        respond(RpcResponse(id: req.id, result: AnyCodable(["ok": true]), error: nil))
      }
      return
    }

    let engine = self.engine
    let activeSocket = self.config.useStdio ? "" : self.config.socketPath

    rpcQueue.async {
      do {
        let out: Any
        // Which agent session sent this (the daemon tags every request); scopes app cards.
        engine.currentSession = p.str("_session") ?? "default"
        switch req.method {
        case "ping":
          out = [
            "ok": true,
            "version": "1act-mac-10",
            "pid": Int(ProcessInfo.processInfo.processIdentifier),
            "bundleId": Bundle.main.bundleIdentifier ?? "(unbundled)",
            "socketPath": activeSocket,
          ]
        case "clear_cancelled":
          engine.clearCancelled()
          out = ["ok": true]
        case "turn_ended":
          engine.handleTurnEnded(status: p.str("status") ?? "completed")
          out = ["ok": true]
        case "check_permissions":
          var perms = engine.checkPermissions()
          perms["socketPath"] = activeSocket
          out = perms
        case "record_metadata":
          out = try engine.recordingMetadata(appQuery: p.str("app") ?? "", elementIndex: p.int("elementIndex"))
        case "record_start":
          guard engine.actionRecorder == nil else { throw NSError(domain: "1ActRecording", code: 1, userInfo: [NSLocalizedDescriptionKey: "Recording already active"]) }
          let recorder = ActionWindowRecorder()
          out = try recorder.start(windowId: CGWindowID(p.int("windowId") ?? 0), path: p.str("path") ?? "")
          engine.actionRecorder = recorder
        case "record_stop":
          guard let recorder = engine.actionRecorder else { throw NSError(domain: "1ActRecording", code: 1, userInfo: [NSLocalizedDescriptionKey: "No recording active"]) }
          out = try recorder.stop()
          engine.actionRecorder = nil
        case "list_apps":
          out = engine.listApps()
        case "launch_app":
          let appName = p.str("app") ?? ""
          let app = try engine.ensureApp(appName, activate: p.bool("activate") ?? false)
          out = ["id": app.bundleIdentifier ?? appName, "displayName": app.localizedName ?? appName, "pid": Int(app.processIdentifier)]
        case "get_app_state":
          out = try engine.getAppState(
            appQuery: p.str("app") ?? "",
            includeScreenshot: p.bool("includeScreenshot") ?? false,
            screenshotPath: p.str("screenshotPath")
          )
        case "click":
          try engine.click(
            appQuery: p.str("app") ?? "",
            elementIndex: p.int("elementIndex"),
            x: p.dbl("x"),
            y: p.dbl("y"),
            mouseButton: p.str("mouseButton") ?? "left",
            clickCount: p.int("clickCount") ?? 1,
            key: p.str("key"),
            durationMs: p.int("durationMs"),
            foreground: p.bool("foreground") ?? false
          )
          out = ["ok": true]
        case "drag":
          try engine.drag(
            appQuery: p.str("app") ?? "",
            fromX: p.dbl("fromX") ?? 0,
            fromY: p.dbl("fromY") ?? 0,
            toX: p.dbl("toX") ?? 0,
            toY: p.dbl("toY") ?? 0,
            foreground: p.bool("foreground") ?? false
          )
          out = ["ok": true]
        case "scroll":
          try engine.scroll(
            appQuery: p.str("app") ?? "",
            elementIndex: p.int("elementIndex"),
            x: p.dbl("x"),
            y: p.dbl("y"),
            direction: p.str("direction") ?? "down",
            pages: p.dbl("pages") ?? 1.0,
            foreground: p.bool("foreground") ?? false
          )
          out = ["ok": true]
        case "set_value":
          guard let idx = p.int("elementIndex"), let val = p.str("value") else {
            throw NSError(domain: "OneActMac", code: 400, userInfo: [NSLocalizedDescriptionKey: "set_value requires elementIndex and value"])
          }
          try engine.setValue(appQuery: p.str("app") ?? "", elementIndex: idx, value: val)
          out = ["ok": true]
        case "select_text":
          guard let idx = p.int("elementIndex"), let text = p.str("text") else {
            throw NSError(domain: "OneActMac", code: 400, userInfo: [NSLocalizedDescriptionKey: "select_text requires elementIndex and text"])
          }
          try engine.selectText(
            appQuery: p.str("app") ?? "",
            elementIndex: idx,
            text: text,
            prefix: p.str("prefix"),
            suffix: p.str("suffix"),
            selectionType: p.str("selectionType") ?? "text"
          )
          out = ["ok": true]
        case "perform_secondary_action":
          guard let idx = p.int("elementIndex"), let action = p.str("action") else {
            throw NSError(domain: "OneActMac", code: 400, userInfo: [NSLocalizedDescriptionKey: "perform_secondary_action requires elementIndex and action"])
          }
          try engine.performSecondaryAction(appQuery: p.str("app") ?? "", elementIndex: idx, action: action)
          out = ["ok": true]
        case "press_key":
          guard let key = p.str("key") else {
            throw NSError(domain: "OneActMac", code: 400, userInfo: [NSLocalizedDescriptionKey: "press_key requires key"])
          }
          try engine.pressKey(
            appQuery: p.str("app") ?? "",
            key: key,
            durationMs: p.int("durationMs"),
            foreground: p.bool("foreground") ?? false
          )
          out = ["ok": true]
        case "type_text":
          guard let text = p.str("text") else {
            throw NSError(domain: "OneActMac", code: 400, userInfo: [NSLocalizedDescriptionKey: "type_text requires text"])
          }
          try engine.typeText(appQuery: p.str("app") ?? "", text: text, foreground: p.bool("foreground") ?? false)
          out = ["ok": true]
        case "paste":
          guard let text = p.str("text") else {
            throw NSError(domain: "OneActMac", code: 400, userInfo: [NSLocalizedDescriptionKey: "paste requires text"])
          }
          try engine.paste(appQuery: p.str("app") ?? "", text: text, format: p.str("format") ?? "text", foreground: p.bool("foreground") ?? false)
          out = ["ok": true]
        default:
          throw NSError(domain: "OneActMac", code: 404, userInfo: [NSLocalizedDescriptionKey: "Unknown method: \(req.method)"])
        }
        respond(RpcResponse(id: req.id, result: AnyCodable(out), error: nil))
      } catch {
        respond(RpcResponse(id: req.id, result: nil, error: RpcError(code: "EXEC_ERROR", message: error.localizedDescription)))
      }
    }
  }
}

@main
struct OneActAppMain {
  static func main() {
    let args = CommandLine.arguments
    if args.contains("--check-permissions") {
      let engine = MacComputerUseEngine()
      if let data = try? JSONEncoder().encode(AnyCodable(engine.checkPermissions())),
         let str = String(data: data, encoding: .utf8) {
        print(str)
      }
      return
    }

    let config = LaunchConfig.parse(arguments: args)
    let app = NSApplication.shared
    app.setActivationPolicy(config.useStdio ? .regular : .accessory)
    let delegate = OneActAppDelegate(config: config)
    app.delegate = delegate
    app.run()
  }
}
