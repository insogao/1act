# 1Act (v1.0.0)

一个轻量、自包含、零闭源依赖的统一 **Computer Use & Browser Use** 运行时，提供热重载 Chrome 扩展、显式隔离 IAB 浏览器与原生 macOS 后台桌面控制能力，让任意支持 CLI 或 MCP 的 AI 客户端都能直接获得丝滑的自动化体验。

## 核心能力与架构

| 模块 | 核心特性 | 实现位置 |
|---|---|---|
| **严格 Fail-Closed Chrome 扩展体验** | 默认直连用户真实 Chrome（绝不静默降级启动无头 `Google Chrome for Testing`）+ 彩色 `chrome.tabGroups`（默认分组 `1Act`）+ 动态 SVG Favicon（暗化原图标叠加黑色指针；后台完成打绿点/黄点）+ 自动静音 + `chrome.debugger` 1.3 不抢焦点 | [extension/](file:///Users/gaoshizai/work/codexuse/extension)（MV3 扩展）+ [src/chrome-extension-bridge.mjs](file:///Users/gaoshizai/work/codexuse/src/chrome-extension-bridge.mjs)（零依赖本地 WebSocket 桥接 `ws://127.0.0.1:18923`） |
| **扩展热重载调试（Hot-Reload）** | 监听扩展源码变化 + 空闲安全重载（`activeRpcCount === 0` 立即 `chrome.runtime.reload()`，忙碌时延迟到 RPC 归零）+ 500ms 快速重连 | `fs.watch` 递归监听 `extension/`（250ms 防抖）+ `1act ext-reload` 手动触发 + [extension/background.js](file:///Users/gaoshizai/work/codexuse/extension/background.js) |
| **模拟鼠标物理引擎** | Closed Shadow DOM（`#oneact-agent-overlay-root`, `z-index: 2147483646`）+ 240Hz 弹簧（短距 `<=196px` scoot / 长距 20 候选三次贝塞尔曲线）+ `#339cff` 光晕 + 到达后思考摆动 + 后台未观察零等待跳过 | [src/cursor-physics.mjs](file:///Users/gaoshizai/work/codexuse/src/cursor-physics.mjs) + [extension/content-1act.js](file:///Users/gaoshizai/work/codexuse/extension/content-1act.js) + [ComputerUseCursor.swift](file:///Users/gaoshizai/work/codexuse/native/mac/Sources/ComputerUseCursor.swift) |
| **原生 macOS 应用、Dock 图标、菜单栏与 PiP 堆叠** | 原生 `1Act.app`（`AppIcon.icns` + Dock 图标常驻 + 菜单栏快捷入口 + 最小化恢复）+ 无框非激活 `NSPanel` 多卡 PiP 堆叠（最多 5 卡、默认 `200 pt`、四角 `14×14 pt` 原生对角线缩放 `[100, 400] pt`、Hover 顶部 `Focus` + `✕ Hide` + 左下磨砂标签胶囊、点击聚焦原窗**不中止 AI**、无头 `iab` 点击切换 `200↔400 pt`） | [Main.swift](file:///Users/gaoshizai/work/codexuse/native/mac/Sources/Main.swift)、[HudOverlay.swift](file:///Users/gaoshizai/work/codexuse/native/mac/Sources/HudOverlay.swift)、[PermissionWindowController.swift](file:///Users/gaoshizai/work/codexuse/native/mac/Sources/PermissionWindowController.swift) |
| **统一 `cua_repl` 与收尾** | 持久化 JS REPL（`js` / `js_reset` / `turn_ended`）+ AX 增量 Diff + `markDeliverable()` / `markHandoff()` | [src/cua-api.mjs](file:///Users/gaoshizai/work/codexuse/src/cua-api.mjs)、[src/repl-engine.mjs](file:///Users/gaoshizai/work/codexuse/src/repl-engine.mjs)、[src/mcp-server.mjs](file:///Users/gaoshizai/work/codexuse/src/mcp-server.mjs) |

---

## 快速开始

### 1. 编译、生成图标、签名并安装 `~/.1act/1Act.app`
```bash
cd /Users/gaoshizai/work/codexuse
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install
npm run build
```
构建脚本会自动：
- 从 `assets/icon-source.png` 生成符合 macOS HIG 规范的圆角 squircle `AppIcon.icns` 以及 Chrome 扩展图标 `extension/icons/icon{16,48,128}.png`；
- 编译原生 Swift 引擎至 `native/mac/1Act.app`；
- 自动检测本机 `Developer ID Application`（或 `Apple Development`）证书进行签名，并同步安装至 `~/.1act/1Act.app`（通过 macOS LaunchServices 启动并监听 `~/.1act/runtime/mac.sock`，使 TCC 永久将辅助功能与录屏权限归属到 `1Act.app` 自身，跨所有终端与 AI 客户端共用）。

### 2. 一键图形化权限与连接向导（推荐）
```bash
./bin/1act.mjs setup
```
弹出原生 macOS 竖排 3 项权限向导窗口（也可直接双击 `~/.1act/1Act.app`、点击 Dock 图标或顶部菜单栏图标打开）：
1. **辅助功能权限（Accessibility）**：一键触发系统授权并跳转系统设置，未通过时展示醒目红框错误诊断；
2. **录屏与系统录音权限（Screen Recording）**：首次点击直接触发 macOS 原生录屏授权弹窗，并支持一键「重启 1Act」刷新软件权限（无需重启电脑）；
3. **Chrome 浏览器扩展（支持热更新）**：一键打开 `chrome://extensions` 并在 Finder 定位 `/Users/gaoshizai/work/codexuse/extension`，每 0.8s 实时探测本地桥接（`127.0.0.1:18923`）连接状态。

也可随时在终端运行 `./bin/1act.mjs doctor` 检查所有权限与扩展状态！

> **严格 Fail-Closed 策略**：默认浏览器为 `"chrome"`。若扩展未安装或未连接，`createBrowserTab("chrome", ...)` / `listTabs({ browser: "chrome" })` / `getTab(..., { browser: "chrome" })` 会直接报错并提示加载扩展，**绝不静默降级启动无头 Chromium**。只有显式传入 `"iab"` 时才使用隔离的 Playwright 托管浏览器。

此时用 `cua.createBrowserTab("chrome", "https://www.bilibili.com", { sessionName: "🔎 B站搜索" })` 即可看到：
- 不把 Chrome 弹到最前面、不切走你当前 Tab；
- Chrome 顶部自动生成彩色分组 `🔎 B站搜索`（默认 `1Act`），Tab 图标变成暗化原图标 + 黑色小指针，后台自动静音；
- 右下角出现无框圆角 `200 pt` PiP 缩略图：
  - 四角 `14×14 pt` 原生 macOS 对角线缩放光标（`100..400 pt`）；
  - Hover 时右上角浮现 **Focus window** 与 **Hide (`✕`)** 按钮（带原生 tooltip 和菜单），左下角浮现磨砂胶囊标签（如 `Chrome · 哔哩哔哩`）；
  - **单击缩略图或 Focus 按钮**直接把该 Chrome 标签页切到眼前，**AI 不中断**，你能亲眼看到 240Hz 蓝色发光模拟鼠标在真页面里丝滑滑动点击！

### 3. 扩展热重载调试
修改 `/Users/gaoshizai/work/codexuse/extension` 下的任意 `.js`/`.json`/`.css`/`.html` 文件后，daemon 会自动推送 `reload_extension`，扩展在无进行中 RPC 时自动安全调用 `chrome.runtime.reload()` 并于 ~500ms 内重连。也可以随时从终端手动触发：
```bash
./bin/1act.mjs ext-reload
```

### 4. 显式体验隔离后台浏览器 (`iab`) + PiP 缩略图
```bash
./bin/1act.mjs demo
```

### 5. MCP 接入（Claude Code / Cursor / Antigravity 等）
```json
{
  "mcpServers": {
    "cua_repl": {
      "command": "node",
      "args": ["/Users/gaoshizai/work/codexuse/bin/1act.mjs", "mcp"]
    }
  }
}
```
MCP 暴露统一的三个工具：`js`、`js_reset`、`turn_ended`（`serverInfo.name = "1act-cua-repl"`）。
