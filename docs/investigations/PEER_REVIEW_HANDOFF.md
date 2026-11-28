# 给其他 AI 的独立调研与体验任务

请接手独立复查 1Act，不要默认前一位 agent 的结论正确。仓库是 `https://github.com/insogao/1act`，本机 checkout 是 `/Users/gaoshizai/work/codexuse`。本次先归档，不继续增加功能；优先给出反证和可复现问题。稳定入口是 `archive-2026-11-29` 标签，实施代码提交为 `038a22f63a4f750df9f0ac6b839892a9f86bb3a4`。

先读 `AGENTS.md`、`README.md`、`docs/investigations/2026-11-29-computer-browser-use.md` 和其 evidence 目录。原始 `HANDOFF_FOR_CODEX.md` 只作历史背景。报告必须写明使用的提交 SHA、系统版本、实际执行工具与截图来源。

## 已有证据，仍需你独立复测

- 1Act 是项目自己的原生服务、CLI/MCP 和 Chrome 扩展，未导入 Codex 私有运行时。
- 已用 1Act 从此前已打开的文件选择器确认扩展目录，`doctor` 显示 CONNECTED/INSTALLED。
- 当前机器 macOS 26.0.1。受控 `.regular` AppKit 应用通过后台点击、Unicode、第二窗口滚动、目录读取、Go to Folder 与选择目录测试，独立守卫有有效采样。
- 真实 Chrome 页面 AX 和 199482 字节 PNG 已取得；大 WebSocket 续帧有失败/成功回归。
- 已实测预览可见、绿色完成态和延时自动隐藏。跨进程显示为 `external-following`，不是原生 Codex 嵌入视图。
- `npm test` 最近结果为 6 个单元测试及原有 18 项集成通过，原生桌面回归 7 项通过，原生预览 UI 套件通过。

这些不是你可以直接转抄的验收结论。请优先尝试证明它们在哪些条件下不成立。

## 任务 A 源码与实现机制调查

只读分析即可，不与体验 agent 同时控制 UI。

1. **真正的宿主嵌入。** 已发现分发 JS 中的 `registerRemoteHostedPIPContentHost`、nativeWindowHandle、anchorRect 等参数；尚未查清完整 native view/renderer 链路。确认 Codex 如何随父窗口遮挡、最小化和切聊天。普通 MCP 能接入什么？哪些必须由宿主提供集成？不要把位置跟随当作真正嵌入。
2. **放大与窗口光效。** 用户点击原生预览的放大入口后，看到目标窗口及外围光效。当前只确认 Fog/Cursor/Focus 等符号存在，未证明具体实现。请追踪 focus-presentation 到 native 动作和视觉承载表面，区分窗口激活、独立预览、共享渲染与边框提示。写出证据，不只猜 UI 样式。
3. **后台焦点与窗口顺序。** 已确认 SyntheticAppFocusEnforcer、SystemFocusStealPreventer、WindowOrderingObserver 等符号，但没有 Swift 方法体。请核查它们的公开接口/分发代码能支持到什么程度，哪些推断仍缺证据。不得直接链接、复制私有服务作为 1Act 的实现。
4. **真实输入所有者。** 检查 `BackgroundInput.swift`、AX→CG 匹配与 XPC 面板路由。特别测试多个应用的同位置文件选择器、同标题/同 frame 浏览器窗口。当前仅在候选不唯一时拒绝，客户端关联证明仍不充分。
5. **私有 SPI 的适用范围。** 当前仅本机有证据。指出对不同 macOS、AppKit、Electron、Chromium、菜单、拖拽及 IME 的兼容边界；不要以“不报错”替代实际输入成功。

本机可读分发包是 `/Applications/ChatGPT.app`，不是 `/Applications/Codex.app`。调查档案含版本、哈希、检索命令与 ASAR entry。原生 Swift 符号不是完整源码。私有原文和用户截图不要提交进仓库。

## 任务 B 用户体验与流程实测

请从真实用户视角记录过程，重点找“藏在后台但界面不对”的问题。一次只让一个 agent 实机操作。

1. **明确工具来源。** 所有被测动作使用项目的 `node ./bin/1act.mjs` 或本项目 MCP。原生 Codex CUA 仅可作为另一个独立对照/只读观察者，不可替项目完成动作。若绑定过同一目标，换新目标 PID 再做无原生参与的独立复测。
2. **后台行为。** 用户留在宿主继续输入，测试 native app、Chrome 与文件选择器。既看前台 PID，也看实际窗口是否覆盖宿主。任何弹出/遮挡都算失败；停止并保留时间、PID、窗口 ID、画面和当前操作。
3. **预览可见性。** 两种操作都应有合理预览。检查宿主被另一应用盖住、同应用另一窗口盖住、最小化、切 Space、全屏和多显示器时是否仍悬浮在外。
4. **预览控件。** 检查 hover 的关闭、放大/还原、Focus，检查拖动与四角缩放。点击 × 后再调用工具，不能自动重开。明确“放大预览”与“把目标窗口切到眼前”目前是否符合用户期望，而非只确认按钮可点。
5. **任务完成。** 保留最终画面、应用图标与绿色勾选，约 30 秒后自动隐藏。取消应立即隐藏，不显示完成成功。区分 Chrome 标签标记和预览卡片的完成态。
6. **干净安装流程。** 之前只完成了已打开面板的后半段，不是从零安装。若需要新 profile/新用户环境，请由用户选择合适测试环境；不要卸载现有扩展、重置 TCC 或影响用户登录状态来制造“干净环境”。
7. **其他客户端。** 分别检查 CLI 和 MCP 的 GUI 宿主自动发现、显式宿主绑定是否会被覆盖。终端、远程/无 GUI 调用时，应明确说明能力边界。

可以运行：

```bash
npm run build
npm test
npm run test:ui
npm run test:native
node ./bin/1act.mjs doctor
```

`test:native` 有独立 runtime/socket、LaunchServices 后台夹具和窗口层级守卫。先检查守卫的有效样本、心跳和宿主可见性。8 ms 采样不是逐帧无闪现证明。不要为了通过而关守卫。

## 任务 C 可选 权限和多 agent 边界

- 核查产品级逐 App／逐网站授权与系统 TCC 是否被混为一谈。当前没有原生同等的产品策略层；检查本地 WebSocket Origin、扩展身份、连接替换、伪造 hello/响应等边界。连接握手不是身份认证。用隔离测试端口复现，不要劫持真实 Chrome 的生产连接。
- 检查首次辅助功能、录屏、二次屏幕访问确认、重启和权限撤销后，向导是否如实显示能力。当前已授权机器没有重走首次授权流程。
- 检查 HTML paste 的剪贴板恢复、取消、输入焦点变化和用户同时复制是否丢数据。普通文本现走 Unicode 输入，不走共享剪贴板。
- 检查并行 CLI/MCP、默认 browser session、持久 REPL 和隐藏状态。当前并没有完成聊天级隔离，不得宣称“多个 AI 同时操作完全互不影响”。

## 请提交的结果格式

每个问题独立列出：严重程度、提交 SHA、系统/客户端、复现步骤、预期、实际、证据路径、已验证事实、推断、建议下一实验。注明是否借用了原生 Codex 工具、是否有用户窗口操作干扰。

没有复现也要写清测试范围。遇到证据不足，请列出需要额外观察的点，不要自行补齐 Codex 的闭源方法体。把新证据加入调查档案，保留被推翻的旧结论和原因。
