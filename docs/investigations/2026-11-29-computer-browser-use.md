# Computer Use 与 Browser Use 调查记录

本记录用于后续 agent 复核和继续开发 1Act。调查跨越 2026-11-28 至 2026-11-29，日期按 Asia/Singapore 记录。它保留事实、失败实验、推断和未完成项，不代表与 Codex 百分之百一致的验收报告。

归档快照见 [2026年11月29日归档](ARCHIVE_2026-11-29.md)，独立复查任务见 [其他 AI 接手清单](PEER_REVIEW_HANDOFF.md)。实施代码提交为 `038a22f63a4f750df9f0ac6b839892a9f86bb3a4`。

## 当前结论与范围

1Act 是本仓库自己的 Swift 服务、Node REPL、CLI、MCP 与 MV3 Chrome 扩展。真实扩展已由 1Act 的原生能力完成目录选择并连接。受控 `.regular` AppKit 应用的后台文件选择流程通过了独立桌面监控测试。CLI/MCP 的 GUI 宿主自动注册、浏览器绿色完成态与真实 PNG 回归已补上；真正嵌入 Codex 的视图集成和目标窗口光效仍未完整复现。

不得将“测试夹具通过”写成“所有应用均可后台操作”，也不得将“扩展握手成功”写成“Browser Use 全链路已经通过”。

## 环境与复核锚点

| 项目 | 观察值 |
| --- | --- |
| 仓库 | `https://github.com/insogao/1act` |
| 本地目录 | `/Users/gaoshizai/work/codexuse` |
| 调查起点提交 | `1a72adfc21197c6a5633ea486151090ba86700b3`，后续修复当时仍在工作树 |
| macOS | 26.0.1，build 25A362 |
| 实际桌面安装包 | `/Applications/ChatGPT.app`，进程中的 Codex 功能属于此包 |
| 桌面应用版本 | `CFBundleShortVersionString=26.1120.50957`，`CFBundleVersion=30866` |
| 原生服务 | `$HOME/.codex/computer-use/Codex Computer Use.app/Contents/MacOS/SkyComputerUseService` |
| JavaScript 包 | `@oai/sky` 0.7.26，位于桌面安装包的 `Contents/Resources/cua_node/lib/node_modules/` |
| `app.asar` SHA256 | `c6488597167abbbeff5a2422cdbe63f7466143b9770a224c9bc6ac2168631f13` |
| 原生服务 SHA256 | `4e7ccc89d53689cf4439203bab61fcd86b5fe6f9177aeecb65c06542ae6a5427` |
| 公开参考实现 | Codewhale commit `2b1bb49e797853d4e9f9b47e3a6b680d264ec461`，MIT |

上述哈希只标识本次观察的安装包；升级后应重新调查，不应沿用旧偏移或把旧符号当成新版本事实。

## 证据目录

| 编号 | 内容 | 位置与复核方法 |
| --- | --- | --- |
| E01 | 用户提供的原生缩略预览参考 | `private/native-preview-reference.png`，仅本机、Git 忽略 |
| E02 | 用户肉眼发现测试窗口遮挡 Codex | `private/reported-fixture-intrusion.png`，仅本机、Git 忽略 |
| E03 | 用户提供的 Chrome 分组截图 | `private/reported-browser-group.png`，仅本机、Git 忽略；分组名不能证明其他 AI 每一步使用的工具 |
| E04 | 可读的原生输入 JS 客户端 | 安装包 `@oai/sky/dist/project/cua/sky_js/src/targets/mac/client.js` 与 `native-pipe.js` |
| E05 | 预览宿主注册 JS | `app.asar` 内 `.vite/build/early-bootstrap-916-5cf181a62de3d3c8.js` |
| E06 | 原生组件符号与签名 | 对上表原生服务执行 `nm -a … | xcrun swift-demangle`，见下方检索词 |
| E07 | `.regular` 应用独立回归结果 | [native-regular-verification.txt](evidence/native-regular-verification.txt) |
| E08 | 真实 Chrome 扩展安装与监控摘要 | [chrome-installation.json](evidence/chrome-installation.json) |
| E09 | 大消息续帧失败与修复测试 | [websocket-fragmentation.txt](evidence/websocket-fragmentation.txt)、`tests/bridge-readiness.test.mjs` |
| E10 | 独立代码审查后的修正 | 本文件的审查表、对应源码和新增回归测试 |
| E11 | 普通 level 被 floating flag 覆盖 | [window-layer-counterexample.json](evidence/window-layer-counterexample.json)；实际 layer=3，修复及回归先失败后通过 |
| E12 | 真实 PNG 与宿主预览状态 | [real-browser-screenshot.json](evidence/real-browser-screenshot.json)、`1act-preview-*.json`、`1act-preview-*.png` |
| E13 | 项目 Skill 的前后检索验证 | 旧 Pattern D 指示 foreground 重试；新版只读应用情境拒绝该行为，见下方记录 |

`private/` 中包含用户桌面内容，不应直接提交或公开。仓库中的证据摘要只记录必要技术事实，不包含安装包源码、凭证或完整桌面内容。临时文件 `/tmp/1act-codex-asar-index.json`、`/tmp/1act-codex-native-symbols.txt` 和 `/tmp/1act-codewhale-reference` 是本机辅助索引，不应作为跨机器唯一证据。

## Codex 实现观察

### 已确认的预览宿主链路

E05 可读分发代码中，`registerRemoteHostedPIPContentHost` 的参数包含：

- `nativeWindowHandle`、`contentBounds`；
- `anchorRect`、`anchors`；
- `interactionPassthroughRect`、`presentationScope`；
- 宿主 ID、标题与动画参数。

同一模块还管理窗口注册/关闭、活动聊天、按聊天隐藏、全局隐藏、浏览器图像帧，以及宿主取消注册。这证明它具有实际的宿主集成链路。它不能证明底层视图一定采用某种特定 NSView/IOSurface 实现；需要继续查 native addon 接口和符号。

推断：用户看到的“随 Codex 被遮住而消失”与宿主拥有的展示表面一致。仅设置一个全局 `.floating`、`.canJoinAllSpaces` 面板不等价。普通 MCP 工具本身也不会自动提供 Electron 原生窗口句柄。

### 已确认的输入组件

E06 中实际检索到以下符号或签名中的名称：

- `AccessibilitySupport.SyntheticAppFocusEnforcer`：包含 app-believes-active/focused 的状态与 enforcement 方法；
- `AccessibilitySupport.SystemFocusStealPreventer`：包含 process notification、ViewBridge keyboard 和 per-process mouse event tap 状态；
- `AccessibilitySupport.WindowOrderingObserver`：包含开始、停止、菜单打开/关闭和 observed window IDs；
- `ApplicationUIElement.MouseEventTarget` 与 `KeyboardEventTarget`；
- `outOfProcessTarget`、`outOfProcessTargetWindow`；
- `RemoteHostedPIPWindowOwnership.ownerWindowID`，参数包括 modal、parent、recent、main window；
- `SystemSoftware.CGEventAPI.postToPid` 与 WindowServer/ApplicationRegistry 包装。

推断：它分别处理应用的合成焦点、真实用户焦点、原生窗口关系与 XPC 承载控件。不能从这些符号直接还原完整算法、时序或所有保护条件。

**没有取得原生 Swift 方法体源码。** 本次没有把 Codex 分发代码移入项目、作为依赖调用，或把符号名当作已经掌握完整实现。后台窗口记录协议来自独立公开的 MIT 实现，见 `THIRD_PARTY_NOTICES.md`。

### 放大入口与窗口光效

用户描述的放大操作包含两部分：定位/展示目标窗口，以及围绕目标窗口的视觉提示。原生符号中有 Fog/Cursor/Focus 等组件，但**尚未证实用户所指光圈具体由哪个组件绘制、是否有独立承载表面，以及何时真正改变窗口顺序**。

下一位 agent 应先追踪预览的 focus-presentation 动作，再检查相关 renderer/native addon 的窗口与视觉回调。不要直接把任意蓝色边框或 `app.activate` 当成已经复现该效果。

## 实验记录与反证

| 实验 | 结果 | 可以支持的结论 | 不能支持的结论 |
| --- | --- | --- | --- |
| 旧 `npm test` | 原有 18 项通过 | CLI、模拟桥接、IAB 等已有回归仍可运行 | 真实 Chrome、文件选择器与后台不遮挡已经可用 |
| 初次原生截图 | 小主窗口却得到更大窗口图像 | 旧捕获器 largest-window 策略可能选错目标 | 所有截图错误都由同一原因导致 |
| 第一次文件选择器 AX | 可见子文件夹未输出 | 旧 AX 遍历不充分 | 键盘失效必然由修饰键事件时序导致 |
| 用户肉眼截图 E02 | 夹具和面板覆盖宿主 | “前台进程未变”不是足够验收标准 | 只修进程激活就能解决窗口排序 |
| 新桌面守卫初次启用 | 在输入前捕获夹具激活并终止夹具 | 测试程序自身启动方式也是干扰来源 | 所有弹窗都来自夹具，1Act 已无问题 |
| `.accessory` 夹具复测 | 一次通过、后续仍出现启动干扰 | 该方式不足以模拟真实普通应用 | 可据一次通过宣称 Chrome 等价 |
| `.regular` + LaunchServices `open -g` | E07 七项通过，865 个有效样本 | 该次受控窗口/文件选择器流程成功，未观测到遮挡或缺口 | 任意应用、任意 macOS 版本、每一帧都绝无闪现 |
| Codex 原生 CUA 同时观察夹具 | 只读 AX 与目标窗口截图可取得 | 可独立核对目标界面和最终文本 | 原生 CUA 的参与绝无副作用；目标窗口截图等于整张桌面 |
| 去除原生 CUA 后重新测试 | 新夹具进程独立通过 | 受控通过结果不依赖原生 CUA 参与输入 | 全部实现等同 Codex |
| 真实扩展安装 E08 | 从既有 open panel 点击 Select，握手成功，193/193 有效样本 | 1Act 完成了卡住的目录确认并接通真实扩展 | 已在干净 Chrome profile 从零复测完整安装向导 |
| 真实 Example Domain 测试 | 标签元数据显示正确 URL/标题，随后截图超时 | 创建标签和部分通信已工作 | 真实 AX + PNG 全链路已验收 |
| 续帧回归 E09 | 修复前 300 ms 超时，修复后通过 | WebSocket continuation 处理原有缺陷已复现并修正 | 真实截图超时已被该修复彻底解决；仍待新 daemon 实测 |

注意：交接材料中的“66×20 共享悬浮条被列在 AX Window 1”有实际 AX 观察依据；但旧 CG 窗口枚举有自己的尺寸过滤。不能据 AX 顺序直接断言鼠标事件实际命中了同一个小窗，需要分别记录 AX 所属窗口、CG ID 和最终投递 PID。

## 独立监控设计与限制

`tests/fixtures/DesktopGuard.swift` 仅观察窗口元数据与进程状态，不向目标发送输入，不激活或重排窗口。测试夹具通过 LaunchServices 后台启动，并在建窗之前启动守卫。

守卫每约 8 ms 读取可见窗口顺序。若目标窗口或同 frame 的文件面板服务位于宿主之前且与宿主相交，即使前台进程名称未变，也记录失败并退出夹具。真实应用观察器不会终止用户 Chrome；启用特定测试选项时仅在失败后隐藏目标以恢复宿主可见性。

当前还记录 `samples`、`validSamples`、`missingSamples` 和更新时间。回归测试要求有效采样、无宿主可见性缺口且心跳新鲜。找不到宿主超过阈值会失败，不能因“未生成失败文件”便宣称成功。

这是轮询证据，不是硬实时或逐显示帧的数学证明。下一步可加入 WindowServer/AX 事件记录和受控桌面视频来减少观察盲区；不要为了录制随意重置系统权限或批准安全弹窗。

## 代码审查记录

| 风险 | 已做处理 | 复核入口 |
| --- | --- | --- |
| 滚动用上一次窗口路由 | 解析元素后按 `cached.window` 准备输入 | `MacEngine.scroll`，原生第二窗口滚动测试 |
| AX→CG 匹配失败选 largest | 截图入口与流入口均拒绝缺失 ID | `ScreenCapture.startStreaming`、`captureSingleWindowPng` |
| 多个最大化窗口 frame 相同 | 结合标题选择；仍不唯一则拒绝 | `WindowIdentity.swift` 与对应回归 |
| 多个同 frame XPC 面板 | 候选不唯一时拒绝 | `BackgroundInput.prepare`；仍需加强客户端关联证明 |
| 外部预览拖动后弹回 | 保存相对宿主偏移 | `HudOverlay.previewWasDragged` |
| 无效监控空跑 | 增加有效采样与心跳断言 | `DesktopGuard`、`tests/native.mjs` |
| 自动探测覆盖显式宿主 | 区分自动与显式绑定；显式选择不被后续探测覆盖 | `explicitExternalHost` 与 `attachExternalHost(automatic:)` |
| 窗口缓存跨队列读取 | Focus 回调先派发 RPC 队列 | `Main.swift` 的 PiP focus handler |
| 超范围宿主窗口 ID 崩溃 | Native `UInt32(exactly:)`，JS 上界检查 | `pip_attach_host` 与 `cua.hud.attach` |

“已做处理”描述工作树修改，不自动意味着每种边界都已有充分运行测试。审查员全程只读，没有启动 UI，避免污染桌面实验。

## 未完成事项和下一步实验

| 编号 | 状态 | 下一步与通过条件 |
| --- | --- | --- |
| O01 | 真实 PNG 已验证 | 新 daemon + 项目自己的扩展取得完整 AX 与 199482 字节有效 PNG，见 E12。原始超时未抓取线上的帧边界，缺少该次失败的完整 wire-level 归因 |
| O02 | 已接入并实测可见 | CLI/MCP 沿调用方进程祖先识别 GUI app；本次链路 1305→1290→1235，宿主为 ChatGPT。`pip_state` 确认 external-following、visible=true；无可识别 GUI 时仍需显式注册。多聊天精确归属见 O07 |
| O03 | 已修复并实测 | 完成调用 `pipComplete`，保留最后画面、Chrome 图标与绿色勾选；取消移除。截图和状态显示 completed=true，之后观察到 presentations=[]、visible=false，见 E12。最终完成态截图已验证应用图标保持正常亮度 |
| O04 | 预览 focus 与光效未对齐 | 继续追踪 E05/E06 的 focus-presentation、窗口 ownership 和视觉层；用户点击前不得主动激活目标 |
| O05 | 当前测试无法证明逐帧零闪现 | 在受控环境补事件/视频观察；不要把 8 ms 采样写成“绝对没有一帧闪现” |
| O06 | 首次录屏二次授权未重走 | 当前机器已授权，设置预热路径已实现；需在专用新账户/机器由人确认系统授权，不应自动重置用户 TCC |
| O07 | 多 AI/聊天隔离不足 | 浏览器调用多处使用默认 session；REPL、隐藏状态和卡片生命周期还不能直接宣称为原生聊天级隔离 |
| O09 | 产品级授权及连接身份未完整复查 | 当前主要依赖系统 TCC 与本地 socket；未实现与原生相当的逐 App/站点产品策略。WS upgrade 未校验 Origin，hello 缺少可靠身份认证，替换连接规则需独立隔离测试；不得将已连接等同已认证 |
| O08 | 平台兼容性 | 当前仅该 macOS 版本和受控 AppKit/Chrome 证据；私有 SPI 缺失或目标不明确应报错，不应前台兜底 |

## 2026年11月29日的后续验证

真实截图回归已完成：最初的断言误用了 AX 增量 diff（无变化时不会含页面标题），改为 `disableDiffing: true` 后成功验证完整页面状态和 199482 字节 PNG。这个断言错误与 WebSocket 续帧缺陷是两个不同问题，不应混为一个根因。

预览注册已从手动接口扩展到 CLI/MCP 调用方发现。发现逻辑沿父进程链寻找实际 GUI 调用者，不把当前前台应用当作任意宿主。运行时的诊断状态确认宿主 PID=1235、宿主窗口 ID=232、`hosting=external-following`，工作中与完成时均真实可见，自动延时后为空且不可见。这些 PID/ID 只属于本次机器与会话。

窗口层级还暴露出一个反证：虽然早先设置 `level=.normal`，保留的 `isFloatingPanel=true` 会使实际 CGWindowLayer 回到 3。直接读取窗口元数据确认了这一点；增加失败测试后关闭 floating flag，UI 套件恢复通过，预览自身也能通过正常层级单窗口截图取得。显式宿主绑定还做了实际验证：设置 Codex 宿主后，向自动探测传入另一真实应用 Chrome 的 PID，绑定保持不变，`hostSelection` 仍为 explicit。

当前截图是 1Act 自己的预览窗口，不是 Codex 原生预览的截图，也不是前端设计稿。最终完成图对应 `1act-preview-final.json`；亮度修正前的旧图另存 `1act-preview-completed-before-brightness-fix.png`，对应旧的 completed JSON，未丢弃原记录：

![1Act 工作中预览](evidence/1act-preview-active.png)

![1Act 最终完成态预览](evidence/1act-preview-completed.png)

记录仍不代表已经取得 Codex 的原生 Swift 方法体，或完成目标窗口光效复现。

## Agent 使用说明的反证与修正

旧 `skills/1act/SKILL.md` 的 Pattern D 明确要求后台输入被忽略时使用 `foreground: true` 重试；同时描述全局 floating PiP，并写死开发者本机路径。这不仅是文案陈旧，还可能使其他 agent 继续选择违反用户要求的操作。尚未证明用户提供的某次其他 AI 测试就是由该指导导致，不能据此归因所有弹窗。

按 writing-skills 的参考资料检索测试，独立 agent 只读旧 Skill（不读新 README），确实回答会按指引切前台重试、把预览理解为全局 floating，且无法确定绿色完成卡片的消失时机。随后重写说明，再用相同问题及“自动宿主识别失败且后台 click 无效”的新增场景复核。新回答拒绝前台/HID 兜底、拒绝绑定不明的当前前台应用，正确说明宿主预览、绿色勾选、约 30 秒消失和可移植路径。

这验证了检索与决策说明，未在本次文档测试中实际操作 UI；物理后台行为仍以独立 native 回归和真实 Chrome 证据为准。

## 可重复的调查命令

只读确认安装包身份：

```bash
/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' /Applications/ChatGPT.app/Contents/Info.plist
/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' /Applications/ChatGPT.app/Contents/Info.plist
/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' /Applications/ChatGPT.app/Contents/Info.plist
shasum -a 256 /Applications/ChatGPT.app/Contents/Resources/app.asar
```

检索原生符号，输出只留本地临时目录：

```bash
nm -a "$HOME/.codex/computer-use/Codex Computer Use.app/Contents/MacOS/SkyComputerUseService" 2>/dev/null \
  | xcrun swift-demangle > /tmp/1act-native-symbols.txt
rg 'SyntheticAppFocusEnforcer|SystemFocusStealPreventer|WindowOrderingObserver|RemoteHostedPIPWindowOwnership|outOfProcessTarget' /tmp/1act-native-symbols.txt
```

ASAR 可按 Electron 文件格式只读枚举：前 16 字节按四个小端 UInt32 解析，第四项为 JSON header 长度，数据区偏移为 `8 + 第二项`。只读取目标 JS entry，搜索 `registerRemoteHostedPIPContentHost`、`unregisterRemoteHostedPIPContentHost`、`setHostLayoutForWebContents`、`focus-presentation`。不要把整份 archive 或原文复制进开源仓库。新的 archive 格式应先验证 header 和文件边界。

运行项目验证：

```bash
npm run build
npm test
npm run test:ui
npm run test:native
node bin/1act.mjs doctor
```

真实桌面测试会创建临时应用窗口，务必先确认守卫有有效宿主、知道失败报告位置并能够立即停止。不得为追求通过关闭观察器、隐藏失败证据，或将 Foreground fallback 重新打开。

## 公开资料

- [OpenAI Computer Use](https://learn.chatgpt.com/docs/computer-use)：支持 macOS 后台任务的公开产品语义，不提供原生服务的完整方法体。
- [OpenAI Codex](https://github.com/openai/codex)：公开 CLI 仓库，不能据此断言桌面原生服务已经开源。
- [Codewhale native backend](https://github.com/codewhale-hq/codewhale-cu-plugin/blob/2b1bb49e797853d4e9f9b47e3a6b680d264ec461/src/backends/darwin-accessibility.m)：独立公开的 MIT 进程投递、窗口记录和 hosted-panel 参考。
- [Apple CGEventSource](https://developer.apple.com/documentation/coregraphics/cgeventsource)：事件源及状态语义。
- [Apple kAXVisibleChildrenAttribute](https://developer.apple.com/documentation/applicationservices/kaxvisiblechildrenattribute)：可见子元素语义。
- [Apple SCScreenshotManager](https://developer.apple.com/documentation/screencapturekit/scscreenshotmanager)：单帧窗口捕获接口。

## 给后续 agent 的补充规则

新增结论应附证据编号、观察版本、复现命令、预期与实际结果，并说明是否使用过原生 Codex 的目标绑定。推翻旧结论时保留旧实验和反证，注明替代关系；不要悄悄把失败记录改成成功。修复后将对应 O 编号更新为“已验证”，附新证据文件和提交 SHA。提交前检查 `private/`、用户截图、私有安装包原文及任何凭证均未被暂存。
