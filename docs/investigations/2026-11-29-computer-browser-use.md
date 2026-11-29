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
| E14 | 用户录制的 Codex 操作系统设置视频（2026-11-29 01:09，86 秒） | 用户桌面原文件，仅本机、未入库；抽帧只在 `/tmp` 查看 |
| E15 | ScreenCaptureKit 单窗口录制触发系统紫色共享标志的对照实验 | 见下方“窗口上的紫色小电脑标志”；脚本与截图只在 `/tmp`，未入库 |
| E16 | 原生服务第二轮符号检索：SkyPermissions、Appshot、RemoteHostedPIP | 对 E06 同一二进制检索，见下方“原生服务的其他视觉组件” |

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

> 2026-11-29 更正：用户随后确认，之前描述的“设置窗口外的光圈”是记忆偏差，实际看到的是窗口左上角的紫色小电脑标志（E14）。该标志由 macOS 绘制，不是 Codex 的效果，见下一节。上面的旧描述保留为调查历史。

### 窗口上的紫色小电脑标志（已验证：系统行为）

E14 中，Codex 操作系统设置期间，设置窗口的红黄绿按钮位置被一个紫色胶囊（显示器加人形图标）盖住，下方还有一个灰色同款小标签；菜单栏同时出现同样的紫色图标。

E15 对照实验（macOS 26.0.1 build 25A362）：一个与 Codex 无关的最小 Swift 程序用 `SCContentFilter(desktopIndependentWindow:)` 对系统设置主窗口开启 `SCStream`，持续 4 秒，收到 178 帧；在开流前、开流中和停止后各截一次全屏。

| 时刻 | 窗口左上角 | 菜单栏 |
| --- | --- | --- |
| 开流前 | 正常红黄绿按钮 | 无紫色图标 |
| 开流中 | 紫色胶囊加灰色小标签，与 E14 一致 | 紫色图标出现 |
| 停止后 | 恢复红黄绿按钮 | 紫色图标消失 |

结论（置信度高）：该标志是 macOS 对“窗口正在被 ScreenCaptureKit 录制”的系统提示。Codex 持续录制目标窗口以生成实时缩略图，因此触发。1Act 的预览同样使用单窗口 `SCStream`，录制期间会自动出现该标志，不需要也不应该自行绘制。单帧 `SCScreenshotManager` 截图是否也会短暂触发，本次未单独测量。

E14 还能看到：缩略图卡片嵌在 Codex 聊天内容中，任务结束后显示应用图标加绿色勾选；录屏中段系统设置成为前台应用，但不能从视频判断这是用户点击、Focus 动作还是 Codex 主动激活，不应据此推断 Codex 的激活策略。录屏中出现的桌宠与本调查无关。

### 原生服务的其他视觉组件（E16，仅符号证据）

对 E06 同一二进制（SHA256 `4e7ccc89…a6a5427`，`CFBundleShortVersionString=26.1119.1002056`）补充检索 `SkyPermissions`、`Appshot`、`RemoteHostedPIP`。只有类型、属性和字符串名，没有方法体；以下为推断，置信度中等。

- `SkyPermissions.SystemSettingsAccessoryTransitionOverlayReplicantWindow`：权限引导时，用系统设置窗口截图做的“复制品”窗口，带 `strokeLayer`、key/ambient/destination 三层阴影与遮罩、模糊交叉淡入（`maxBlurRadius`）。随后显示 `SystemSettingsAccessoryWindow`、`ArrowWindow` 与 `DraggableApplicationView`，引导用户把 App 拖进隐私列表。这是权限流程，和日常 Computer Use 无关。
- `Appshot.AppshotCaptureTransition`：从 + 菜单附加窗口截图或同时按两个 Command 键时，用覆盖窗口播放快门、阴影和弹簧“飞入聊天”动画，带 `Appshot.wav`。
- `RemoteHostedPIPContentProducer` 有 `contextID`、`rootLayer`、`createFence`/`setFence`：推断预览是跨进程共享的 Core Animation 图层，由 Codex 窗口按 context ID 嵌入显示，画面来自 `RemoteHostedPIPWindowRenderer` 的窗口录制与单独光标录制。这解释了预览随 Codex 被遮挡的行为，但具体托管 API 未从符号直接确认。

复现命令：

```bash
nm -a "$HOME/.codex/computer-use/Codex Computer Use.app/Contents/MacOS/SkyComputerUseService" 2>/dev/null \
  | xcrun swift-demangle > /tmp/1act-native-symbols.txt
rg 'SkyPermissions\.SystemSettings|Appshot\.|RemoteHostedPIPContentProducer' /tmp/1act-native-symbols.txt
```

### 1Act 权限引导（独立实现，工作树未提交）

`native/mac/Sources/SystemSettingsGuide.swift` 只在首页向导点「去授权」时运行：向导卡片截图以弹簧、模糊交叉淡入和描边光圈飞到系统设置窗口，淡出露出真窗口，再在窗口右侧贴一个可拖动 1Act 的小窗；授权完成、窗口关闭或向导关闭时消失。预览命令：`open -n -g --env ONEACT_GUIDE_TIME_SCALE=4 --env ONEACT_GUIDE_LOG=1 native/mac/1Act.app --args --socket <隔离 socket> --no-hud --preview-settings-guide accessibility`。

实测中修过的两个对齐错误（反证保留）：

1. 系统设置已停在别的页面时，打开隐私页后窗口会再次调整；旧逻辑 140 ms 内两次读到相同外框就开始，落点用的是旧尺寸。现改为打开后至少等 0.45 秒且外框连续约 0.4 秒不变，过渡期间每 40 ms 重读外框。
2. macOS 26 上对系统设置的单窗口 `SCScreenshotManager` 截图，是整窗按比例缩小后放在透明边框里（不透明区宽高比 1.156，窗口 1.157）。先误判为“窗口有透明外边距”并把落点往里缩，结果落点变小、小窗压住窗口；现改为裁到不透明区后铺满完整外框。

结果（2026-11-29，系统设置外框 CG `[160,140,723,625]`）：落点 Cocoa `[160,191,723,625]` 与窗口一致，淡出无重影；小窗 `[895,624,250,128]`，位于窗口右边外 12 pt。窗口右侧放不下时改放左侧，仍放不下则放在窗口内侧右边缘。截帧只在 `/tmp`，未入库。未验证：把 1Act 实际拖入隐私列表（会改动 TCC）、未授予录屏时的落点外观、多显示器。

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
| O04 | 光效部分已关闭；focus 未对齐 | 用户所见紫色标志经 E15 证实为 macOS 录制提示，不需复刻。权限引导复制品与 Appshot 动画见 E16。预览 focus-presentation 与窗口 ownership 仍待追踪；用户点击前不得主动激活目标 |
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

## 2026年11月29日：真实应用实测（1Act CLI，未经 Codex 原生 CUA）

运行时：`node bin/1act.mjs` → Node 守护进程 → 1Act 原生服务（Developer ID 签名、`~/.1act/1Act.app`）。用户全程肉眼观察。

### 系统设置（只读）

后台完成：读取 AX → 侧栏滚动 → 点击 Keyboard → 点击 Input Sources「Edit…」打开 sheet → 读到 ABC、拼音–简体、搜狗拼音 → 点击 Done 关闭 → 单窗口截图。`tests/fixtures/DesktopGuard.swift` 独立守卫 8481 个有效样本、0 缺失、无覆盖宿主报告；用户确认目标未到前台，缩放等预览交互正常。截图左上角的紫色胶囊和灰色小标志属于系统录制提示（见 E15），Codex 缩略图中同样有灰色小标志，用户决定保持现状。

反证：本轮自写的“前台应用记录器”使用命令行进程内的 `NSWorkspace.frontmostApplication`，后来在 Chrome 实测中漏记了 Chrome 已成为前台应用（截图菜单栏为 Chrome）。因此该记录器在系统设置测试中的“前台始终为 T3 Code”不作为证据；已改为直接读取 `CGWindowListCopyWindowInfo` 最上层普通窗口的所有者。

### Chrome 扩展：移除后从零安装

| 步骤 | 结果 |
| --- | --- |
| `open -g -a "Google Chrome" chrome://extensions` | **Chrome 到了前台**（用户观察）。这是 shell `open`，不是 1Act 输入。不得在提示词或流程中用 `open` 打开网址 |
| 点击扩展卡片 Remove | 确认框锚定在工具栏图标，弹出时 Chrome 自行成为前台（截图菜单栏为 Chrome）。属于 Chrome 行为；安装流程不需要移除 |
| 点击确认框 Remove | 首次被 1Act 拒绝：“Could not identify the exact background input window”。该确认框在 AX 中是独立窗口，但没有对应的 WindowServer 窗口。已改为：精确匹配失败时，路由到同进程唯一完整包含它的可见窗口；不唯一仍拒绝。最终由用户手动移除 |
| 后台点击 Load unpacked → super+shift+g → 粘贴 `.app` 内扩展目录 → Return → Select | 全部后台完成；窗口层级记录最上层始终是 T3 Code 或 1Act 预览；`doctor` 显示 CONNECTED，新 ID `gglfeodpdlmgnjldnbccgbmakmpkmacf` |
| 后台点击地址栏、粘贴 `chrome://extensions`、Return | 导航成功，最上层窗口未变 |

同轮修复（工作树，未提交）：
- `doctor` 只认开发目录，从 `.app` 加载的扩展被误报 NOT INSTALLED；现同时接受 `~/.1act/1Act.app/Contents/Resources/extension`。
- 构建生成 `~/.1act/bin/1act`；向导 AI 安装提示词改为使用该绝对路径、先检查是否已连接、用地址栏导航而非 `open`、写明文件选择框步骤、禁止删除已有扩展。
- 预览完成状态：守护进程重启后首个 `turn_ended` 因“未连接即返回”被静默丢弃，预览一直不消失。现改为连接已运行的原生服务后再发送（不为此启动服务）；另加兜底，app 预览 45 秒无新操作自动打勾；打勾后约 6 秒消失（原 30 秒）。可用 `ONEACT_PIP_IDLE_COMPLETE_SECONDS`、`ONEACT_PIP_COMPLETION_LINGER_SECONDS` 调整。

待独立复核：用新提示词由另一个 AI 从零执行完整安装；Chrome 未运行时的启动行为；扩展守护进程重启后约 24 秒才经 keepalive 闹钟重连；中文界面 Chrome 的控件名称。

### 依据 Codex CUA 对比结果的修改（2026-11-29，工作树未提交）

Codex 在 `test-results/cua-compare/` 的两阶段记录显示：两边都以 AX 结构化文本操作，未用截图定位。差异：Codex CUA 输出控件的 `AXIdentifier`（如 `OKButton`、`CancelButton`、`PathTextField`），并在文件选择框打开时只返回该 sheet；1Act 当时不输出 identifier，并把 sheet 与整棵 Chrome 页面树一起返回。同次记录中 Codex CUA 跳转 `/tmp` 未生效，1Act 生效（各一次样本）。

修改：
- AX 每行追加 `id="…"`（跳过 AppKit 自动生成的 `_NS:` 前缀，长度 ≤ 60）。
- 首个窗口存在 sheet/dialog 时，只输出最内层的模态内容，并标注 `(modal: …)`；无模态时保持原有多窗口输出（原生回归依赖第二窗口滚动）。
- 浏览器调用在扩展未连接、但 Chrome 配置显示已安装并启用时，最多等待 35 秒重连（`ONEACT_EXT_RECONNECT_GRACE_MS`）；未安装仍立即失败。

验证：Chrome 文件选择框打开时输出约 90 行，首行 `sheet "open" id="open-panel"`，按 `id="CancelButton"` 定位点击后关闭；窗口层级记录最上层始终为 T3 Code 或 1Act 预览。单元测试 6/6 通过。**等待重连的路径未被实际触发**：本次扩展在守护进程重启后立即重连，`listTabs` 在未连接时也不调用扩展。需在扩展已被 Chrome 挂起（守护进程停止 30 秒以上）后，用 `createBrowserTab` 复测。

## Codex CUA 与 1Act 数据层对比（第二轮，2026-11-29）

范围：针对上一节三项实现的复测（AX 标识符、模态裁剪、Chrome 扩展重连等待），并补齐同一系统文件选择器上的截图比较。没有修改代码或扩展。记录及临时证据位于被 Git 忽略的 `test-results/cua-compare/`。

### 已验证观察

| 项目 | 结论 | 证据 | 置信度 |
|---|---|---|---|
| 文件选择器截图接口 | Codex CUA 的 `getAXStateAndScreenshot` 返回 AX 文本与一张 JPEG 图片；解析工具实际返回的 JPEG 字节头为 2940×896、148125 字节。画面只含文件选择器区域。1Act 单独调用 `c.getScreenshot()`，CLI 返回 PNG 保存路径；该 PNG 为 2940×1844、约 588260 字节，画面含完整 Chrome 窗口与文件选择器。两者都不是 `screencapture` 代替。 | CUA 工具响应（2026-11-29）；`test-results/cua-compare/1act/chooser-monitored.png`；`test-results/cua-compare/raw/1act-chooser-monitored.txt` | 高（格式/尺寸）；中（单窗裁切/可视内容） |
| 系统录制标志/阴影 | 1Act PNG 左上角可见紫色系统录制标志；Codex CUA 的文件选择器图片范围未显示该标志。1Act 图外沿为黑色区域，无法仅据此区分透明画布、裁切和阴影；是否有窗口阴影未验证。 | 同上图片及本轮 CUA 图片工具响应 | 中（标志）；未验证（阴影） |
| 截图是否自动附带 | CUA 在 `getAXStateAndScreenshot` 一次调用中同时返回状态和图片；本轮一次调用即附图。1Act 的 `getScreenshot()` 是单独调用并输出保存路径。 | CUA 工具响应；1Act CLI 回显 `[Image emitted: … .png]` | 高 |
| AX 控件数量、索引和 ID | Codex CUA 原始文件 2501 字符、68 行、67 个带 0–66 序号的树节点；`ID:` 只出现在 sheet/header（`open-panel`）和特定元素（如 `ColumnView`、`CancelButton`），不是每行都有标识符字段。1Act 原文 5500 字符、91 行；采用 `[n]` 索引格式但不像 Codex 用 `0 …` 为所有节点编号，12 个 `id="…"` 字段，包括自动排除 `_NS:` 后的 identifier。数量按简单文本序号统计，非语义节点数。 | `test-results/cua-compare/raw/codex-cua-chooser.txt`；`test-results/cua-compare/raw/1act-chooser-monitored.txt` | 高（字符/行/编号形式）；中（控件数定义） |
| AX 模态边界 | Codex CUA 输出文件选择器 sheet（含 Chrome 菜单栏文字 `Chrome`），没有 underlying Chrome 网页树。1Act 以 `sheet … (modal: only this is shown; …)` 开头，只返回最内层 chooser；按文本统计此 AX 为 12 个 identifier。 | 同上 AX 原文 | 高 |
| ID 一致性 | 两边都能识别 `open-panel`、`CancelButton`、`OKButton`。1Act 的 Go To sheet 为 `GoToWindow`，文本框为 `PathTextField`；Codex 第一次 Go To 观察也返回这些 AppKit identifier。名称一致。Codex CUA 不会在每一行都写 `id="…"`；它只显示部分 ID。 | 本轮 1Act AX 原文；上一轮 Codex CUA 工具对话记录；`test-results/cua-compare/raw/1act-goto-monitored.txt` | 中（跨轮 Codex 比较） |
| Go To 小窗模态裁剪 | 1Act Cmd+Shift+G 后仅返回 `GoToWindow` modal，14 行/731 字符，包含 `PathTextField`，不含 chooser/Chrome 页面树。跳转 `/tmp` 后 `Where: value="tmp"`，再按 ID 对应的当前 AX 序号点击 Cancel，选择框关闭。 | `test-results/cua-compare/raw/1act-goto-monitored.txt`、`1act-after-goto-monitored.txt`、`1act-chooser-monitored.txt` | 高 |
| 前台行为 | 1Act 日志只记录 `1Act`（pid 3738）；没有 Google Chrome。Codex 日志多次出现 `Google Chrome`（pid 935），因此本轮 Codex CUA 确实切到前台。采样记录中 Chrome 分别于 02:21:13、02:21:34、02:21:39 出现；和具体工具调用的精确对应未由 20ms 日志直接提供，不能判定是哪次截图或读取触发。按仓库规则将此记为前台侵入，停止了后续 UI 测试。 | `test-results/cua-compare/1act/frontlog2.log`；`test-results/cua-compare/codex-cua/frontlog2.log` | 高（出现 Chrome）；低（逐动作归因） |
| 预览/光标动画 | 本轮前台日志只记录所有者变化，不记录动画；无法证实或排除光标动画。图像中 1Act 的紫色标志可见，是否由本次单帧截图启动录制而来需独立对照。 | 前台日志和 1Act 截图 | 未验证 |
| 扩展重连宽限 | 本轮因 Codex 前台侵入而按仓库规则停止；未运行 `1act stop`、40 秒等待或 `createBrowserTab`，因此扩展是否在 35 秒内重连、成功/失败与耗时均未验证。 | Codex 前台日志；无重连测试日志 | 未验证 |

### 原始文本摘录

**Codex CUA：**

```text
Window: "Open", App: Google Chrome.
0 sheet Description: open, ID: open-panel, Secondary Actions: Raise
1 split group
2 scroll area Secondary Actions: Scroll Up, Scroll Down
3 outline sidebar
4 row (selectable) Description: clock, Value: Recents
...
31 browser Description: column view, ID: ColumnView
...
50 pop-up button Where:, Value: extension, ID: where popup
51 search text field Search
...
54 button Cancel, ID: CancelButton
55 button Select, ID: OKButton
56 menu bar
57 Chrome
...
66 Help
```

**1Act：**

```text
App: Google Chrome (com.google.Chrome) [pid=935]
Window 1: "Extensions - Google Chrome – <Chrome 用户>" [0, 258, 1470, 922] (main)
  sheet "open" id="open-panel" (modal: only this is shown; the window behind it is blocked until it closes)
        outline "sidebar"
          [1] row [actions: ShowDefaultUI, ShowAlternateUI]
...
      [75] popUpButton "Where:" value="extension" id="where popup" [actions: ShowMenu]
...
      [79] button "Cancel" id="CancelButton"
      [80] button "Select" id="OKButton"
```

一方在顶层 sheet 行提供 `ID:`，另一方以 `id="…"` 后缀出现在各相关 AX 行；两种序号都可用于按索引输入，但 identifier 字段便于跨语言名称稳定定位。模态裁剪后，1Act AX 字符量仍比 Codex 多约一倍，主要因为它为 chooser 列表项逐行输出 role、状态和 actions；Codex 本轮 CUA 树较稀疏，许多列视图滚动区域只作为容器出现。此差异可能影响模型在定位文件/路径细节时可用信息，但本次只验证了目录跳转与 Cancel，不能推断所有复杂文件选择任务的判断质量。

### 运行时分工与操作记录

- **1Act**：`doctor`、Chrome 地址栏导航、Load unpacked、AX/screenshot、Cmd+Shift+G、`/tmp` 跳转、按 `id="CancelButton"` 解析到当次序号并取消，均由 `~/.1act/bin/1act` 执行。最后运行 `turn-ended`。无扩展修改。
- **Codex CUA**：读取 Chrome、打开 Load unpacked、`getAXStateAndScreenshot`、单独 `getScreenshot`、Cmd+Shift+G、回车跳转和 Cancel，均由内置 `mcp__cua_repl` 执行。无扩展修改。
- 两阶段串行；没有同时调用两个 UI 运行时。没有使用 shell `open`。
- 当前不可继续做 UI 操作，除非另行复测；Codex CUA 日志已记录 Chrome 前台侵入。

### 第二轮运行时调用记录与中止边界

Codex CUA 阶段：开始监控后读取 Chrome（工具返回约 0.28 秒）；打开文件面板并取得完整 AX（与截图同一调用，约 1.45 秒）；另行调用 `getScreenshot()`（约 0.12 秒）；Cmd+Shift+G（约 0.66 秒）；Return（约 0.96 秒）；Cancel（约 0.75 秒）。每个 UI 动作/观察均由 Codex CUA 执行。`frontlog2` 记录 Chrome 前台发生在 02:21:13、02:21:34、02:21:39，分别落在打开面板和后续截图/Go To 操作附近；轮询时间戳只能定位到这些步骤区间，不能唯一判定是哪一条 API 调用导致。随后立刻停止继续 UI 测试。

1Act 阶段：先前台记录器启动命令一次未保持运行（空日志），没有将那次操作作为监控证据；重新启动为可控进程会话后重做。1Act 单独截图调用约 0.38 秒；打开 chooser + AX + 图像约 1.30 秒；Cmd+Shift+G AX 约 0.66 秒；Return 跳转约 0.96 秒；Cancel + AX 约 0.75 秒；最后 `turn-ended` 成功。按 `id="CancelButton"` 找到当前编号 75 并点击。监控文件只记录了 1Act PID 3738，未记录 Chrome。

因 Codex CUA 阶段观察到 Google Chrome 前台，依据仓库规则，不再执行用户要求的 `1act stop` / 40 秒挂起 / `createBrowserTab` 扩展重连实验；该项状态是**未验证**，而非失败或通过。

### 预览单击把 Chrome 提到前面（2026-11-29 第二轮对比期间，用户发现）

现象：Codex 第二轮测试中，带文件选择框的 Chrome 窗口出现在 ChatGPT/Codex 窗口之上（用户截图）。`test-results/cua-compare/codex-cua/frontlog2.log` 记录 02:21:13、02:21:34、02:21:39 三次最上层窗口变为 Google Chrome，每次随后回到 ChatGPT；`1act/frontlog2.log` 未记录 Chrome。

1Act 中唯一会提升其他应用窗口的路径是预览卡片的 Focus（`MacEngine.focusPresentation`：AXRaise + activate）。原设计单击前排卡片即触发 Focus。1Act 预览是跟随宿主的外部浮窗，默认位于宿主右下角，常与宿主输入框/发送按钮重叠（此前截图可见覆盖 T3 Code 右侧输入框），用户在宿主内的点击容易落在预览上，从而在任务中途把目标窗口提到前面。Codex 的预览嵌在聊天内容中，不与输入框重叠。

修改：单击前排卡片不再触发 Focus，只有悬停后的 Focus 按钮才会显示目标窗口；点击后排卡片仍为提到前排。已编译安装，需重启 1Act 原生服务生效。该归因基于代码路径与时间对应，当时未记录 `pip_focus` 事件，置信度中等；修复后应在同样场景复测。后续可考虑把默认位置避开宿主底部输入区。

### 第二轮之后的修改与归因更正（2026-11-29，工作树未提交）

归因更正：第二轮报告显示 Chrome 三次到达最上层（02:21:13/34/39）都在 Codex CUA 阶段；1Act 阶段 02:20:35 左右 `turn-ended`，按新逻辑预览约 6 秒后消失，Codex 阶段开始（02:20:56）时屏幕上应已无 1Act 预览。因此上一节“预览单击把 Chrome 提到前面”对这次事件的归因证据不足；更可能由 Codex CUA 阶段自身引起，未逐动作确认。单击预览不再 Focus 的修改作为防误触改进保留。

AX 降噪（对应第二轮“1Act 字符量约为 Codex 两倍”）：
- `focused` 只标记应用当前唯一的焦点元素（`kAXFocusedUIElementAttribute` + `CFEqual`）。此前直接读取每个元素的 `AXFocused`，列表单元格在列表获得焦点时普遍为 true；系统设置同类页面中 `focused` 标记从 44 个降为 1 个。
- 无文本、未聚焦、未选中的 `cell` 不再输出；无文本的 `row` 用首个后代文本作为标签（如 `row "Sound"`）。
- 动作列表去掉 `ShowDefaultUI`、`ShowAlternateUI`、`ScrollToVisible`。系统设置侧栏页面输出由 166 行/9400 字符变为 72 行/4770 字符（页面不同：旧记录为辅助功能页、新为键盘页，只作量级参考）。

截图范围（对应第二轮“Codex 只返回文件选择器区域”）：存在 sheet/dialog 时，`getScreenshot` 裁切到模态区域，结果含 `screenshotScope: "modal"`。两个反证：
1. 裁切起初用宽、高各自的比例映射，得到 2622×606 且缺少底部按钮。原因是 Chrome 窗口超出屏幕底部（AX `[0,258,1470,922]`，屏幕高 956），离屏部分在截图中为透明，导致高度比例偏小。改为统一比例后，同一文件选择器得到 2622×800，包含 Cancel/Select，不含背后页面。
2. 模态区域另取自身与子元素 frame 的并集，以防 XPC 承载面板报告的 frame 偏小；本次 sheet 的 AX frame `[0,495,1470,448]` 本身已正确，该并集未改变结果。

仍为 PNG（Codex 为 JPEG，148125 字节；1Act 裁切后约 279 KB）；紫色录制标志未处理（用户决定保持现状）。每次检查中最上层窗口均为 T3 Code 或 1Act 预览。单元测试 6/6 通过；原生回归与 UI 测试本轮未重跑。

## 1Act 第三轮复测（对照 Codex 第二轮数据）

本轮因目标不可见而在步骤 1 停止，未与 Codex CUA 对比或执行扩展重连步骤。版本信息（只读）为分支 `cua-parity-round2`、提交 `cccb4f6`。

1Act 首次 `click(5)` 因未先获取本轮新 AX 被拒绝，未发送输入。随后新鲜 AX 返回 Chrome “no visible windows — app may be minimized or have no open window”；紧接着 `getScreenshot()` 返回 `Screenshot unavailable … Check macOS Screen Recording permission`，没有截图文件路径。依据后台操作规则，没有尝试前台激活、shell `open` 或其他运行时。因而第三轮未验证 AX 降噪、模态截图裁切、预览完成态或扩展重连。

前台监控 `test-results/cua-compare/round3/frontlog2.log` 记录 ChatGPT PID 1235 和 1Act PID 11286，没有 Google Chrome 记录；这只能说明日志文件没有采到 Chrome，不能证明测试期外的窗口状态。具体尝试、失败输出及证据路径见 `test-results/cua-compare/round3/summary.md`。置信度：工具错误与监控原文高；关于模态截图和扩展重连的状态未验证。

### 1239622 复测重试（第三轮步骤 1）

用户表示 Chrome 已恢复为后台可见窗口，但提交 `1239622` 的 1Act 新鲜 AX 实际报告 Chrome 的唯一窗口仍为 minimized，并明确拒绝自行恢复（恢复会把窗口带到前台）；其截图接口也明确报 “all 1 window(s) … are minimized”。因此没有点击或粘贴，未完成第三轮步骤 1，后续流程与扩展重连测试未运行。

前台监控在本次短观察期间只记录 ChatGPT PID 1235 和 1Act PID 14317，没有 Google Chrome。证据：`test-results/cua-compare/round3-1239622/step1-before.txt`、`frontlog2.log`。结论置信度高：被测运行时在本次查询时看到 Chrome 窗口处于最小化；截图缺失由最小化状态触发。其余改动效果均未验证。未使用 Codex CUA、未用 shell `open`、未改扩展或点击任何文件选择器按钮。

### ff5066c 第三轮重试：测试窗口未出现在 AX 树

只使用 1Act；监控先行启动。AX 返回的编号树只有 Gemini 窗口（Window 1）。同一运行时的只读 inventory 显示两个 Chrome 窗口：一个标题为空的候选测试窗口（WindowServer ID 1755），另一个为 Gemini（ID 1750）。由于用户要求只操作测试窗口编号，而 AX 并未提供该候选窗口的独立编号段，本轮没有任何 Chrome 点击、输入或截图。监控日志只有 ChatGPT 与 1Act，没有 Chrome。没有改动扩展。

结论：提交 ff5066c 可以读取最小化 Gemini 的 AX，并在返回中说明最小化限制；但本轮没有证据验证该版本对测试窗口的操作能力，因为该窗口未出现在编号 AX 树中。截图、文件选择框、取消和扩展重连均未验证。证据在 `test-results/cua-compare/round3-ff5066c/summary.md`、`inventory.txt`、`frontlog2.log`。置信度高（工具返回与 inventory 所列窗口）；未验证（测试窗口的 AX 内容/可操作性）。

### 最小化窗口（2026-11-29）

用户反馈：目标应用只有最小化窗口时，1Act 只报告“没有可见窗口”，截图报错误导为录屏权限问题，无法继续；而 Codex CUA 会把窗口恢复出来并随即退到后台，只出现一次从 Dock 弹出的动画。

过程与反证：
1. 先实现“不恢复窗口”的辅助功能操作（提交 `ff5066c`）：最小化的 Chrome 窗口仍可读取约 646 个 AX 节点，可用 AXPress、设值、AXConfirm 操作，但不能截图。该路径保留为恢复失败时的后备，未实测点击。
2. 实验：对最小化的 Chrome 窗口设置 `AXMinimized=false`。第一次每 100 ms 采样，前台与最上层窗口始终是 T3 Code，截图也显示 Chrome 在后面；第二次在 1Act 内执行时，`frontlog2` 记录 Chrome 成为最上层并停留（前台应用仍为 T3 Code）。结论：恢复后窗口顺序不稳定，不能假设它停在后面。
3. 修复：恢复完成后，对恢复前的前台应用（不是目标、也不是 1Act）的窗口自下而上执行 AXRaise。复测：`frontlog2` 记录 Chrome 在最上层约 0.54 秒（Dock 弹出动画期间），随后回到 T3 Code；前台应用全程未变；截图正常（906.5 KB 整窗 PNG）。AX 输出首行附注 `(restored a minimized window from the Dock in the background; …)`；若目标成为前台应用，附注改为要求报告前台侵入。

边界：这是对用户正在使用的前台应用窗口执行 AXRaise，不激活目标应用；Dock 动画期间约半秒的可见闪现与 Codex 的表现一致，但不是零干扰。多显示器、全屏 Space、前台应用无 AX 窗口时未验证。

## 1Act 第三轮复测（测试新标签页，2026-11-29）

运行时：1Act CLI；当前工作树 `ee4252a`。用户要求先从 Chrome 工具栏新建标签页，随后只在新标签页里测试，测完关闭测试标签。此前窗口清单显示 Chrome 有 Gemini 与测试候选窗口；本轮首次 1Act AX 实际返回 Gemini 窗口且未标记 minimized。1Act 只点击该窗口的 New tab 工具栏按钮，没有操作页面内容，再把新标签导航到 `chrome://extensions`。本轮没有证据证明是 1Act 恢复了窗口；frontlog 全程没有 Google Chrome 记录。

在新标签页中，AX 确认 Developer mode 开启；Load unpacked 后 AX 仅返回带 `(modal: only this is shown…)` 的文件选择器，Cmd+Shift+G 后仅返回 `GoToWindow`。输入 `/tmp` 后 `Where: tmp`；使用最新 AX 解析出的 `CancelButton` 序号 62 关闭选择器。测试标签最后通过其 selected tab 子项的 Close 按钮（新鲜 AX 序号 126）关闭。未点 Select，未更改扩展。

`turn-ended` 返回 completed，但前台日志没有独立展示预览绿勾或消失事件，绿勾/停留时间未验证。扩展重连实验严格等待 40 秒后执行 `createBrowserTab`，0.29 秒内直接失败，原文 `Cannot communicate with the 1Act Chrome Extension (ws://127.0.0.1:18923)`；未创建 tab，无 tab.close 可调用。之后再次 `turn-ended`。

截图、完整 AX 输出与命令返回记录见 `test-results/cua-compare/round3-final/`。文件选择器截图为 PNG 2623×801、297609 bytes，包含底部 Cancel/Select；Go To 截图 825×619、67001 bytes。其余步骤图片尺寸及文件大小列于 `summary.md`。结论置信度高：1Act 能在这次打开的新标签中执行扩展页/模态文件选择器流程并取消；扩展在 stop 后等待 40 秒仍未连接，重连路径此次失败。置信度高：日志无 Chrome；但日志不能说明未被记录的短于采样间隔事件。预览绿勾/时长未验证。

## Browser Use：扩展重连与 X 媒体下载（2026-11-29 夜间）

- 扩展重连：Codex 第三轮测得“stop 后等 40 秒再 createBrowserTab，0.29 秒即报扩展未连接”。原因是 `assertChromeExtensionConnected()` 在 bridge 的等待逻辑之前就同步抛错；`getTab({url})` 也在未连接时静默跳过 Chrome。两处都改为等待已安装扩展重连（≤35 秒）。复测：stop、等 40 秒后 `createBrowserTab("chrome","https://example.com")` 约 4 秒成功；点击链接后页面跳到 IANA（需等待导航完成，见下）。
- 已知问题：点击后立即 `getAXState()` 可能仍是导航前页面，需要等待导航完成后再读；尚未改。
- 新增 `tab.evaluate(expression)`：经 CDP `Runtime.evaluate` 在页面中执行 JS（AX 树不含链接 URL，收集帖子链接需要它）。
- X 媒体技能（`extension/x-media.js`、`extension/x-media-content.js`、`cua.x.resolveMedia/downloadMedia`）：思路沿用商店中 X 视频下载类扩展——在帖子操作栏加下载按钮，通过公开嵌入数据接口 `cdn.syndication.twimg.com/tweet-result`（token 公式取自 MIT 许可的 vercel/react-tweet）取媒体，选最高码率 mp4 / 原图，交给 `chrome.downloads` 保存到 `Downloads/1Act/X/`。扩展新增 `downloads` 权限和 x.com 内容脚本。
- 实测（用户已登录的 Chrome，后台标签打开 `x.com/NASA/media`）：内容脚本给页面上 5 条含视频的帖子都加了按钮；`cua.x.downloadMedia` 下载 `NASA_2125641758432284978.mp4`（10.4 Mbps 变体，2,272,074 字节，Chrome 报告 complete）；在页面上由 1Act 后台点击“Download media (1Act)”按钮，按钮变为 ✓ 并提示已保存。窗口层级记录中 Chrome 始终未到最上层。
- 未验证：文件内容本身（读取 `~/Downloads` 被 macOS 隐私保护拦截，未替用户批准系统提示）；图片/GIF/多媒体帖子；受保护或已删除帖子的报错；TikTok。
- 子代理实测（Gemini 4 Hydrogen，经 delegate_task，只给用户原话和 SKILL.md）：一次成功下载 `NASA_2124940993489162256.mp4`（1920×1080，10.4 Mbps，complete）。它反馈两点困惑：首次 `js` 调用没看到 API 说明（说明每个守护进程会话只打印一次，已被之前的调用用掉）；`resolveMedia` 不打印结果。已加 `1act docs` 命令随时打印 API 说明、SKILL.md 首段提示先运行它；`resolveMedia` 改为打印摘要。窗口层级记录中 Chrome 未到最上层。
- 导航等待：Chrome 标签的 click、Return、back、forward 之后，若 0.7 秒内开始导航则等待加载完成（≤10 秒）。复测：点击 example.com 的 “Learn more” 后立即 `getAXState()`，已是 IANA “Example Domains” 页面。扩展 `getTabMeta` 新增 `status` 字段。


### X 媒体下载覆盖补强（2026-11-29，独立 Node 检查）

此前“图片/GIF/多媒体帖子未验证”的条目已有新证据：[详细记录及开放边界](2026-11-29-x-media.md)。仅用 Node 导入仓库扩展解析器并请求公开 embed 数据，无 Chrome 操作、扩展重载、下载或 Codex CUA。单图、双图、四图、GIF→MP4、混合图/视频、引用 NASA 图像和单视频均解析正确，返回媒体 URL 的单次 HEAD 为 200 且 content-type 匹配；引用媒体新增 `fromQuote`、`sourcePostId` 和文件名 quote 标识。图片格式/编号、受保护/敏感/墓碑/空结果错误，以及照片/GIF 按钮重渲染去重由确定性测试覆盖。

开放项更新：真实受保护账户样例、用户 Chrome 中新按钮行为和最终下载文件解码仍未验证；公开 embed 不区分删除、保护和部分敏感限制，因此只报告可知范围，不声称可下载所有受限帖子。旧 GIF 样例已 tombstone、两个引用样例只有文字等反例保留在 evidence JSON 中。TikTok 不在本次范围。

## TikTok 单视频下载（2026-11-29，独立工作树）

新增 `cua.tiktok.resolveMedia/downloadMedia` 与页面按钮。创作者权限按网页
`author.downloadSetting` 判定：只接受数值 0；若 item 同时提供 downloadSetting，
也必须为 0。未知、禁用、私密、移除及缺少下载版本均拒绝；只取 downloadAddr，
不回退播放地址。文件保存为 `Downloads/1Act/TikTok/`。

1Act CLI/扩展后台页面观察确认两例：官方公开视频的 permission=0 且带凭据/Referer
GET 返回 200 video/mp4；另一公开视频 permission=3、downloadAddr 为空。尚未安装
该工作树扩展，页面按钮和实际保存仍是待验证项。商店页脚本受 Chrome 限制，未读取
列表；遗留的本次自建商店 tab 需按 ID 定向清理，不能清理整个共享 session。
证据、参考实现、许可及开放项见 [TikTok 调查](2026-11-29-tiktok-media.md)。

## Media registry / reusable pipeline (2026-11-29, offline worktree)

X and TikTok now route through bundled adapters and a mandatory policy pipeline;
`cua.skills.list/describe/run` and fixed MCP discovery tools expose the operations.
The [implementation evidence and open issues](2026-11-29-media-skills.md) preserve
initial test failures and distinguish deterministic verification from live media
validation. Existing X/TikTok live-download and final-file-decoding open items
remain open; this worktree did not reload the shared extension or restart the
production daemon. User adapters and network sniffing are deferred.

## Tab lifecycle / takeover follow-up (isolated implementation)

[Implementation evidence and open-issue ledger](2026-11-29-tab-lifecycle.md) records
persistent per-session tab ownership, user-tab release rules, default/idle cleanup,
manual takeover preview/notification plumbing, function evaluate and background
page-side scrolling. Deterministic and standalone UI checks pass; real Chrome,
notification delivery and lazy-loading acceptance remain open. No live extension or
production service was restarted by this implementation work.
