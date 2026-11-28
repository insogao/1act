import Foundation
import CoreGraphics

@main
struct WindowIdentityRegression {
  static func main() {
    let frame = CGRect(x: 0, y: 34, width: 1470, height: 922)
    let candidates = [WindowIdentity.Candidate(id: 1, title: "Other page", frame: frame), WindowIdentity.Candidate(id: 2, title: "Extensions", frame: frame)]
    precondition(WindowIdentity.choose(frame: frame, title: "Extensions - Google Chrome – Profile", candidates: candidates) == 2)
    precondition(WindowIdentity.choose(frame: frame, title: "Unknown", candidates: candidates) == nil, "An ambiguous match must not choose the first window")
    precondition(WindowIdentity.choose(frame: frame, title: "", candidates: [candidates[1]]) == 2)
    precondition(WindowIdentity.choose(frame: CGRect(x: 20, y: 20, width: 66, height: 20), title: "Extensions", candidates: candidates) == nil)
    print("PASS: exact window identity, same-frame title selection, ambiguous-match refusal")
  }
}
