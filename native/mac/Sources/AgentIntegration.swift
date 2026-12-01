import Foundation

/// Makes 1Act discoverable by the user's own AI agents, every time the installed app starts.
/// Same layout ego lite uses (`MaybeSetupAgentsOnStartup` in its browser):
///   ~/.1act/agent-skill/1act  -> <installed 1Act.app>/Contents/Resources/agent-skill/1act
///   <agent home>/skills/1act  -> ~/.1act/agent-skill/1act      (only for agents that are installed)
///   ~/.local/bin/1act         -> ~/.1act/bin/1act
///   ~/.codex/rules/default.rules gets allow rules for the 1act CLI (no per-command confirmation)
/// The skill lives inside the app bundle, so every agent sees the skill of the running version.
/// Entries named `1act` that 1Act did not create are never touched.
enum AgentIntegration {
  /// Same agent skill homes ego lite links into.
  static let agentHomes = [".agents", ".claude", ".codex", ".workbuddy", ".cursor", ".copilot", ".gemini/config", ".zcode", ".reasonix"]

  static func setupOnStartup() {
    let home = FileManager.default.homeDirectoryForCurrentUser.path
    // Only the installed dev app (~/.1act/1Act.app) or a release app with an embedded runtime
    // distributes; test fixtures and the repo build copy must not.
    guard Bundle.main.bundlePath == home + "/.1act/1Act.app" || releaseRuntime != nil else { return }
    DispatchQueue.global(qos: .utility).async { run(home: home) }
  }

  /// Release builds embed Node + the 1Act JS runtime in Contents/Resources/runtime.
  static var releaseRuntime: (node: String, cli: String)? {
    guard let res = Bundle.main.resourceURL?.path else { return nil }
    let node = res + "/runtime/node", cli = res + "/runtime/bin/1act.mjs"
    let fm = FileManager.default
    return fm.isExecutableFile(atPath: node) && fm.fileExists(atPath: cli) ? (node, cli) : nil
  }

  private static let releaseWrapperMarker = "# 1Act release CLI wrapper"

  /// ~/.1act/bin/1act for release installs: runs the CLI with the app's own Node. Written when
  /// missing or when it is an older release wrapper; a developer's source-build wrapper is kept.
  private static func installReleaseWrapper(_ cli: String) {
    guard let rt = releaseRuntime else { return }
    let fm = FileManager.default
    if let existing = try? String(contentsOfFile: cli, encoding: .utf8), !existing.contains(releaseWrapperMarker) { return }
    let q: (String) -> String = { "'" + $0.replacingOccurrences(of: "'", with: "'\\''") + "'" }
    let script = "#!/bin/sh\n\(releaseWrapperMarker) (rewritten by 1Act.app on launch)\nexec \(q(rt.node)) \(q(rt.cli)) \"$@\"\n"
    try? fm.createDirectory(atPath: (cli as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
    if (try? String(contentsOfFile: cli, encoding: .utf8)) == script { return }
    try? script.write(toFile: cli, atomically: true, encoding: .utf8)
    try? fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: cli)
  }

  static func run(home: String) {
    let fm = FileManager.default
    guard let bundled = Bundle.main.resourceURL?.appendingPathComponent("agent-skill/1act").path,
          fm.fileExists(atPath: bundled + "/SKILL.md") else { return }
    let root = home + "/.1act"
    let stable = root + "/agent-skill/1act"
    try? fm.createDirectory(atPath: root + "/agent-skill", withIntermediateDirectories: true)
    ensureLink(stable, to: bundled, home: home)

    for rel in agentHomes {
      var isDir: ObjCBool = false
      guard fm.fileExists(atPath: home + "/" + rel, isDirectory: &isDir), isDir.boolValue else { continue }
      let skills = home + "/" + rel + "/skills"
      try? fm.createDirectory(atPath: skills, withIntermediateDirectories: true)
      ensureLink(skills + "/1act", to: stable, home: home)
    }

    let cli = root + "/bin/1act"
    installReleaseWrapper(cli)
    if fm.isExecutableFile(atPath: cli) {
      try? fm.createDirectory(atPath: home + "/.local/bin", withIntermediateDirectories: true)
      ensureLink(home + "/.local/bin/1act", to: cli, home: home)
      allowInCodex(home: home, cli: cli)
    }
  }

  /// Create or repair `path -> target`. Replaces only entries owned by 1Act: links into ~/.1act,
  /// dangling links, or an older copied skill folder whose SKILL.md is the 1act skill.
  private static func ensureLink(_ path: String, to target: String, home: String) {
    let fm = FileManager.default
    if let existing = try? fm.destinationOfSymbolicLink(atPath: path) {
      if existing == target { return }
      let resolved = existing.hasPrefix("/") ? existing : (path as NSString).deletingLastPathComponent + "/" + existing
      guard resolved.hasPrefix(home + "/.1act/") || !fm.fileExists(atPath: resolved) || isOneActSkill(resolved) else { return }
      try? fm.removeItem(atPath: path)
    } else if fm.fileExists(atPath: path) {
      guard isOneActSkill(path) else { return }
      try? fm.removeItem(atPath: path)
    }
    try? fm.createSymbolicLink(atPath: path, withDestinationPath: target)
  }

  private static func isOneActSkill(_ dir: String) -> Bool {
    (try? String(contentsOfFile: dir + "/SKILL.md", encoding: .utf8))?.contains("\nname: 1act\n") ?? false
  }

  /// Codex asks before every shell command unless a prefix rule allows it (ego lite does the same
  /// for `ego-browser`). Append only the rules that are missing.
  private static func allowInCodex(home: String, cli: String) {
    let fm = FileManager.default
    guard fm.fileExists(atPath: home + "/.codex") else { return }
    let rulesDir = home + "/.codex/rules"
    let rulesFile = rulesDir + "/default.rules"
    let current = (try? String(contentsOfFile: rulesFile, encoding: .utf8)) ?? ""
    let wanted = ["1act", cli].map { "prefix_rule(pattern=[\"\($0)\"], decision=\"allow\")" }
    let missing = wanted.filter { !current.contains($0) }
    guard !missing.isEmpty else { return }
    try? fm.createDirectory(atPath: rulesDir, withIntermediateDirectories: true)
    let prefix = current.isEmpty || current.hasSuffix("\n") ? "" : "\n"
    let text = current + prefix + missing.joined(separator: "\n") + "\n"
    try? text.write(toFile: rulesFile, atomically: true, encoding: .utf8)
  }
}
