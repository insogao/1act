# 1Act

面向 macOS 的 Computer Use / Browser Use 实验运行时：签名的本地原生服务、持久化 JavaScript REPL、CLI、MCP 和连接用户 Chrome 的 MV3 扩展。

目前仍是开发版本。目标是全程后台操作与宿主内预览；**尚未达到与 Codex 完全一致的程度**。当前归档：[2026年11月29日快照及待复查项](docs/investigations/ARCHIVE_2026-11-29.md)。复现命令、证据和开放问题见 [调查档案](docs/investigations/2026-11-29-computer-browser-use.md)。

## 开发与启动

```bash
npm install
npm run build
node bin/1act.mjs setup
node bin/1act.mjs doctor
```

构建脚本生成、签名并安装 `~/.1act/1Act.app`。优先使用本机 Developer ID / Apple Development 证书；未配置证书时使用临时签名。系统权限归属于这个应用，可在系统设置中撤销，签名身份变化可能需要重新授权。

设置向导区分辅助功能权限、实际窗口截图验证和 Chrome 扩展连接。截图验证在设置窗口内运行，避免把首次屏幕访问确认留到任务中。复制扩展安装提示词不代表扩展已经就绪。`doctor` 的录屏项目仅表示系统权限预检；实际截图是否成功，以设置向导和截图调用为准。

Chrome 扩展开发安装：在 `chrome://extensions` 开启 Developer mode，点击 Load unpacked，选择本项目的 `extension/`。连接到本地服务并完成握手后，`doctor` 才显示 CONNECTED。扩展目录支持空闲时热重载。

## 使用

```bash
node bin/1act.mjs js 'let app = await cua.getApp("TextEdit");'
node bin/1act.mjs js 'await app.getAXState();'
node bin/1act.mjs js 'let tab = await cua.createBrowserTab("chrome", "https://example.com", { sessionName: "🔎 Test" });'
node bin/1act.mjs js 'await tab.getScreenshot();'
node bin/1act.mjs turn-ended
```

变量在调用之间保留；`reset` 清空绑定但保留已打开的标签页。默认浏览器 `chrome` 需要真实扩展连接，失败时直接报错。只有显式选择 `iab` 才启动隔离的 Playwright Chromium。

原生输入使用窗口身份、进程投递和 XPC 文件选择器路由；不将目标应用激活到前台，也不会降级成全局 HID 输入。`foreground: true` 会报错。普通文本 paste 使用 Unicode 输入，避免远程文件选择器晚读剪贴板导致插入错误内容。后台输入依赖运行时解析的 macOS 私有接口：不保证所有系统版本、应用或菜单都兼容；目标身份不明确时拒绝操作。

## 预览与宿主

CLI/MCP 会沿调用进程查找真正的 GUI 宿主并自动注册预览；不会把用户碰巧切换过去的其他应用当成宿主。默认不弹出全局置顶窗口，也不在桌面上绘制模拟指针。无法识别宿主时，可从应用列表取得窗口 ID，手动注册：

```javascript
await cua.hud.attach({ appId: "com.openai.codex", windowId: 123 });
await cua.hud.show();
```

这里的 `123` 必须替换成实际宿主窗口 ID。外部适配器跟随宿主，宿主不活跃、隐藏或窗口不可用时隐藏预览。关闭后不会因下次工具调用而重现；支持放大/还原、拖动和角落缩放。任务完成会保留最后画面，显示应用图标和绿色勾选，约 30 秒后消失；取消则立即隐藏。

**外部跟随预览不是嵌入 Codex 的原生视图。** 真正的同进程宿主可以通过 `registerHostWindow` 建立原生父子窗口关系；跨进程嵌入仍需要宿主提供窗口句柄或视图集成。普通 MCP 接入本身不会提供这样的嵌入能力。

## MCP

将命令中的路径替换为本机项目绝对路径：

```json
{
  "mcpServers": {
    "1act": {
      "command": "node",
      "args": ["/absolute/path/to/1act/bin/1act.mjs", "mcp"]
    }
  }
}
```

暴露 `js`、`js_reset`、`turn_ended`；截图以 MCP 图片内容返回。

## 验证

```bash
npm test                 # API/连接/窗口身份单元测试 + 原有集成回归
npm run test:ui          # 原生预览关闭、缩放、宿主归属与隐藏行为
npm run test:native      # 有权限的真实桌面测试，含原生文件选择器
```

原生测试通过 LaunchServices 后台启动一个 `.regular` 测试应用，不借用 Codex 原生 Computer Use 的输入能力。独立守卫每约 8 ms 检查窗口层级，目标窗口或其文件选择器覆盖宿主时终止测试；同时记录有效采样和心跳。报告在 `test-results/`，测试不会永久保留自己的窗口或目录。轮询测试不能证明任意时刻、任意应用都绝无闪现；受控测试通过也不能替代真实 Chrome 验收。

[交接文档](HANDOFF_FOR_CODEX.md) 包含旧版本背景；最新结果应以测试输出和开发记录为准。后台输入的公开协议来源见 [第三方声明](THIRD_PARTY_NOTICES.md)。本项目不依赖或分发 Codex 的私有运行时。

## Discoverable media skills

Use `await cua.skills.list()` for compact metadata,
`await cua.skills.describe("media.download")` for parameters and mandatory policy,
and `await cua.skills.run("media.download", { url })` for a single requested item.
Built-ins: `media.resolve`, `media.download`, `media.sites`; X/TikTok aliases remain
available. MCP adds fixed `skills_list`, `skills_describe`, `skills_run` tools.
Draft a new adapter with `node bin/1act.mjs skill new --site example`.
See [media pipeline and adapter guide](docs/media-skills.md) for policy, fallback
limits, file layout and phase 2 user-adapter plans.

Dynamic user skills run in full-permission Node child processes with zero approval prompts, live editing and no per-skill extension rebuilds. See [dynamic skills](docs/dynamic-skills.md).

标签页所有权、默认回合清理、可选 agent hooks 和登录/验证码接管见
[tab lifecycle and takeover](docs/tab-lifecycle.md)。
