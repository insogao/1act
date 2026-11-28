import Cocoa

final class Fixture: NSObject, NSApplicationDelegate {
  var windows: [NSWindow] = []
  let result = NSTextField(labelWithString: "No directory selected")
  var panel: NSOpenPanel?
  var guardObserver: DesktopGuard?

  func applicationDidFinishLaunching(_ notification: Notification) {
    if let host = ProcessInfo.processInfo.environment["ONEACT_FIXTURE_HOST_PID"].flatMap(Int32.init),
       let path = ProcessInfo.processInfo.environment["ONEACT_FIXTURE_FAILURE"] {
      guardObserver = DesktopGuard(targetPID: getpid(), hostPID: host, failurePath: path)
    }
    let secondary = NSWindow(contentRect: NSRect(x: 80, y: 100, width: 1000, height: 650), styleMask: [.titled, .closable], backing: .buffered, defer: false)
    secondary.title = "1Act Fixture Secondary"
    secondary.contentView?.addSubview(NSTextField(labelWithString: "Unrelated larger window"))
    let scroll = NSScrollView(frame: NSRect(x: 30, y: 40, width: 420, height: 420))
    scroll.setAccessibilityLabel("Secondary list")
    scroll.hasVerticalScroller = true
    let document = NSView(frame: NSRect(x: 0, y: 0, width: 400, height: 2400))
    for row in 0..<100 {
      let label = NSTextField(labelWithString: "Secondary row \(row)")
      label.frame = NSRect(x: 8, y: 2376 - row * 24, width: 360, height: 22)
      document.addSubview(label)
    }
    scroll.documentView = document
    scroll.contentView.scroll(to: NSPoint(x: 0, y: 1980))
    secondary.contentView?.addSubview(scroll)
    secondary.orderBack(nil)
    let primary = NSWindow(contentRect: NSRect(x: 180, y: 200, width: 640, height: 400), styleMask: [.titled, .closable], backing: .buffered, defer: false)
    primary.title = "1Act Fixture Primary"
    let button = NSButton(title: "Choose test directory", target: self, action: #selector(choose))
    button.frame = NSRect(x: 24, y: 300, width: 220, height: 32)
    result.frame = NSRect(x: 24, y: 210, width: 590, height: 60)
    result.maximumNumberOfLines = 3
    primary.contentView?.addSubview(button)
    primary.contentView?.addSubview(result)
    let field = NSTextField(frame: NSRect(x: 24, y: 150, width: 400, height: 30))
    field.setAccessibilityLabel("Unicode input")
    primary.contentView?.addSubview(field)
    primary.orderBack(nil)
    primary.makeMain()
    windows = [secondary, primary]
    NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { note in
      guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
            let log = ProcessInfo.processInfo.environment["ONEACT_FIXTURE_ACTIVATIONS"] else { return }
      let data = Data("\(app.processIdentifier)\n".utf8)
      if let file = FileHandle(forWritingAtPath: log) {
        file.seekToEndOfFile(); file.write(data); try? file.close()
      }
    }
  }

  @objc func choose() {
    let panel = NSOpenPanel()
    self.panel = panel
    panel.canChooseFiles = false
    panel.canChooseDirectories = true
    panel.prompt = "Select test directory"
    panel.directoryURL = URL(fileURLWithPath: ProcessInfo.processInfo.environment["ONEACT_FIXTURE_DIRECTORY"] ?? "/tmp")
    panel.beginSheetModal(for: windows[1]) { response in
      if response == .OK { self.result.stringValue = "Selected: \(panel.url?.path ?? "")" }
      self.panel = nil
    }
  }
}

@main
struct FixtureMain {
  static func main() {
    let app = NSApplication.shared
    // LaunchServices open -g supplies the background launch contract, just as for a real app.
    app.setActivationPolicy(.regular)
    let fixture = Fixture()
    app.delegate = fixture
    app.run()
  }
}
