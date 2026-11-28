> **2026-11-29 更新**：以下为原始交接背景，不是当前验收报告。接手后的证据、失败实验、修复、运行结果和开放问题统一见 [调查档案](docs/investigations/2026-11-29-computer-browser-use.md)。当前已接通真实 Chrome 扩展；不可据旧 18 项模拟/集成测试推断原生体验已经完整复现。

# 1Act 项目交接文档（Handoff for Codex）

> **项目目录**：`/Users/gaoshizai/work/codexuse`
> **当前状态**：`1Act` v1.0.0 已完成清洁室架构搭建、原生 macOS 签名打包、Dock/菜单栏常驻、图形化权限向导、热更新 Chrome 扩展桥接及 18/18 自动化测试；但在真实 Computer Use 实测（操作 Chrome `chrome://extensions` 的 `NSOpenPanel` 文件选择框安装扩展）时暴露了 macOS 原生输入与 AX 遍历的底层细节问题，现交由 **Codex** 接手优化 Computer Use 核心能力并打通端到端体验。

---

## 1. 项目目标

构建一个开源、自包含、无商标冲突的 **`1Act`** 本地 Computer Use & Browser Use 运行时（统一持久化 JS REPL `cua_repl` + CLI + MCP），让任意 AI Agent 获得与成熟桌面自动化一致的体验：
- **Browser Use（默认直连真实 Chrome）**：通过本地热更新 MV3 Chrome 扩展（`extension/`）连接用户已登录的 Google Chrome，严格 **Fail-Closed**（扩展未连上时绝不静默降级启动无头 Chromium），支持 Tab Groups、动态 SVG Favicon、后台自动静音、`chrome.debugger` 1.3 不抢焦点操作、240Hz 弹簧/贝塞尔模拟光标与 `fs.watch` 空闲热重载。仅在用户显式指定 `"iab"` 时启动隔离 Playwright Chromium。
- **Computer Use（macOS 原生桌面应用）**：独立签名的 `~/.1act/1Act.app`（`com.1act.agent`），通过 LaunchServices 拉起并监听 `0600` Unix Domain Socket（`~/.1act/runtime/mac.sock`），让 macOS TCC 将辅助功能与录屏权限永久归属到 `1Act.app`，供所有终端与 AI 客户端共享。
- **原生 UI 反馈**：多卡非激活浮动 PiP 缩略图（`PIPStackWindow`，默认 `200 pt`，四角 `14×14 pt` 原生对角线缩放 `[100, 400] pt`，hover 显示 Focus + Hide 与左下标签胶囊）、模拟鼠标窗口、Dock 图标 + 菜单栏常驻 + 竖排 3 项图形化权限向导（`1act setup`）。

---

## 2. 目录与关键文件说明

| 路径 | 职责 |
|---|---|
| `bin/1act.mjs` | 统一 CLI 入口（`js` / `reset` / `turn-ended` / `ext-reload` / `setup` / `doctor` / `mcp` / `stop` / `demo`） |
| `src/daemon.mjs` | 后台常驻守护进程（监听 `~/.1act/runtime/repl.sock`，维护持久化 REPL、BrowserRuntime、MacComputerUseClient） |
| `src/cua-api.mjs` | 统一 `cua` API（`getState` / `getApp` / `createBrowserTab` / `getTab` / `listTabs` / `hud` 等）与 `App`/`Tab` 封装 |
| `src/repl-engine.mjs` | 持久化 VM JS REPL，自动输出与增量 AX Diff 集成 |
| `src/ax-diff.mjs` | 紧凑 AX 树行级 Diff（低变更输出 `[AX Diff]`，高变更或 `disableDiffing: true` 输出全量树） |
| `src/mac-client.mjs` | Node 侧客户端：自动同步/通过 `open -g` 启动 `~/.1act/1Act.app`，经 `~/.1act/runtime/mac.sock` 发送 NDJSON RPC |
| `src/chrome-extension-bridge.mjs` | 零依赖本地 WebSocket/HTTP 桥接（`ws://127.0.0.1:18923`）+ `fs.watch` 递归监听 `extension/` 自动热更新 + Chrome Profile 只读检测 |
| `src/browser-runtime.mjs` | `"chrome"`（严格 Fail-Closed 走扩展桥接）与 `"iab"`（显式隔离 Playwright Chromium）双引擎调度 |
| `src/mcp-server.mjs` | 标准 MCP stdio 服务器（`1act-cua-repl` v1.0.0，暴露 `js` / `js_reset` / `turn_ended` + 原生图片块） |
| `extension/` | 热更新 MV3 扩展（`manifest.json`、`background.js`、`content-1act.js`、`icons/icon{16,48,128}.png`） |
| `native/mac/Sources/Main.swift` | `1Act.app` 入口（`.regular` Dock 图标、`NSStatusItem` 菜单栏、Unix Socket / `--stdio` RPC 路由、最小化唤回） |
| `native/mac/Sources/MacEngine.swift` | **Computer Use 核心引擎**（AX 遍历、元素缓存、点击/拖拽/滚动/按键/输入/粘贴、剪贴板恢复）—— **重点优化目标** |
| `native/mac/Sources/ScreenCapture.swift` | `ScreenCaptureKit` 单窗口截屏与后台实时流捕获 |
| `native/mac/Sources/HudOverlay.swift` | 多卡浮动 `PIPStackWindow`（四角缩放、Hover Focus/Hide、Badge 胶囊、完成打勾淡出） |
| `native/mac/Sources/ComputerUseCursor.swift` | macOS 原生屏幕模拟光标浮层 |
| `native/mac/Sources/PermissionWindowController.swift` | 竖排 3 项权限与连接向导（无自动超时标红；Card 3 支持「复制提示词让 AI 安装并跳过」与「自己安装」） |
| `native/mac/Sources/SocketServer.swift` | `0600` Unix Domain Socket NDJSON 服务端 |
| `scripts/build-mac.mjs` | 编译 Swift、生成 macOS HIG Squircle `AppIcon.icns` 与扩展 PNG、使用 `Developer ID Application` 签名、同步到 `~/.1act/1Act.app` 并严格校验 |
| `skills/1act/SKILL.md` | 给外部 AI 使用的 Skill 文档 |
| `tests/verify.mjs` | 18 项端到端自动化验证脚本（`npm test`） |

---

## 3. 已完成并验证通过的能力

1. **构建与签名**：
   - `npm run build` 自动检测本机证书 `Developer ID Application: jian gao (RAXC5D3A3S)`，使用 `--force --deep --options runtime` 签名并 `ditto` 同步至 `~/.1act/1Act.app`。
   - `codesign --verify --deep --strict` 双份通过。
   - 本机 macOS TCC 已对 `com.1act.agent`（`~/.1act/1Act.app`）授予 **辅助功能（GRANTED）** 与 **录屏权限（GRANTED）**。
2. **自动化测试**：
   - `npm test`（`node tests/verify.mjs`）**18 / 18 全部通过**，覆盖独立 app bundle、0600 socket、doctor、PiP RPC、112 个系统应用发现、Fail-Closed 策略、扩展桥接路由、手动与 `fs.watch` 热更新、IAB AX 提取/Diff/截屏/`js_reset`/`turn_ended`、MCP stdio 服务。
3. **权限向导 UX**：
   - `LSUIElement = false` + `.regular` 策略，Dock 与顶部菜单栏常驻，最小化点 Dock 可直接恢复。
   - 重启文案明确写为 `重启 1Act`（无需重启电脑）。
   - 已移除所有 6s/8s 自动标红倒计时，Card 3 提供「复制提示词 · 让 AI 安装（跳过）」与「自己安装」双选项。

---

## 4. 真实 Dogfooding 暴露的问题（需 Codex 重点修复）

在使用 `1Act` Computer Use 亲自操作 Google Chrome（`chrome://extensions` -> 点击 `Load unpacked` -> 在 macOS 文件选择框选择 `/Users/gaoshizai/work/codexuse/extension`）时，暴露了以下 **4 个核心问题**：

### 问题 1：`MacEngine.swift` 窗口定位错误（多窗口 / 悬浮窗干扰）
- **位置**：`native/mac/Sources/MacEngine.swift` 中 `primaryWindowId(for:)`（约 L509）和 `postEvent(_:pid:windowId:foreground:)`（约 L515）。
- **现象**：
  - `primaryWindowId(for: pid)` 简单取了 `collectVisibleWindowsByPid()[pid]?.first`，在 Google Chrome 上命中了 `Window 1: "Window" [10, 45, 66, 20]`（`WindowSharingSessionButton` 小悬浮条），而不是真正的 `Extensions` 主窗口，更不是 `sheet "open"` 文件选择器。
  - 更严重的是，即使调用方显式传了 `{ foreground: true }`（走 `cghidEventTap`），`postEvent` 仍然强行往鼠标事件上写入了这个错误的 `windowId`（`mouseEventWindowUnderMousePointer`），导致事件被错误路由或丢弃。
  - 当 Chrome 同时打开多个 Profile 窗口（如 `jian (codex大号)` 和 `gao (gao-codex小号)`）时，`app.activate(options: [.activateAllWindows])` 未必把包含目标元素/sheet 的那个窗口置为 key window。
- **建议修复方向**：
  - 在 `CachedElement` 中记录元素所属的 `AXWindow`（及其 `CGWindowID` via `_AXUIElementGetWindow` 或按 frame 精确匹配 `CGWindowListCopyWindowInfo`）。
  - 过滤掉工具条/极小辅助窗（如 `width < 100 || height < 50` 或非标准 layer）。
  - 当 `foreground == true` 时：先对目标元素所属的 `AXWindow` 执行 `AXRaise` 并激活 app，且走 `cghidEventTap` 时不要盲目写入错误的 `windowId`。

### 问题 2：macOS `NSOpenPanel`（远程 XPC 文件选择框）键盘快捷键与输入失效
- **位置**：`native/mac/Sources/MacEngine.swift` 中 `pressKey` / `postKeyEvent` / `click` / `paste`。
- **现象**：
  - 点击 `Load unpacked` 成功在后台弹出了 `sheet "open"`（`Select the extension directory.`），并且 `chrome.click(155, { foreground: true })` 成功点击侧边栏切换到了 `gaoshizai` 目录。
  - 但随后执行 `chrome.pressKey("super+shift+g", { foreground: true })`（尝试唤起 macOS 文件选择框的「前往文件夹 / Go to Folder」弹窗）没有任何反应。
- **原因分析**：
  - macOS 的 `NSOpenPanel` 运行在独立 XPC 进程（`com.apple.appkit.xpc.openAndSavePanelService`）中。
  - `postKeyEvent` 仅发送了单个带 `flags` 的 `CGEvent(keyboardEventSource: nil, virtualKey: 5, keyDown: true/false)`，未按顺序发送修饰键 `flagsChanged` / `keyDown(Command)` + `keyDown(Shift)`，或使用 `nil` event source（而非 `CGEventSource(stateID: .hidSystemState)`），导致 `NSOpenPanel` 的快捷键拦截器未触发 `Cmd+Shift+G`。
  - 另外，`performSecondaryAction(155, "Open")` 在 `NSOpenPanel` 侧边栏 cell 上返回 `AXError -25205`（`kAXErrorCannotComplete`）。
- **建议修复方向**：
  - 参考 Codex 自身 Computer Use 的 macOS 键鼠注入实现，改进 `CGEventSource`、组合键修饰键时序、焦点窗口确认（以及后台/前台焦点策略），确保 `Cmd+Shift+G`、`Cmd+V`、`Return`、`Tab` 等系统级对话框快捷键在 `NSOpenPanel` / Chrome / Electron 中稳定可用。

### 问题 3：`walkAX` 未展开 `NSOpenPanel` 的 `AXBrowser`（`column view`）内部文件夹列表
- **位置**：`native/mac/Sources/MacEngine.swift` 中 `walkAX`（约 L388–L480）。
- **现象**：
  - 在 `sheet "open"` 的 AX 树输出中，只能看到 `browser "column view" [actions: ShowMenu]` 这一行，下面完全没有列出 `gaoshizai` 目录里的子文件夹（如 `work`、`esp`、`Games`、`Workbuddy` 等），导致 AI 无法通过 AX 索引直接点击目录里的文件夹。
- **原因分析**：
  - `AXBrowser` / `AXScrollArea` / `AXOutline` 在部分系统控件中需要额外读取 `kAXVisibleChildrenAttribute` / `kAXColumnsAttribute` / `kAXRowsAttribute`（而不仅仅是 `kAXChildrenAttribute`），或者受限于 `maxNodes = 600` / `maxDepth = 14` 提前截断。
- **建议修复方向**：
  - 在 `walkAX` 中针对 `AXBrowser`、`AXList`、`AXOutline`、`AXTable` 支持回退读取 `AXColumns` / `AXRows` / `AXVisibleChildren`，并对当前 `sheet` / 弹窗给予优先遍历权重（避免被后面其它 Chrome 窗口的几百个无关 DOM 节点吃光 `maxNodes` 预算！）。

### 问题 4：首次录屏弹出 macOS `"bypass the system private window picker"` 系统授权框
- **位置**：`native/mac/Sources/ScreenCapture.swift` 与 `native/mac/Sources/PermissionWindowController.swift`。
- **现象**：
  - 在权限向导中授予 Screen Recording 后，用户首次调用 Computer Use 截屏/PiP 时，macOS 15+ 会再次弹出系统确认框：`"1Act would like to bypass the system private window picker and directly access your screen and audio"`。
  - 这虽然是 macOS Sequoia/Tahoe 的正常安全机制（每约 30 天确认一次），但在实际执行任务中途突然弹出非常打断体验。
- **建议修复方向**：
  - 在权限向导 Step 2（或检测到录屏已授权后的首次预热）主动发起一次轻量 `SCScreenshotManager` / `SCShareableContent` 预热调用，让用户在配置向导阶段就一次性点掉「Allow」确认，避免正式跑 AI 任务时被打断；并在向导文案中简短说明这是 macOS 15+ 的正常二次确认。

---

## 5. 交接后的验收清单（建议 Codex 完成后逐项验证）

1. **修复上述 4 个 Computer Use 核心问题**，运行 `npm run build` 重新编译、签名并同步到 `~/.1act/1Act.app`。
2. **回归测试**：运行 `npm test` 确保原有 **18 / 18** 项测试继续全部通过，并补充针对 `NSOpenPanel` / 多窗口聚焦 / 组合键的回归用例。
3. **真实端到端 Dogfooding 闭环**：
   - 使用 `1Act` 自己的 Computer Use 能力自动在 Google Chrome（`chrome://extensions`）中加载 `/Users/gaoshizai/work/codexuse/extension`。
   - 运行 `/Users/gaoshizai/work/codexuse/bin/1act.mjs doctor` 验证：
     - `macOS Accessibility: GRANTED`
     - `macOS Screen Rec: GRANTED`
     - `Chrome Extension: CONNECTED`
   - 用 `1act js 'let tab = await cua.createBrowserTab("chrome", "https://example.com", { sessionName: "🔎 Test" }); await tab.getAXState();'` 验证真实 Chrome Tab Group、PiP 缩略图（含四角缩放与点击聚焦）、模拟光标及扩展热更新全链路畅通。

---

## 6. 常用命令速查

```bash
cd /Users/gaoshizai/work/codexuse

# 编译 Swift + 生成图标 + Developer ID 签名 + 同步到 ~/.1act/1Act.app
npm run build

# 运行 18 项端到端测试
npm test

# 启动图形化权限向导
./bin/1act.mjs setup

# 查看环境/权限/扩展连接状态
./bin/1act.mjs doctor

# 手动触发 Chrome 扩展热更新
./bin/1act.mjs ext-reload

# 停止后台 daemon 与托管进程
./bin/1act.mjs stop
```
