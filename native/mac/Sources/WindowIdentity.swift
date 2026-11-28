import Foundation
import CoreGraphics

enum WindowIdentity {
  struct Candidate {
    let id: CGWindowID
    let title: String
    let frame: CGRect
  }

  static func choose(frame: CGRect, title: String, candidates: [Candidate]) -> CGWindowID? {
    let matches = candidates.filter {
      abs($0.frame.minX - frame.minX) + abs($0.frame.minY - frame.minY)
        + abs($0.frame.width - frame.width) + abs($0.frame.height - frame.height) < 24
    }
    if matches.count == 1 { return matches[0].id }
    let name = title.lowercased()
    let named = matches.filter {
      let candidate = $0.title.lowercased()
      return !candidate.isEmpty && (name == candidate || name.hasPrefix(candidate + " - ") || name.hasPrefix(candidate + " – "))
    }
    return named.count == 1 ? named[0].id : nil
  }

  /// For in-window dialogs (e.g. Chrome's tab-modal "Remove extension?" alert) AX reports a separate
  /// window that has no WindowServer window of its own. Route to the one visible window of the same
  /// process that fully contains it; ambiguous containment returns nil (no input is sent).
  static func chooseContaining(frame: CGRect, candidates: [Candidate]) -> CGWindowID? {
    let containing = candidates.filter { $0.frame.insetBy(dx: -2, dy: -2).contains(frame) && $0.frame != frame }
    return containing.count == 1 ? containing[0].id : nil
  }
}
