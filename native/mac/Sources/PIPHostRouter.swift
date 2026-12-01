import AppKit

/// One preview stack per GUI host app ("whoever is using 1Act gets its own preview").
///
/// Each `1act` CLI/MCP/skill call first reports its caller process chain (`pip_auto_attach_host`);
/// the router resolves the GUI host app and makes its stack current. A presentation belongs to the
/// stack that was current when it was created and stays there (later frames, cursor moves and
/// completion are routed by ownership), so cards never jump between host windows. Each stack
/// follows only its own host window and is visible only while that host is frontmost.
@MainActor
final class PIPHostRouter {
  private var stacks: [pid_t: PIPStackController] = [:]
  /// Used when no GUI caller is known yet (e.g. the very first call or a non-GUI caller).
  private let fallback = PIPStackController()
  private var currentPid: pid_t?

  var onCancelByEsc: (() -> Void)? { didSet { forEach { $0.onCancelByEsc = onCancelByEsc } } }
  var onTakeoverDone: ((String) -> Void)? { didSet { forEach { $0.onTakeoverDone = onTakeoverDone } } }
  var onFocusPresentation: ((String) -> Void)? { didSet { forEach { $0.onFocusPresentation = onFocusPresentation } } }

  /// Default: one global preview for every agent (shown while work runs, gone when it ends).
  /// ONEACT_PREVIEW_HOST_BOUND=1 restores one preview per host app, attached to its window.
  let hostBound = ProcessInfo.processInfo.environment["ONEACT_PREVIEW_HOST_BOUND"] == "1"

  init() {
    wire(fallback)
    fallback.globalFloating = !hostBound
  }

  private var all: [PIPStackController] { [fallback] + stacks.values }
  private func forEach(_ body: (PIPStackController) -> Void) { all.forEach(body) }

  private func wire(_ stack: PIPStackController) {
    stack.onCancelByEsc = onCancelByEsc
    stack.onTakeoverDone = onTakeoverDone
    stack.onFocusPresentation = onFocusPresentation
    stack.onHideAllRequested = { [weak self] in self?.hideAll() }
  }

  private var current: PIPStackController { currentPid.flatMap { stacks[$0] } ?? fallback }
  private func owner(of id: String) -> PIPStackController? { all.first { $0.owns(id) } }

  private func stack(for pid: pid_t) -> PIPStackController {
    pruneQuitHosts()
    if let s = stacks[pid] { return s }
    let s = PIPStackController()
    wire(s)
    if fallback.hiddenByUser || fallback.alwaysHide { if fallback.alwaysHide { s.hideAll() } else { s.hideForCurrentSession() } }
    if s.maxDisplaySize != fallback.maxDisplaySize { s.applyMaxDisplaySize(fallback.maxDisplaySize, persist: false) }
    stacks[pid] = s
    return s
  }

  private func pruneQuitHosts() {
    for (pid, s) in stacks where NSRunningApplication(processIdentifier: pid) == nil {
      s.tearDown()
      stacks[pid] = nil
      if currentPid == pid { currentPid = nil }
    }
  }

  private static func guiCaller(_ pids: [pid_t]) -> NSRunningApplication? {
    ancestry(of: pids).compactMap { NSRunningApplication(processIdentifier: $0) }.first {
      $0.activationPolicy == .regular && $0.bundleIdentifier != Bundle.main.bundleIdentifier
    }
  }

  /// The CLI reports its caller chain using `ps`, which sandboxed agent shells (e.g. WorkBuddy's
  /// sandbox-cli) cannot run, so the chain may stop at the first pid. Walk the parents here with
  /// sysctl, which needs no subprocess and is unaffected by the caller's sandbox.
  static func ancestry(of pids: [pid_t]) -> [pid_t] {
    var out: [pid_t] = []
    var seen = Set<pid_t>()
    for start in pids {
      var pid = start
      while pid > 1, !seen.contains(pid), out.count < 64 {
        out.append(pid); seen.insert(pid)
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
        guard sysctl(&mib, 4, &info, &size, nil, 0) == 0, size > 0 else { break }
        pid = info.kp_eproc.e_ppid
      }
    }
    return out
  }

  // MARK: Host selection

  func autoAttachHost(candidatePids: [pid_t]) -> Bool {
    if !hostBound { return true } // global preview: no host binding
    guard let caller = Self.guiCaller(candidatePids) else { return false }
    currentPid = caller.processIdentifier
    return stack(for: caller.processIdentifier).autoAttachHost(candidatePids: [caller.processIdentifier])
  }

  func attachExternalHost(appId: String, windowId: CGWindowID) throws {
    if !hostBound { return } // global preview: explicit attach is a no-op
    guard let app = NSWorkspace.shared.runningApplications.first(where: { $0.bundleIdentifier == appId }) else {
      throw NSError(domain: "OneActHost", code: 404, userInfo: [NSLocalizedDescriptionKey: "Host app is not running."])
    }
    try stack(for: app.processIdentifier).attachExternalHost(appId: appId, windowId: windowId)
    currentPid = app.processIdentifier
  }

  // MARK: Presentations (routed by ownership; new ones go to the current host)

  func upsertPresentation(presentationId: String, mode: String, title: String, base64: String? = nil, pid: pid_t? = nil, windowId: CGWindowID? = nil) {
    (owner(of: presentationId) ?? current).upsertPresentation(presentationId: presentationId, mode: mode, title: title, base64: base64, pid: pid, windowId: windowId)
  }
  func updateFrame(presentationId: String, base64: String) {
    owner(of: presentationId)?.updateFrame(presentationId: presentationId, base64: base64)
  }
  func updateCursor(presentationId: String, nx: Double, ny: Double, click: Bool) {
    owner(of: presentationId)?.updateCursor(presentationId: presentationId, nx: nx, ny: ny, click: click)
  }
  func completePresentation(presentationId: String) { owner(of: presentationId)?.completePresentation(presentationId: presentationId) }
  func removePresentation(presentationId: String) { owner(of: presentationId)?.removePresentation(presentationId: presentationId) }
  func requestTakeover(presentationId: String, message: String) { owner(of: presentationId)?.requestTakeover(presentationId: presentationId, message: message) }
  func completeTakeover(presentationId: String) { owner(of: presentationId)?.completeTakeover(presentationId: presentationId) }
  func handleCardFocus(presentationId: String) { (owner(of: presentationId) ?? current).handleCardFocus(presentationId: presentationId) }

  // MARK: Global settings (apply to every host's stack)

  func showAll() { forEach { $0.showAll() } }
  func hideForCurrentSession() { forEach { $0.hideForCurrentSession() } }
  func hideAll() { forEach { $0.hideAll() } }
  func applyMaxDisplaySize(_ size: CGFloat, persist: Bool) { forEach { $0.applyMaxDisplaySize(size, persist: persist) } }
  func toggleDisplaySize() { forEach { $0.toggleDisplaySize() } }

  // MARK: Diagnostics

  /// Keeps the single-stack shape (the stack of the frontmost host, else the current one) for
  /// existing callers, plus `hosts` listing every host's stack.
  func diagnosticState() -> [String: Any] {
    pruneQuitHosts()
    let shown = stacks.values.first(where: { $0.hostIsFrontmost && !$0.isEmpty }) ?? current
    var state = shown.diagnosticState()
    state["hosts"] = all.filter { $0 !== fallback || !$0.isEmpty }.map { s -> [String: Any] in
      var d = s.diagnosticState()
      d["bundleId"] = s.hostPid.flatMap { NSRunningApplication(processIdentifier: $0)?.bundleIdentifier } ?? ""
      d["current"] = s === current
      return d
    }
    return state
  }
}
