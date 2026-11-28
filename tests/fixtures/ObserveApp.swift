import Cocoa

@main
struct ObserveApp {
  static func main() {
    guard CommandLine.arguments.count == 4,
          let target = Int32(CommandLine.arguments[1]),
          let host = Int32(CommandLine.arguments[2]), target != host else { exit(64) }
    let observer = DesktopGuard(targetPID: target, hostPID: host, failurePath: CommandLine.arguments[3])
    withExtendedLifetime(observer) { RunLoop.current.run() }
  }
}
