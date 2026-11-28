import Cocoa
import CoreGraphics

/// Independent observer. Never focuses, raises, reorders or sends input to either app.
/// A target/XPC window covering the host is a failure even when the host stays frontmost.
final class DesktopGuard: @unchecked Sendable {
  private let targetPID: pid_t
  private let hostPID: pid_t
  private let failurePath: String
  private var samples = 0
  private var validSamples = 0
  private var missingSamples = 0
  private var consecutiveMissing = 0
  private let timer = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "1act.test.desktop-observer", qos: .userInteractive))

  init(targetPID: pid_t, hostPID: pid_t, failurePath: String) {
    self.targetPID = targetPID
    self.hostPID = hostPID
    self.failurePath = failurePath
    timer.setEventHandler { [weak self] in self?.observe() }
    timer.schedule(deadline: .now(), repeating: .milliseconds(8))
    timer.resume()
  }

  private func observe() {
    samples += 1
    defer {
      if samples % 32 == 1 {
        let coverage: [String: Any] = ["samples": samples, "validSamples": validSamples, "missingSamples": missingSamples, "updatedAt": Date().timeIntervalSince1970, "hostPID": hostPID, "targetPID": targetPID]
        if let data = try? JSONSerialization.data(withJSONObject: coverage, options: [.prettyPrinted, .sortedKeys]) {
          try? data.write(to: URL(fileURLWithPath: failurePath + ".coverage.json"), options: .atomic)
        }
      }
    }
    guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
          let hostIndex = windows.firstIndex(where: { ($0[kCGWindowOwnerPID as String] as? Int32) == hostPID && ($0[kCGWindowLayer as String] as? Int) == 0 }),
          let hostFrame = frame(windows[hostIndex]) else {
      missingSamples += 1
      consecutiveMissing += 1
      if consecutiveMissing >= 32 {
        try? Data("{\"failure\":\"host_window_unavailable\"}".utf8).write(to: URL(fileURLWithPath: failurePath), options: .atomic)
        exit(72)
      }
      return
    }
    validSamples += 1
    consecutiveMissing = 0
    let targetFrames = windows.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == targetPID }.compactMap(frame)
    for (index, item) in windows.enumerated() where index < hostIndex {
      guard let pid = item[kCGWindowOwnerPID as String] as? Int32,
            let rect = frame(item), rect.width >= 100, rect.height >= 50,
            rect.intersects(hostFrame) else { continue }
      let own = pid == targetPID
      let hosted = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == "com.apple.appkit.xpc.openAndSavePanelService"
        && targetFrames.contains(where: { abs($0.minX - rect.minX) < 3 && abs($0.minY - rect.minY) < 3 && abs($0.width - rect.width) < 3 && abs($0.height - rect.height) < 3 })
      if own || hosted {
        let report: [String: Any] = ["failure": "target_window_covered_host", "windowId": item[kCGWindowNumber as String] ?? 0, "ownerPID": pid, "hostPID": hostPID, "frontmostPID": NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0, "time": Date().timeIntervalSince1970]
        if let data = try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]) {
          try? data.write(to: URL(fileURLWithPath: failurePath), options: .atomic)
        }
        if ProcessInfo.processInfo.environment["ONEACT_GUARD_HIDE_ON_FAILURE"] == "1" {
          // Live-app tests may stop/hide a target, but must never terminate the user's app.
          _ = NSRunningApplication(processIdentifier: targetPID)?.hide()
        }
        // Terminating this disposable fixture also dismisses its remote file panel.
        // Do not leave an intrusive failing window on the user's desktop.
        exit(72)
      }
    }
  }

  private func frame(_ item: [String: Any]) -> CGRect? {
    guard let bounds = item[kCGWindowBounds as String] as? [String: Any] else { return nil }
    return CGRect(dictionaryRepresentation: bounds as CFDictionary)
  }
}
