import Cocoa

// Per-host previews: cards created while host A is current live in A's stack; a call from host B
// gets B's own stack; later updates for A's cards stay with A (cards never jump between hosts).
@main
struct HostRouterRegression {
  static func main() {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    MainActor.assumeIsolated {
      if CommandLine.arguments.contains("--global") {
        // Default mode: one global preview, shown while work runs, no host needed.
        let router = PIPHostRouter()
        precondition(router.autoAttachHost(candidatePids: [getpid()]), "global mode never needs a host")
        router.upsertPresentation(presentationId: "g1", mode: "iab", title: "Global")
        guard let w = app.windows.first(where: { $0.contentView is PIPStackContentView }) else { fatalError("global preview window missing") }
        precondition(w.isVisible && w.level == .floating, "global preview must be visible above other windows while work runs")
        router.removePresentation(presentationId: "g1")
        precondition(!w.isVisible, "global preview must disappear when no work remains")
        print("PASS: global preview shows while running and disappears after")
        return
      }
      let hosts = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && $0.processIdentifier != getpid() }
      guard hosts.count >= 2 else { print("SKIP: needs two running GUI apps"); exit(0) }
      let a = hosts[0].processIdentifier, b = hosts[1].processIdentifier
      let router = PIPHostRouter()
      func stackCount() -> Int { MainActor.assumeIsolated { (router.diagnosticState()["hosts"] as? [[String: Any]] ?? []).count } }

      _ = router.autoAttachHost(candidatePids: [99999, a])
      router.upsertPresentation(presentationId: "a1", mode: "iab", title: "A")
      _ = router.autoAttachHost(candidatePids: [b])
      router.upsertPresentation(presentationId: "b1", mode: "iab", title: "B")
      router.upsertPresentation(presentationId: "a1", mode: "iab", title: "A update while B is current")
      precondition(stackCount() >= 2, "each host app must get its own stack, got \(stackCount())")
      let state = router.diagnosticState()["hosts"] as? [[String: Any]] ?? []
      let owners = Dictionary(uniqueKeysWithValues: state.flatMap { h in (h["presentations"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String }.map { ($0, h["current"] as? Bool ?? false) } })
      precondition(owners["b1"] == true, "B's card must be in B's (current) stack")
      precondition(owners["a1"] == false, "A's card must stay in A's stack after B became current")
      precondition(state.allSatisfy { (($0["presentations"] as? [[String: Any]])?.count ?? 0) <= 1 }, "no stack may hold both hosts' cards")
      router.completePresentation(presentationId: "a1")
      router.removePresentation(presentationId: "b1")
      print("PASS: per-host preview stacks, ownership is sticky")
    }
  }
}
