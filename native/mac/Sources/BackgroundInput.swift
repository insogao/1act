import Cocoa
import ApplicationServices
import Darwin

/// Process-directed input. No activation, window raising, HID posting or front-process lease.
/// The window-record layout is independently published by yabai/trycua and Codewhale (MIT).
/// See THIRD_PARTY_NOTICES.md. None of the Codex native service is linked or copied here.
final class BackgroundInput {
  struct Destination {
    let pid: pid_t
    let windowId: CGWindowID
    let frame: CGRect
  }
  private typealias GetProcess = @convention(c) (pid_t, UnsafeMutableRawPointer) -> Int32
  private typealias PostRecord = @convention(c) (UnsafeMutableRawPointer, UnsafeRawPointer) -> Int32
  private typealias PostEvent = @convention(c) (pid_t, CGEvent) -> Void
  private typealias SetWindowLocation = @convention(c) (CGEvent, CGPoint) -> Void

  private let skyLight = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY)
  private let hiServices = dlopen("/System/Library/Frameworks/ApplicationServices.framework/Frameworks/HIServices.framework/HIServices", RTLD_LAZY)
  private var getProcess: GetProcess? { symbol(hiServices, "GetProcessForPID", GetProcess.self) }
  private var postRecord: PostRecord? { symbol(skyLight, "SLPSPostEventRecordTo", PostRecord.self) }
  private var postEvent: PostEvent? { symbol(skyLight, "SLEventPostToPid", PostEvent.self) }
  private var setWindowLocation: SetWindowLocation? { symbol(skyLight, "CGEventSetWindowLocation", SetWindowLocation.self) }

  private func symbol<T>(_ handle: UnsafeMutableRawPointer?, _ name: String, _ type: T.Type) -> T? {
    guard let handle = handle, let address = dlsym(handle, name) else { return nil }
    return unsafeBitCast(address, to: type)
  }

  func prepare(pid: pid_t, windowId: CGWindowID) throws -> Destination {
    guard let getProcess = getProcess, let postRecord = postRecord,
          postEvent != nil, setWindowLocation != nil else {
      throw failure("Background input is unavailable on this macOS version. No foreground fallback was used.")
    }
    let windows = (CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
    guard let original = windows.first(where: { ($0[kCGWindowNumber as String] as? UInt32) == windowId }),
          let bounds = original[kCGWindowBounds as String] as? [String: Any],
          let frame = CGRect(dictionaryRepresentation: bounds as CFDictionary) else {
      throw failure("The observed input window closed. Read the app state again.")
    }
    var destination = Destination(pid: pid, windowId: windowId, frame: frame)
    var hostedCandidates: [Destination] = []
    // A ViewBridge proxy and its actual XPC window can occupy the same frame.
    // Only a recognized file-panel service may substitute for the bound app.
    for info in windows {
      guard let owner = info[kCGWindowOwnerPID as String] as? Int32,
            let id = info[kCGWindowNumber as String] as? UInt32,
            let b = info[kCGWindowBounds as String] as? [String: Any],
            let rect = CGRect(dictionaryRepresentation: b as CFDictionary),
            let service = NSRunningApplication(processIdentifier: owner)?.bundleIdentifier,
            service == "com.apple.appkit.xpc.openAndSavePanelService",
            abs(rect.minX - frame.minX) < 3, abs(rect.minY - frame.minY) < 3,
            abs(rect.width - frame.width) < 3, abs(rect.height - frame.height) < 3 else { continue }
      hostedCandidates.append(Destination(pid: owner, windowId: id, frame: rect))
    }
    guard hostedCandidates.count <= 1 else { throw failure("Multiple hosted dialogs match this window. Input was refused because ownership is ambiguous.") }
    if let hosted = hostedCandidates.first { destination = hosted }
    var psn: [UInt32] = [0, 0]
    guard psn.withUnsafeMutableBytes({ getProcess(destination.pid, $0.baseAddress!) }) == 0 else {
      throw failure("Could not resolve the background input process.")
    }
    // These records update only the target process's internal key-window state.
    // They never send a defocus record to the user's app or change the front process.
    for kind: UInt8 in [0x0d, 0x01, 0x02] {
      var record = [UInt8](repeating: 0, count: 0xf8)
      record[4] = 0xf8
      record[8] = kind
      withUnsafeBytes(of: destination.windowId.littleEndian) { record.replaceSubrange(0x3c..<0x40, with: $0) }
      if kind == 0x0d { record[0x8a] = 1 }
      else {
        record[0x3a] = 0x10
        record.replaceSubrange(0x20..<0x30, with: repeatElement(UInt8(0xff), count: 16))
      }
      let error = psn.withUnsafeMutableBytes { process in
        record.withUnsafeBytes { postRecord(process.baseAddress!, $0.baseAddress!) }
      }
      guard error == 0 else { throw failure("The background focus record was rejected (\(error)).") }
    }
    usleep(40_000)
    return destination
  }

  func post(_ event: CGEvent, to destination: Destination) {
    // Tag both the real receiving process and its exact window.
    for (raw, value) in [(40, Int64(destination.pid)), (51, Int64(destination.windowId)), (91, Int64(destination.windowId)), (92, Int64(destination.windowId))] {
      if let field = CGEventField(rawValue: UInt32(raw)) { event.setIntegerValueField(field, value: value) }
    }
    let keyboard = event.type == .keyDown || event.type == .keyUp || event.type == .flagsChanged
    if !keyboard {
      event.setIntegerValueField(.mouseEventSubtype, value: 3)
      setWindowLocation?(event, CGPoint(x: event.location.x - destination.frame.minX, y: event.location.y - destination.frame.minY))
    }
    postEvent?(destination.pid, event)
  }

  private func failure(_ message: String) -> NSError {
    NSError(domain: "OneActBackgroundInput", code: 409, userInfo: [NSLocalizedDescriptionKey: message])
  }
}
