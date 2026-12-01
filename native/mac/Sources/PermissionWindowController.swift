import ApplicationServices
import Cocoa
import CoreGraphics
import Foundation
import ScreenCaptureKit

/// Visual state for each permission/connection card in the vertical onboarding wizard.
private enum PermissionCardState: Equatable {
  case pending
  case inProgress(status: String, message: String)
  case skippedForAI(message: String)
  case granted
  case failed(String)
}

/// Bridge HTTP probe outcome for Card 3 (Chrome Extension).
private enum ExtensionBridgeStatus: Equatable {
  case connected
  case bridgeRunningNotConnected
  case bridgeUnreachable
}

/// Individual rounded vertical onboarding card supporting Pending, InProgress, SkippedForAI,
/// Granted, and explicit Failed states, plus either top-row buttons (Cards 1–2) or a dedicated
/// two-choice bottom action row (Card 3).
@MainActor
private final class PermissionCardView: NSView {
  private let iconView = NSImageView()
  private let titleLabel = NSTextField(labelWithString: "")
  private let statusBadge = NSTextField(labelWithString: "")
  private let secondaryButton = NSButton(title: "", target: nil, action: nil)
  private let primaryButton = NSButton(title: "", target: nil, action: nil)
  private let descriptionLabel = NSTextField(wrappingLabelWithString: "")

  private let bottomActionRow = NSStackView()
  /// The secondary button (restart) is only offered when the controller says it would help.
  var secondaryWanted = false
  private let bottomPrimaryButton = NSButton(title: "", target: nil, action: nil)
  private let bottomSecondaryButton = NSButton(title: "", target: nil, action: nil)

  private let bannerBox = NSView()
  private let bannerLabel = NSTextField(wrappingLabelWithString: "")
  private let contentStack = NSStackView()

  private let pendingActionTitle: String
  private let grantedActionTitle: String
  private let pendingStatusText: String
  private let grantedStatusText: String
  private let hasTopSecondaryButton: Bool
  private let usesBottomActionRow: Bool

  private let bottomPrimaryDefaultTitle: String
  private let bottomPrimarySkippedTitle: String
  private let bottomSecondaryDefaultTitle: String
  private let bottomSecondarySkippedTitle: String

  private var onPrimaryAction: (() -> Void)?
  private var onSecondaryAction: (() -> Void)?

  init(
    title: String,
    description: String,
    pendingActionTitle: String,
    grantedActionTitle: String,
    pendingStatusText: String,
    grantedStatusText: String,
    secondaryButtonTitle: String? = nil,
    secondaryButtonToolTip: String? = nil,
    usesBottomActionRow: Bool = false,
    bottomPrimaryDefaultTitle: String = "",
    bottomPrimarySkippedTitle: String = "",
    bottomSecondaryDefaultTitle: String = "",
    bottomSecondarySkippedTitle: String = "",
    onPrimaryAction: @escaping () -> Void,
    onSecondaryAction: (() -> Void)? = nil
  ) {
    self.pendingActionTitle = pendingActionTitle
    self.grantedActionTitle = grantedActionTitle
    self.pendingStatusText = pendingStatusText
    self.grantedStatusText = grantedStatusText
    self.hasTopSecondaryButton = (!usesBottomActionRow && secondaryButtonTitle != nil)
    self.usesBottomActionRow = usesBottomActionRow
    self.bottomPrimaryDefaultTitle = bottomPrimaryDefaultTitle
    self.bottomPrimarySkippedTitle = bottomPrimarySkippedTitle
    self.bottomSecondaryDefaultTitle = bottomSecondaryDefaultTitle
    self.bottomSecondarySkippedTitle = bottomSecondarySkippedTitle
    self.onPrimaryAction = onPrimaryAction
    self.onSecondaryAction = onSecondaryAction

    super.init(frame: .zero)
    wantsLayer = true
    translatesAutoresizingMaskIntoConstraints = false
    layer?.cornerRadius = 10
    layer?.borderWidth = 1.0
    layer?.masksToBounds = true

    setupUI(
      title: title,
      description: description,
      secondaryButtonTitle: secondaryButtonTitle,
      secondaryButtonToolTip: secondaryButtonToolTip
    )
    applyState(.pending)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  private func setupUI(
    title: String,
    description: String,
    secondaryButtonTitle: String?,
    secondaryButtonToolTip: String?
  ) {
    contentStack.orientation = .vertical
    contentStack.alignment = .leading
    contentStack.spacing = 6
    contentStack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(contentStack)

    NSLayoutConstraint.activate([
      contentStack.topAnchor.constraint(equalTo: topAnchor, constant: 10),
      contentStack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
      contentStack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12),
      contentStack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -10),
    ])

    // Top Row: [Icon] [Title] [Spacer] [Status Badge] ([Optional Top Buttons])
    let topRow = NSStackView()
    topRow.orientation = .horizontal
    topRow.alignment = .centerY
    topRow.spacing = 6
    topRow.translatesAutoresizingMaskIntoConstraints = false

    iconView.translatesAutoresizingMaskIntoConstraints = false
    iconView.imageScaling = .scaleProportionallyDown
    NSLayoutConstraint.activate([
      iconView.widthAnchor.constraint(equalToConstant: 18),
      iconView.heightAnchor.constraint(equalToConstant: 18),
    ])

    titleLabel.stringValue = title
    titleLabel.font = NSFont.systemFont(ofSize: 13, weight: .semibold)
    titleLabel.textColor = .labelColor
    titleLabel.lineBreakMode = .byTruncatingTail
    titleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

    statusBadge.font = NSFont.systemFont(ofSize: 11, weight: .semibold)
    statusBadge.alignment = .right
    statusBadge.setContentHuggingPriority(.required, for: .horizontal)
    statusBadge.setContentCompressionResistancePriority(.required, for: .horizontal)

    let spacer = NSView()
    spacer.setContentHuggingPriority(.fittingSizeCompression, for: .horizontal)

    topRow.addArrangedSubview(iconView)
    topRow.addArrangedSubview(titleLabel)
    topRow.addArrangedSubview(spacer)
    topRow.addArrangedSubview(statusBadge)

    if !usesBottomActionRow {
      if let secTitle = secondaryButtonTitle {
        secondaryButton.title = secTitle
        secondaryButton.toolTip = secondaryButtonToolTip
        secondaryButton.bezelStyle = .rounded
        secondaryButton.controlSize = .small
        secondaryButton.font = NSFont.systemFont(ofSize: 11.5, weight: .medium)
        secondaryButton.target = self
        secondaryButton.action = #selector(handleSecondaryClick)
        secondaryButton.setContentHuggingPriority(.required, for: .horizontal)
        secondaryButton.setContentCompressionResistancePriority(.required, for: .horizontal)
        topRow.addArrangedSubview(secondaryButton)
      }

      primaryButton.bezelStyle = .rounded
      primaryButton.controlSize = .small
      primaryButton.font = NSFont.systemFont(ofSize: 11.5, weight: .medium)
      primaryButton.target = self
      primaryButton.action = #selector(handlePrimaryClick)
      primaryButton.setContentHuggingPriority(.required, for: .horizontal)
      primaryButton.setContentCompressionResistancePriority(.required, for: .horizontal)
      topRow.addArrangedSubview(primaryButton)
    }

    contentStack.addArrangedSubview(topRow)
    topRow.widthAnchor.constraint(equalTo: contentStack.widthAnchor).isActive = true

    // Description
    descriptionLabel.stringValue = description
    descriptionLabel.font = NSFont.systemFont(ofSize: 11.5, weight: .regular)
    descriptionLabel.textColor = .secondaryLabelColor
    descriptionLabel.maximumNumberOfLines = 2
    descriptionLabel.translatesAutoresizingMaskIntoConstraints = false
    contentStack.addArrangedSubview(descriptionLabel)
    descriptionLabel.widthAnchor.constraint(equalTo: contentStack.widthAnchor).isActive = true

    // Optional Two-Choice Bottom Action Row (Card 3)
    if usesBottomActionRow {
      bottomActionRow.orientation = .horizontal
      bottomActionRow.alignment = .centerY
      bottomActionRow.spacing = 8
      bottomActionRow.translatesAutoresizingMaskIntoConstraints = false

      bottomPrimaryButton.title = bottomPrimaryDefaultTitle
      bottomPrimaryButton.bezelStyle = .rounded
      bottomPrimaryButton.controlSize = .regular
      bottomPrimaryButton.font = NSFont.systemFont(ofSize: 12, weight: .medium)
      bottomPrimaryButton.target = self
      bottomPrimaryButton.action = #selector(handlePrimaryClick)
      bottomPrimaryButton.toolTip = "复制一段提示词发给本地 AI，由已授权的 1Act 自动完成 Chrome 扩展安装"
      bottomPrimaryButton.setContentHuggingPriority(.required, for: .horizontal)
      bottomPrimaryButton.setContentCompressionResistancePriority(.required, for: .horizontal)

      bottomSecondaryButton.title = bottomSecondaryDefaultTitle
      bottomSecondaryButton.bezelStyle = .rounded
      bottomSecondaryButton.controlSize = .regular
      bottomSecondaryButton.font = NSFont.systemFont(ofSize: 12, weight: .medium)
      bottomSecondaryButton.target = self
      bottomSecondaryButton.action = #selector(handleSecondaryClick)
      bottomSecondaryButton.toolTip = "打开 Chrome 扩展页和扩展目录，手动点击「加载未打包的扩展程序」"
      bottomSecondaryButton.setContentHuggingPriority(.required, for: .horizontal)
      bottomSecondaryButton.setContentCompressionResistancePriority(.required, for: .horizontal)

      let rowSpacer = NSView()
      rowSpacer.setContentHuggingPriority(.fittingSizeCompression, for: .horizontal)

      bottomActionRow.addArrangedSubview(bottomPrimaryButton)
      bottomActionRow.addArrangedSubview(bottomSecondaryButton)
      bottomActionRow.addArrangedSubview(rowSpacer)

      contentStack.addArrangedSubview(bottomActionRow)
      bottomActionRow.widthAnchor.constraint(equalTo: contentStack.widthAnchor).isActive = true
    }

    // Inline Status / Hint / Failure Diagnostic Banner Box
    bannerBox.wantsLayer = true
    bannerBox.translatesAutoresizingMaskIntoConstraints = false
    bannerBox.layer?.cornerRadius = 6
    bannerBox.layer?.borderWidth = 1.0

    bannerLabel.font = NSFont.systemFont(ofSize: 11, weight: .medium)
    bannerLabel.maximumNumberOfLines = 3
    bannerLabel.translatesAutoresizingMaskIntoConstraints = false
    bannerBox.addSubview(bannerLabel)

    NSLayoutConstraint.activate([
      bannerLabel.topAnchor.constraint(equalTo: bannerBox.topAnchor, constant: 6),
      bannerLabel.leadingAnchor.constraint(equalTo: bannerBox.leadingAnchor, constant: 9),
      bannerLabel.trailingAnchor.constraint(equalTo: bannerBox.trailingAnchor, constant: -9),
      bannerLabel.bottomAnchor.constraint(equalTo: bannerBox.bottomAnchor, constant: -6),
    ])

    bannerBox.isHidden = true
    contentStack.addArrangedSubview(bannerBox)
    bannerBox.widthAnchor.constraint(equalTo: contentStack.widthAnchor).isActive = true
  }

  @objc private func handlePrimaryClick() {
    onPrimaryAction?()
  }

  @objc private func handleSecondaryClick() {
    onSecondaryAction?()
  }

  private func showBanner(text: String, tint: NSColor, bgAlpha: CGFloat, borderAlpha: CGFloat) {
    bannerLabel.stringValue = text
    bannerLabel.textColor = tint
    bannerBox.layer?.backgroundColor = tint.withAlphaComponent(bgAlpha).cgColor
    bannerBox.layer?.borderColor = tint.withAlphaComponent(borderAlpha).cgColor
    bannerBox.isHidden = false
  }

  func applyState(_ state: PermissionCardState) {
    let symCfg = NSImage.SymbolConfiguration(pointSize: 15, weight: .semibold)
    switch state {
    case .pending:
      layer?.borderWidth = 1.0
      layer?.borderColor = NSColor.separatorColor.cgColor
      layer?.backgroundColor = NSColor.controlBackgroundColor.withAlphaComponent(0.65).cgColor
      if let img = NSImage(systemSymbolName: "circle.dashed", accessibilityDescription: "Pending") {
        iconView.image = img.withSymbolConfiguration(symCfg) ?? img
      }
      iconView.contentTintColor = .systemBlue
      statusBadge.stringValue = pendingStatusText
      statusBadge.textColor = .secondaryLabelColor
      if usesBottomActionRow {
        bottomActionRow.isHidden = false
        bottomPrimaryButton.title = bottomPrimaryDefaultTitle
        bottomPrimaryButton.isEnabled = true
        bottomSecondaryButton.title = bottomSecondaryDefaultTitle
        bottomSecondaryButton.isEnabled = true
      } else {
        primaryButton.title = pendingActionTitle
        primaryButton.isEnabled = true
        if hasTopSecondaryButton { secondaryButton.isHidden = !secondaryWanted }
      }
      bannerBox.isHidden = true

    case .inProgress(let status, let message):
      layer?.borderWidth = 1.25
      layer?.borderColor = NSColor.systemBlue.withAlphaComponent(0.75).cgColor
      layer?.backgroundColor = NSColor.systemBlue.withAlphaComponent(0.06).cgColor
      if let img = NSImage(systemSymbolName: "clock.arrow.circlepath", accessibilityDescription: "In Progress") {
        iconView.image = img.withSymbolConfiguration(symCfg) ?? img
      }
      iconView.contentTintColor = .systemBlue
      statusBadge.stringValue = status
      statusBadge.textColor = .systemBlue
      if usesBottomActionRow {
        bottomActionRow.isHidden = false
        bottomPrimaryButton.title = bottomPrimaryDefaultTitle
        bottomPrimaryButton.isEnabled = true
        bottomSecondaryButton.title = bottomSecondaryDefaultTitle
        bottomSecondaryButton.isEnabled = true
      } else {
        primaryButton.title = pendingActionTitle
        primaryButton.isEnabled = true
        if hasTopSecondaryButton { secondaryButton.isHidden = !secondaryWanted }
      }
      showBanner(text: message, tint: .systemBlue, bgAlpha: 0.09, borderAlpha: 0.35)

    case .skippedForAI(let message):
      layer?.borderWidth = 1.25
      layer?.borderColor = NSColor.systemTeal.withAlphaComponent(0.80).cgColor
      layer?.backgroundColor = NSColor.systemTeal.withAlphaComponent(0.07).cgColor
      if let img = NSImage(systemSymbolName: "sparkles", accessibilityDescription: "Skipped for AI") {
        iconView.image = img.withSymbolConfiguration(symCfg) ?? img
      }
      iconView.contentTintColor = .systemTeal
      statusBadge.stringValue = "提示词已复制 · 待连接"
      statusBadge.textColor = .systemTeal
      if usesBottomActionRow {
        bottomActionRow.isHidden = false
        bottomPrimaryButton.title = bottomPrimarySkippedTitle
        bottomPrimaryButton.isEnabled = true
        bottomSecondaryButton.title = bottomSecondarySkippedTitle
        bottomSecondaryButton.isEnabled = true
      }
      showBanner(text: message, tint: .systemTeal, bgAlpha: 0.11, borderAlpha: 0.45)

    case .granted:
      layer?.borderWidth = 1.25
      layer?.borderColor = NSColor.systemGreen.withAlphaComponent(0.85).cgColor
      layer?.backgroundColor = NSColor.systemGreen.withAlphaComponent(0.07).cgColor
      if let img = NSImage(systemSymbolName: "checkmark.circle.fill", accessibilityDescription: "Granted") {
        iconView.image = img.withSymbolConfiguration(symCfg) ?? img
      }
      iconView.contentTintColor = .systemGreen
      statusBadge.stringValue = grantedStatusText
      statusBadge.textColor = .systemGreen
      if usesBottomActionRow {
        bottomActionRow.isHidden = true
      } else {
        primaryButton.title = grantedActionTitle
        primaryButton.isEnabled = false
        if hasTopSecondaryButton { secondaryButton.isHidden = true }
      }
      bannerBox.isHidden = true

    case .failed(let message):
      layer?.borderWidth = 1.5
      layer?.borderColor = NSColor.systemRed.cgColor
      layer?.backgroundColor = NSColor.systemRed.withAlphaComponent(0.08).cgColor
      if let img = NSImage(systemSymbolName: "exclamationmark.triangle.fill", accessibilityDescription: "Failed") {
        iconView.image = img.withSymbolConfiguration(symCfg) ?? img
      }
      iconView.contentTintColor = .systemRed
      statusBadge.stringValue = "未通过"
      statusBadge.textColor = .systemRed
      if usesBottomActionRow {
        bottomActionRow.isHidden = false
        bottomPrimaryButton.title = bottomPrimaryDefaultTitle
        bottomPrimaryButton.isEnabled = true
        bottomSecondaryButton.title = bottomSecondaryDefaultTitle
        bottomSecondaryButton.isEnabled = true
      } else {
        primaryButton.title = "重试"
        primaryButton.isEnabled = true
        if hasTopSecondaryButton { secondaryButton.isHidden = !secondaryWanted }
      }
      showBanner(text: message, tint: .systemRed, bgAlpha: 0.10, borderAlpha: 0.45)
    }
  }
}

/// Native vertical 3-item graphical Permission Onboarding Wizard (`1act setup`)
/// with live 0.8s polling, calm waiting states, AI-assisted Chrome extension setup option,
/// explicit verification diagnostics, and 1-click app restart.
@MainActor
final class PermissionWindowController: NSObject, NSWindowDelegate {
  private var window: NSWindow?
  private let progressPill = NSView()
  private let progressLabel = NSTextField(labelWithString: "0 / 4 已就绪")

  private var accessibilityCard: PermissionCardView?
  private var screenCard: PermissionCardView?
  private var chromeCard: PermissionCardView?
  private var userScriptsCard: PermissionCardView?
  private var userScriptsAvailable = false

  private var pollTimer: Timer?
  let settingsGuide = SystemSettingsGuide()
  private var bridgeUrl: String = "http://127.0.0.1:18923"
  private var extensionDir: String = Bundle.main.resourceURL?.appendingPathComponent("extension").path ?? ""
  private var socketPath: String = ""
  private var onBeforeRestart: (() -> Void)?

  private var axInProgress = false
  private var screenInProgress = false
  private var chromeInProgress = false
  private var chromeSkippedForAI = false
  private var chromeCopyCount = 0

  private var footerRestartButton: NSButton?
  /// Launch time of this process, to detect a newer 1Act build installed on disk.
  private let processLaunchDate = NSRunningApplication.current.launchDate ?? Date()

  private var axExplicitlyFailed = false
  private var screenExplicitlyFailed = false
  private var chromeExplicitFailureMessage: String? = nil

  private var screenRecordingPromptAttempted = false
  private var screenOpenedSystemSettings = false
  private var screenCaptureValidated = false
  private var screenValidationError: String?
  private var screenValidationTask: Task<Void, Never>?

  private var lastBridgeStatus: ExtensionBridgeStatus = .bridgeUnreachable
  private var bridgeProbeInFlight = false
  private let probeSession: URLSession = {
    let cfg = URLSessionConfiguration.ephemeral
    cfg.timeoutIntervalForRequest = 0.65
    cfg.timeoutIntervalForResource = 0.75
    cfg.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
    return URLSession(configuration: cfg)
  }()

  var hasVisibleWindow: Bool {
    guard let win = window else { return false }
    return win.isVisible && !win.isMiniaturized
  }

  var hasOpenWindow: Bool {
    guard let win = window else { return false }
    return win.isVisible || win.isMiniaturized
  }

  func configure(
    socketPath: String,
    bridgeUrl: String? = nil,
    extensionDir: String? = nil,
    onBeforeRestart: (() -> Void)? = nil
  ) {
    self.socketPath = socketPath
    if let b = bridgeUrl, !b.isEmpty {
      self.bridgeUrl = Self.normalizeHttpUrl(b)
    }
    if let e = extensionDir, !e.isEmpty {
      self.extensionDir = e
    }
    if let cb = onBeforeRestart {
      self.onBeforeRestart = cb
    }
  }

  private static func normalizeHttpUrl(_ raw: String) -> String {
    if raw.hasPrefix("ws://") {
      return "http://" + raw.dropFirst(5)
    }
    if raw.hasPrefix("wss://") {
      return "https://" + raw.dropFirst(6)
    }
    return raw
  }

  private var bridgeHostPortDisplay: String {
    if let url = URL(string: bridgeUrl), let host = url.host {
      if let port = url.port {
        return "\(host):\(port)"
      }
      return host
    }
    return "127.0.0.1:18923"
  }

  func showWindow(verifyImmediately: Bool = false) {
    let wasNew = (window == nil)
    if window == nil {
      buildWindow()
    }
    guard let win = window else { return }

    refreshAllStates(forceShowFailures: verifyImmediately, triggerBridgeProbe: true)
    startPolling()

    if win.isMiniaturized {
      win.deminiaturize(nil)
    } else if wasNew || !win.isVisible {
      win.center()
    }
    NSApp.activate(ignoringOtherApps: true)
    win.orderFrontRegardless()
    win.makeKeyAndOrderFront(nil)
    refreshAllStates(forceShowFailures: false, triggerBridgeProbe: false)
  }

  private func buildWindow() {
    let win = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 536, height: 710),
      styleMask: [.titled, .closable, .miniaturizable],
      backing: .buffered,
      defer: false
    )
    win.title = "1Act 权限与连接设置"
    win.isReleasedWhenClosed = false
    win.delegate = self
    win.minSize = NSSize(width: 536, height: 700)
    win.maxSize = NSSize(width: 536, height: 800)

    let root = NSView(frame: NSRect(x: 0, y: 0, width: 536, height: 710))
    win.contentView = root

    // MARK: Header
    let headerContainer = NSView()
    headerContainer.translatesAutoresizingMaskIntoConstraints = false
    root.addSubview(headerContainer)

    let titleField = NSTextField(labelWithString: "1Act 权限与连接向导")
    titleField.font = NSFont.systemFont(ofSize: 16.5, weight: .bold)
    titleField.textColor = .labelColor
    titleField.translatesAutoresizingMaskIntoConstraints = false

    let subtitleField = NSTextField(wrappingLabelWithString: "请按顺序完成以下授权（系统权限由 1Act 统一使用，可随时在系统设置撤销）")
    subtitleField.font = NSFont.systemFont(ofSize: 11.5, weight: .regular)
    subtitleField.textColor = .secondaryLabelColor
    subtitleField.translatesAutoresizingMaskIntoConstraints = false

    progressPill.wantsLayer = true
    progressPill.translatesAutoresizingMaskIntoConstraints = false
    progressPill.layer?.cornerRadius = 10
    progressPill.layer?.borderWidth = 1.0

    progressLabel.font = NSFont.systemFont(ofSize: 11, weight: .semibold)
    progressLabel.translatesAutoresizingMaskIntoConstraints = false
    progressPill.addSubview(progressLabel)

    NSLayoutConstraint.activate([
      progressLabel.topAnchor.constraint(equalTo: progressPill.topAnchor, constant: 3),
      progressLabel.bottomAnchor.constraint(equalTo: progressPill.bottomAnchor, constant: -3),
      progressLabel.leadingAnchor.constraint(equalTo: progressPill.leadingAnchor, constant: 9),
      progressLabel.trailingAnchor.constraint(equalTo: progressPill.trailingAnchor, constant: -9),
    ])

    headerContainer.addSubview(titleField)
    headerContainer.addSubview(subtitleField)
    headerContainer.addSubview(progressPill)

    NSLayoutConstraint.activate([
      headerContainer.topAnchor.constraint(equalTo: root.topAnchor, constant: 14),
      headerContainer.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 18),
      headerContainer.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -18),

      titleField.topAnchor.constraint(equalTo: headerContainer.topAnchor),
      titleField.leadingAnchor.constraint(equalTo: headerContainer.leadingAnchor),

      progressPill.centerYAnchor.constraint(equalTo: titleField.centerYAnchor),
      progressPill.trailingAnchor.constraint(equalTo: headerContainer.trailingAnchor),

      subtitleField.topAnchor.constraint(equalTo: titleField.bottomAnchor, constant: 4),
      subtitleField.leadingAnchor.constraint(equalTo: headerContainer.leadingAnchor),
      subtitleField.trailingAnchor.constraint(equalTo: headerContainer.trailingAnchor),
      subtitleField.bottomAnchor.constraint(equalTo: headerContainer.bottomAnchor),
    ])

    let topDivider = NSBox()
    topDivider.boxType = .separator
    topDivider.translatesAutoresizingMaskIntoConstraints = false
    root.addSubview(topDivider)

    // MARK: Vertical Stack of 3 Cards
    let cardsStack = NSStackView()
    cardsStack.orientation = .vertical
    cardsStack.alignment = .leading
    cardsStack.spacing = 10
    cardsStack.translatesAutoresizingMaskIntoConstraints = false
    root.addSubview(cardsStack)

    let card1 = PermissionCardView(
      title: "1. 辅助功能权限（Accessibility）",
      description: "允许 1Act 在后台读取界面结构并操作 macOS 应用",
      pendingActionTitle: "去授权",
      grantedActionTitle: "已授权",
      pendingStatusText: "待授权",
      grantedStatusText: "已授权",
      onPrimaryAction: { [weak self] in
        self?.handleRequestAccessibility()
      }
    )

    let card2 = PermissionCardView(
      title: "2. 屏幕录制（Screen Recording）",
      description: "用于窗口截图和实时预览，不录制音频。系统可能另弹一次屏幕访问确认，请选择允许。",
      pendingActionTitle: "去授权",
      grantedActionTitle: "已授权",
      pendingStatusText: "待授权",
      grantedStatusText: "已授权",
      secondaryButtonTitle: "重启 1Act",
      secondaryButtonToolTip: "重启 1Act 软件使录屏权限生效，无需重启电脑",
      onPrimaryAction: { [weak self] in
        self?.handleRequestScreenRecording()
      },
      onSecondaryAction: { [weak self] in
        self?.handleRestartApp()
      }
    )

    let card3 = PermissionCardView(
      title: "3. Chrome 浏览器扩展（Browser Use · 支持热更新）",
      description: "连接真实 Chrome（Tab 分组、动态指针、不抢焦点）；完成 1–2 步后可让 AI 一次装好第 3、4 步，或手动加载",
      pendingActionTitle: "",
      grantedActionTitle: "已连接",
      pendingStatusText: "待连接",
      grantedStatusText: "已连接 ✓",
      usesBottomActionRow: true,
      bottomPrimaryDefaultTitle: "复制提示词 · 让 AI 安装",
      bottomPrimarySkippedTitle: "再次复制提示词",
      bottomSecondaryDefaultTitle: "自己安装",
      bottomSecondarySkippedTitle: "改为自己安装",
      onPrimaryAction: { [weak self] in
        self?.handleCopyAIPromptAndSkip()
      },
      onSecondaryAction: { [weak self] in
        self?.handleInstallChromeExtension()
      }
    )

    accessibilityCard = card1
    screenCard = card2
    chromeCard = card3

    let card4 = PermissionCardView(
      title: "4. Chrome: Allow User Scripts",
      description: "在 1Act 扩展详情页手动开启「Allow User Scripts」，开启后自动恢复页面脚本。",
      pendingActionTitle: "打开详情页",
      grantedActionTitle: "查看详情页",
      pendingStatusText: "待开启",
      grantedStatusText: "已开启 ✓",
      onPrimaryAction: { [weak self] in self?.handleUserScriptsSetup() }
    )
    userScriptsCard = card4

    for card in [card1, card2, card3, card4] {
      cardsStack.addArrangedSubview(card)
      card.widthAnchor.constraint(equalTo: cardsStack.widthAnchor).isActive = true
    }

    // MARK: Footer Controls
    let bottomDivider = NSBox()
    bottomDivider.boxType = .separator
    bottomDivider.translatesAutoresizingMaskIntoConstraints = false
    root.addSubview(bottomDivider)

    let footerRow = NSStackView()
    footerRow.orientation = .horizontal
    footerRow.alignment = .centerY
    footerRow.spacing = 8
    footerRow.translatesAutoresizingMaskIntoConstraints = false
    root.addSubview(footerRow)

    let verifyBtn = NSButton(title: "验证全部", target: self, action: #selector(handleVerifyAll))
    verifyBtn.bezelStyle = .rounded

    let restartBtn = NSButton(title: "重启 1Act", target: self, action: #selector(handleRestartButton))
    restartBtn.bezelStyle = .rounded
    restartBtn.toolTip = "重启 1Act 软件以刷新系统权限（无需重启电脑）"
    restartBtn.isHidden = true // shown only when a restart would actually help (see updateRestartVisibility)
    footerRestartButton = restartBtn

    let doneBtn = NSButton(title: "关闭", target: self, action: #selector(handleDoneButton))
    doneBtn.bezelStyle = .rounded
    doneBtn.keyEquivalent = "\r"

    let footerSpacer = NSView()
    footerSpacer.setContentHuggingPriority(.fittingSizeCompression, for: .horizontal)

    footerRow.addArrangedSubview(verifyBtn)
    footerRow.addArrangedSubview(footerSpacer)
    footerRow.addArrangedSubview(restartBtn)
    footerRow.addArrangedSubview(doneBtn)

    NSLayoutConstraint.activate([
      topDivider.topAnchor.constraint(equalTo: headerContainer.bottomAnchor, constant: 10),
      topDivider.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 18),
      topDivider.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -18),

      cardsStack.topAnchor.constraint(equalTo: topDivider.bottomAnchor, constant: 12),
      cardsStack.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 18),
      cardsStack.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -18),

      bottomDivider.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 18),
      bottomDivider.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -18),
      bottomDivider.bottomAnchor.constraint(equalTo: footerRow.topAnchor, constant: -10),
      cardsStack.bottomAnchor.constraint(lessThanOrEqualTo: bottomDivider.topAnchor, constant: -10),

      footerRow.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 18),
      footerRow.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -18),
      footerRow.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -14),
    ])

    self.window = win
  }

  // MARK: Polling & State Rendering

  private func startPolling() {
    pollTimer?.invalidate()
    let timer = Timer.scheduledTimer(withTimeInterval: 0.8, repeats: true) { [weak self] _ in
      Task { @MainActor [weak self] in
        self?.refreshAllStates(forceShowFailures: false, triggerBridgeProbe: true)
      }
    }
    pollTimer = timer
  }

  private func stopPolling() {
    pollTimer?.invalidate()
    pollTimer = nil
  }

  /// The app leaves the Dock again when the setup window closes (menu-bar-only background service).
  var onWindowClosed: (() -> Void)?

  func windowWillClose(_ notification: Notification) {
    stopPolling()
    settingsGuide.dismiss()
    onWindowClosed?()
  }

  /// Explicit preview of the System Settings guide (used by `--preview-settings-guide`).
  /// Runs even when the permission is already granted so the visuals can be reviewed.
  func previewSettingsGuide(pane: SystemSettingsGuide.Pane) {
    showWindow()
    let card = (pane == .accessibility) ? accessibilityCard : screenCard
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
      self?.settingsGuide.present(pane: pane, from: card, preview: true)
    }
  }

  func windowDidDeminiaturize(_ notification: Notification) {
    refreshAllStates(forceShowFailures: false, triggerBridgeProbe: true)
    if pollTimer == nil {
      startPolling()
    }
  }

  private func refreshAllStates(forceShowFailures: Bool, triggerBridgeProbe: Bool) {
    let axGranted = AXIsProcessTrusted()
    let screenGranted = CGPreflightScreenCaptureAccess()
    if !screenGranted { screenCaptureValidated = false }
    if screenGranted && !screenCaptureValidated && screenValidationError == nil && screenValidationTask == nil && hasVisibleWindow {
      validateScreenCapture()
    }

    if axGranted { settingsGuide.permissionGranted(.accessibility) }
    if screenGranted { settingsGuide.permissionGranted(.screenRecording) }

    // Card 1: Accessibility
    if axGranted {
      axInProgress = false
      axExplicitlyFailed = false
      accessibilityCard?.applyState(.granted)
    } else if forceShowFailures || axExplicitlyFailed {
      axInProgress = false
      axExplicitlyFailed = true
      accessibilityCard?.applyState(
        .failed("未检测到辅助功能权限：请在「系统设置 → 隐私与安全性 → 辅助功能」中勾选 1Act，然后点击「验证全部」。")
      )
    } else if axInProgress {
      accessibilityCard?.applyState(
        .inProgress(
          status: "等待授权中…",
          message: "正在等待系统授权：在辅助功能列表中勾选 1Act 后将自动变绿 ✓"
        )
      )
    } else {
      accessibilityCard?.applyState(.pending)
    }

    // Card 2: Screen Recording
    let screenRestartHelps = !(screenGranted && screenCaptureValidated)
      && (screenOpenedSystemSettings || screenExplicitlyFailed || forceShowFailures || screenValidationError != nil)
    screenCard?.secondaryWanted = screenRestartHelps
    updateRestartVisibility(screenRestartHelps: screenRestartHelps)
    if screenGranted && screenCaptureValidated {
      screenInProgress = false
      screenExplicitlyFailed = false
      screenCard?.applyState(.granted)
    } else if screenGranted, let error = screenValidationError {
      screenCard?.applyState(.failed("录屏权限已开启，但截图验证未通过：\(error) 点击重试；如刚授权，可重启 1Act。"))
    } else if screenGranted {
      screenCard?.applyState(.inProgress(status: "验证截图中…", message: "如系统询问是否允许直接访问屏幕，请选择允许。成功捕获设置窗口后才会标记就绪。"))
    } else if forceShowFailures || screenExplicitlyFailed {
      screenInProgress = false
      screenExplicitlyFailed = true
      screenCard?.applyState(
        .failed("未检测到录屏权限。若已在系统设置中勾选 1Act，请点击「重启 1Act」刷新软件权限（无需重启电脑）。")
      )
    } else if screenInProgress {
      let hint = screenOpenedSystemSettings
        ? "正在等待系统授权：勾选 1Act 后如未自动变绿，请点击「重启 1Act」生效（无需重启电脑）✓"
        : "正在等待系统授权：在弹窗中允许 1Act 后将自动变绿（如在系统设置中勾选，可点击「重启 1Act」）✓"
      screenCard?.applyState(
        .inProgress(status: "等待授权中…", message: hint)
      )
    } else {
      screenCard?.applyState(.pending)
    }

    userScriptsCard?.applyState(userScriptsAvailable ? .granted : .pending)

    // Card 3: Chrome Extension
    applyChromeCardState(status: lastBridgeStatus, forceShowFailure: forceShowFailures)
    updateProgressBadge(axGranted: axGranted, screenGranted: screenGranted && screenCaptureValidated, chromeConnected: lastBridgeStatus == .connected)

    if triggerBridgeProbe {
      probeExtensionBridge(forceShowFailureOnResult: forceShowFailures, failIfBridgeUnreachable: false)
    }
  }

  private func applyChromeCardState(status: ExtensionBridgeStatus, forceShowFailure: Bool) {
    // Live polling automatically upgrades Card 3 to `.granted` whenever the extension connects!
    if status == .connected {
      chromeInProgress = false
      chromeSkippedForAI = false
      chromeExplicitFailureMessage = nil
      chromeCard?.applyState(.granted)
      return
    }

    // If user chose Option 1 ("复制提示词 · 让 AI 安装"), NEVER turn Card 3 red (even on "验证全部")!
    if chromeSkippedForAI {
      let msg = chromeCopyCount > 1
        ? "✓ 已再次复制 AI 安装提示词到剪贴板！粘贴给本地 AI 后可继续安装，连接成功前，浏览器功能仍不可用。"
        : "✓ 已复制 AI 安装提示词到剪贴板！粘贴给本地 AI 后可继续安装，连接成功前，浏览器功能仍不可用。"
      chromeCard?.applyState(.skippedForAI(message: msg))
      return
    }

    if forceShowFailure {
      chromeInProgress = false
      switch status {
      case .connected:
        chromeExplicitFailureMessage = nil
        chromeCard?.applyState(.granted)
      case .bridgeRunningNotConnected:
        let msg = "Chrome 扩展未连接：请在 chrome://extensions 开启开发者模式，并加载 \(extensionDir)（1Act 扩展目录）。"
        chromeExplicitFailureMessage = msg
        chromeCard?.applyState(.failed(msg))
      case .bridgeUnreachable:
        let msg = "本地桥接服务 (\(bridgeHostPortDisplay)) 未运行，请先运行 1act setup 启动 1Act 守护进程。"
        chromeExplicitFailureMessage = msg
        chromeCard?.applyState(.failed(msg))
      }
      return
    }

    if let errMsg = chromeExplicitFailureMessage {
      chromeCard?.applyState(.failed(errMsg))
      return
    }

    if chromeInProgress {
      chromeCard?.applyState(
        .inProgress(
          status: "等待连接中…",
          message: "已打开扩展页与目录：开启「开发者模式」并加载 \(extensionDir)，连接后将自动变绿 ✓"
        )
      )
      return
    }

    chromeCard?.applyState(.pending)
  }

  private func updateProgressBadge(axGranted: Bool, screenGranted: Bool, chromeConnected: Bool) {
    let coreReady = (axGranted ? 1 : 0) + (screenGranted ? 1 : 0)
    let readyCount = coreReady + (chromeConnected ? 1 : 0) + (userScriptsAvailable ? 1 : 0)

    if readyCount == 4 {
      progressLabel.stringValue = "4 / 4 全部就绪 ✓"
      progressLabel.textColor = .systemGreen
      progressPill.layer?.backgroundColor = NSColor.systemGreen.withAlphaComponent(0.14).cgColor
      progressPill.layer?.borderColor = NSColor.systemGreen.withAlphaComponent(0.55).cgColor
    } else if axGranted && screenGranted && chromeSkippedForAI {
      progressLabel.stringValue = "2 / 4 · 等待扩展连接"
      progressLabel.textColor = .secondaryLabelColor
      progressPill.layer?.backgroundColor = NSColor.quaternaryLabelColor.cgColor
      progressPill.layer?.borderColor = NSColor.separatorColor.cgColor
    } else if chromeSkippedForAI {
      progressLabel.stringValue = "\(coreReady) / 4 · 等待扩展连接"
      progressLabel.textColor = .systemOrange
      progressPill.layer?.backgroundColor = NSColor.systemOrange.withAlphaComponent(0.12).cgColor
      progressPill.layer?.borderColor = NSColor.systemOrange.withAlphaComponent(0.45).cgColor
    } else {
      progressLabel.stringValue = "\(readyCount) / 4 已就绪"
      progressLabel.textColor = .systemOrange
      progressPill.layer?.backgroundColor = NSColor.systemOrange.withAlphaComponent(0.12).cgColor
      progressPill.layer?.borderColor = NSColor.systemOrange.withAlphaComponent(0.45).cgColor
    }
  }

  private func probeExtensionBridge(forceShowFailureOnResult: Bool, failIfBridgeUnreachable: Bool) {
    if bridgeProbeInFlight && !forceShowFailureOnResult && !failIfBridgeUnreachable { return }
    guard let url = URL(string: bridgeUrl) else { return }
    bridgeProbeInFlight = true

    var req = URLRequest(url: url)
    req.httpMethod = "GET"
    req.timeoutInterval = 0.65

    let task = probeSession.dataTask(with: req) { [weak self] data, response, error in
      let object = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
      let scriptsAvailable = (object?["userScripts"] as? [String: Any])?["available"] as? Bool ?? false
      let status: ExtensionBridgeStatus
      if error != nil || (response as? HTTPURLResponse)?.statusCode != 200 {
        status = .bridgeUnreachable
      } else if let data = data,
                let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                (obj["connected"] as? Bool) == true {
        status = .connected
      } else {
        status = .bridgeRunningNotConnected
      }

      Task { @MainActor [weak self] in
        guard let self = self else { return }
        self.bridgeProbeInFlight = false
        self.lastBridgeStatus = status
        self.userScriptsAvailable = status == .connected && scriptsAvailable
        self.userScriptsCard?.applyState(self.userScriptsAvailable ? .granted : .pending)

        if failIfBridgeUnreachable && !self.chromeSkippedForAI && status == .bridgeUnreachable {
          self.chromeInProgress = false
          self.chromeExplicitFailureMessage = "本地桥接服务 (\(self.bridgeHostPortDisplay)) 未运行，请先运行 1act setup 启动 1Act 守护进程。"
        }

        self.applyChromeCardState(status: status, forceShowFailure: forceShowFailureOnResult)
        self.updateProgressBadge(
          axGranted: AXIsProcessTrusted(),
          screenGranted: CGPreflightScreenCaptureAccess() && self.screenCaptureValidated,
          chromeConnected: status == .connected
        )
      }
    }
    task.resume()
  }

  // MARK: Card & Footer Actions

  private func handleUserScriptsSetup() {
    guard let base = URL(string: bridgeUrl),
          let url = URL(string: "/user-scripts/setup", relativeTo: base) else { return }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = Data("{}".utf8)
    request.timeoutInterval = 5
    probeSession.dataTask(with: request) { [weak self] _, response, error in
      Task { @MainActor [weak self] in
        guard let self = self else { return }
        if error != nil || (response as? HTTPURLResponse)?.statusCode != 200 {
          self.userScriptsCard?.applyState(.failed("请先连接 Chrome 扩展，再打开详情页。"))
        } else {
          self.userScriptsCard?.applyState(.inProgress(status: "等待开启…", message: "详情页已在 Chrome 后台打开。请手动切换到该页并开启 Allow User Scripts。"))
        }
      }
    }.resume()
  }

  private func handleRequestAccessibility() {
    axExplicitlyFailed = false
    axInProgress = true

    // Register 1Act in the Accessibility list (no-op prompt if already trusted), then open the
    // pane with the guided transition and the draggable 1Act accessory.
    let options = ["AXTrustedCheckOptionPrompt": false] as CFDictionary
    _ = AXIsProcessTrustedWithOptions(options)
    settingsGuide.present(pane: .accessibility, from: accessibilityCard)

    refreshAllStates(forceShowFailures: false, triggerBridgeProbe: false)
  }

  private func handleRequestScreenRecording() {
    screenExplicitlyFailed = false
    screenValidationError = nil
    screenCaptureValidated = false
    let alreadyAttempted = screenRecordingPromptAttempted
    screenRecordingPromptAttempted = true
    screenInProgress = true

    // Trigger macOS's native "Allow 1Act to record screen?" prompt directly first!
    let grantedNow = CGRequestScreenCaptureAccess()

    if grantedNow {
      screenInProgress = false
      refreshAllStates(forceShowFailures: false, triggerBridgeProbe: false)
      return
    }

    // Only jump to System Settings on retry (after the native prompt was already attempted)
    if alreadyAttempted {
      screenOpenedSystemSettings = true
      settingsGuide.present(pane: .screenRecording, from: screenCard)
    }

    refreshAllStates(forceShowFailures: false, triggerBridgeProbe: false)
  }

  private func validateScreenCapture() {
    guard screenValidationTask == nil, let window = window else { return }
    let windowId = CGWindowID(window.windowNumber)
    screenValidationTask = Task { [weak self] in
      do {
        try await WindowStreamCapture.validateAccess(windowId: windowId)
        self?.screenCaptureValidated = true
        self?.screenValidationError = nil
      } catch {
        self?.screenValidationError = error.localizedDescription
      }
      self?.screenValidationTask = nil
      self?.refreshAllStates(forceShowFailures: false, triggerBridgeProbe: false)
    }
  }

  private func handleCopyAIPromptAndSkip() {
    let cli = (NSHomeDirectory() as NSString).appendingPathComponent(".1act/bin/1act")
    let prompt = """
    请使用已授权的 1Act Computer Use 能力，在后台帮我安装 1Act Chrome 浏览器扩展，并开启它的「Allow User Scripts」。
    1Act 命令：\(cli)（下文记作 1act；用 `1act js '<代码>'` 执行，首次调用会打印 API 说明）。
    规则：只用 1Act 操作，不要使用你自带的 Computer Use 或浏览器工具；不要用 open 命令打开网址（Chrome 会跳到前台）；不要激活 Chrome。做不到就停下，告诉我卡在哪一步。

    0. 运行 `1act doctor`。如果 Chrome Extension 显示 CONNECTED 且 Chrome User Scripts 显示 ENABLED，说明全部装好，直接结束；如果只差 User Scripts，直接跳到第 6 步。如果 Chrome 没有运行，请我手动打开 Chrome 后再继续。
    1. 用 `let c = await cua.getApp("Google Chrome")` 读取界面结构，在我当前使用的 Chrome 窗口里点击地址栏（Address and search bar / 地址和搜索栏），粘贴 chrome://extensions 并按 Return。
    2. 如果「开发者模式（Developer mode）」开关没有打开，点击打开它。
    3. 点击「加载未打包的扩展程序（Load unpacked）」。在弹出的文件选择框里按 super+shift+g，粘贴下面的目录，按 Return，再点击「选择（Select）」：
       \(extensionDir)
    4. 如果列表里已经有另一个「1Act Browser Bridge」，不要删除它，报告给我。
    5. 再次运行 `1act doctor`，确认 Chrome Extension 显示 CONNECTED，并记下它的 id。
    6. 在同一个 Chrome 标签页的地址栏粘贴 chrome://extensions/?id=<上一步的 id> 并按 Return，打开 1Act Browser Bridge 详情页；找到「Allow User Scripts / 允许用户脚本」开关，如果是关闭的就点击打开。
    7. 运行 `1act doctor`，确认 Chrome User Scripts 显示 ENABLED，最后运行 `1act turn-ended`。
    """

    let pb = NSPasteboard.general
    pb.clearContents()
    pb.setString(prompt, forType: .string)

    chromeSkippedForAI = true
    chromeInProgress = false
    chromeExplicitFailureMessage = nil
    chromeCopyCount += 1

    refreshAllStates(forceShowFailures: false, triggerBridgeProbe: false)
  }

  private func handleInstallChromeExtension() {
    chromeSkippedForAI = false
    chromeExplicitFailureMessage = nil

    // Immediate failure check: extension directory must exist
    guard FileManager.default.fileExists(atPath: extensionDir) else {
      chromeInProgress = false
      chromeExplicitFailureMessage = "未找到扩展目录：\(extensionDir)。请确认 1Act 项目文件完整后重试。"
      refreshAllStates(forceShowFailures: false, triggerBridgeProbe: false)
      return
    }

    chromeInProgress = true

    // Open chrome://extensions in Google Chrome
    let openChrome = Process()
    openChrome.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    openChrome.arguments = ["-a", "Google Chrome", "chrome://extensions"]
    try? openChrome.run()

    // Reveal the extension directory in Finder
    let revealFinder = Process()
    revealFinder.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    revealFinder.arguments = ["-R", extensionDir]
    try? revealFinder.run()

    refreshAllStates(forceShowFailures: false, triggerBridgeProbe: false)
    // Also immediately verify bridge reachability; if bridge daemon isn't running, surface an immediate actionable error
    probeExtensionBridge(forceShowFailureOnResult: false, failIfBridgeUnreachable: true)
  }

  @objc private func handleVerifyAll() {
    refreshAllStates(forceShowFailures: true, triggerBridgeProbe: true)
  }

  /// macOS applies a newly granted Screen Recording permission only after the app relaunches, and a
  /// rebuilt 1Act only takes effect after a relaunch. Offer the footer restart in exactly those cases.
  private func updateRestartVisibility(screenRestartHelps: Bool) {
    guard let button = footerRestartButton else { return }
    let updatedOnDisk: Bool = {
      guard let exe = Bundle.main.executableURL,
            let modified = (try? FileManager.default.attributesOfItem(atPath: exe.path))?[.modificationDate] as? Date
      else { return false }
      return modified > processLaunchDate.addingTimeInterval(2)
    }()
    if updatedOnDisk {
      button.title = "重启以更新 1Act"
      button.toolTip = "已安装新版本 1Act，重启后生效"
    } else {
      button.title = "重启 1Act"
      button.toolTip = "重启 1Act 软件使录屏权限生效（无需重启电脑）"
    }
    button.isHidden = !(screenRestartHelps || updatedOnDisk)
  }

  @objc private func handleRestartButton() {
    handleRestartApp()
  }

  private func handleRestartApp() {
    let bundlePath = Bundle.main.bundlePath
    let sock = socketPath
    let bridge = bridgeUrl
    let extDir = extensionDir

    onBeforeRestart?()

    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/bin/sh")
    proc.arguments = [
      "-c",
      "sleep 0.4; open -a \"$1\" --args --socket \"$2\" --setup --bridge-url \"$3\" --extension-dir \"$4\"",
      "_",
      bundlePath,
      sock,
      bridge,
      extDir,
    ]
    proc.standardOutput = nil
    proc.standardError = nil
    try? proc.run()

    NSApp.terminate(nil)
  }

  @objc private func handleDoneButton() {
    window?.close()
  }
}
