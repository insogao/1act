import { DEFAULT_EXTENSION_DIR } from "./chrome-extension-bridge.mjs";
const extensionDirectory = DEFAULT_EXTENSION_DIR;

export const TOOL_JS_DESCRIPTION = `Control native macOS apps or browsers by reading or operating UI via a persistent JavaScript REPL (\`cua\` API).

On the first invocation (or after \`js_reset\`), execute one of the entry points below, optionally assigning its result to a variable. The tool result will include API documentation and, when creating/selecting a tab or selecting an app, its initial UI state.

Discover available skills (then use \`cua.skills.describe(name)\` and \`cua.skills.run(name, args)\`):
\`await cua.skills.list();\`

Inventory of available apps, browsers, and tabs:
\`\`\`javascript
await cua.getState();
\`\`\`

Bind a macOS native app by name, bundle ID, or .app path:
\`\`\`javascript
let app = await cua.getApp("Calculator");
\`\`\`

Open a URL in your real Chrome browser (\`"chrome"\`, default via 1Act Chrome Extension) or explicit isolated Chromium (\`"iab"\`):
\`\`\`javascript
let tab = await cua.createBrowserTab("chrome", "https://example.com", { sessionName: "公证" });
\`\`\`
\`sessionName\` is the tab-group label, shown as "✦ 公证 ›": give 2–4 Chinese characters or one short word in the user's language (no emoji). A single tab is not grouped; the group appears once a session has two or more tabs. \`requestUserTakeover\` moves the tab out of the group, next to the user's current tab.
*(Strict fail-closed policy: if \`"chrome"\` fails because the Chrome Extension is not connected, do NOT silently fall back to headless \`"iab"\` — tell the user to load \`${extensionDirectory}\` in \`chrome://extensions\`.)*

Bind an existing tab by ID or exact URL:
\`\`\`javascript
let tab = await cua.getTab("chrome-tab-123", { browser: "chrome" });
let tab = await cua.getTab({ url: "https://example.com/" }, { browser: "chrome" });
\`\`\`

Use \`nodeRepl.write(value)\` for extra text output and \`await nodeRepl.emitImage(bytes)\` for images. The observation APIs above emit automatically unless passed \`{ emit: false }\`.`;

export const TOOL_RESET_DESCRIPTION = `Reset the persistent cua_repl JavaScript session. All JavaScript bindings are discarded and the next \`js\` call initializes a fresh runtime. This does not close open browser tabs or native apps.`;

export const CORE_DOCUMENTATION = `
Dynamic skills: 1act skill new NAME --site HOST, run/test, edit and rerun live with no prompts or restarts. Skills are full-permission Node modules; calling AI host tools own safety decisions. Use cua.skills.list/describe/run; see docs/dynamic-skills.md for lifecycle/version selection, tab.close(), and the complete ctx.browser.userScripts contract and example.
## Computer & Browser Use (\`cua\` API)

- \`cua_repl\` state is persistent across calls (\`let\`/\`const\` bindings survive between calls).
- Batch deterministic actions and the resulting \`getAXState()\` into ONE call to minimize round trips.
- Prefer element-index actions (\`click(42)\`, \`setValue(42, "...")\`) over coordinate actions (\`click([x, y])\`) whenever an accessibility element is available.
- \`getAXState()\` returns a token-efficient **diff** from the previous snapshot by default. Pass \`{ disableDiffing: true }\` for a full tree.
- Native input stays in the background. Foreground fallback is disabled; unsupported or ambiguous targets fail before input.
- CLI/MCP discovers its GUI caller for host-bound previews. If no GUI caller can be identified, register a host explicitly: \`await cua.hud.attach({ appId, windowId })\` (IDs from app inventory). External attachment follows the host; true embedded hosting requires a native host integration.
- Native plain-text paste uses routed Unicode input without changing the system clipboard. HTML paste uses and restores the clipboard.
- Do not add manual \`setTimeout\` waits between actions and \`getAXState()\`; the runtime automatically waits for UI settle.

### Action recording
Use \`cua.recording.start({target: tabOrApp, outputDir?})\` then \`cua.recording.stop()\` for a background window MP4, timeline JSON and OpenScreen pointer track. Native targets need a known non-minimized window. Chrome selects the recording tab without focusing its window. Journal scope and limitations: docs/demo-video.md.

### Shared Target API (both \`App\` and \`Tab\`)
\`\`\`typescript
getAXState(options?: { emit?: boolean; disableDiffing?: boolean }): Promise<string>;
getScreenshot(options?: { emit?: boolean }): Promise<Uint8Array>;
getAXStateAndScreenshot(options?: { emit?: boolean; disableDiffing?: boolean }): Promise<{ state: string; screenshot?: Uint8Array }>;
click(target: number | [x, y], options?: { mouseButton?: "left"|"right"|"middle"|"l"|"r"|"m"; clickCount?: number; key?: string; durationMs?: number }): Promise<void>;
drag(from: [x, y], to: [x, y]): Promise<void>;
scroll(target: number | [x, y], direction: "up"|"down"|"left"|"right"|"u"|"d"|"l"|"r", pages?: number): Promise<void>;
setValue(elementIndex: number, value: string): Promise<void>;
selectText(elementIndex: number, text: string, options?: { prefix?: string; suffix?: string; selectionType?: "text"|"cursor_before"|"cursor_after" }): Promise<void>;
performSecondaryAction(elementIndex: number, action: string): Promise<void>;
\`\`\`

### Native macOS \`App\` Methods
\`\`\`typescript
app.typeText(text: string, options?: { foreground?: false }): Promise<void>;
app.paste(text: string, options?: { format?: "text"|"md"|"html" }): Promise<void>; // restores clipboard
app.pressKey(key: string, options?: { durationMs?: number }): Promise<void>; // xdotool syntax: "Return", "super+c", "Up", "KP_0"
\`\`\`

### Browser \`Tab\` Methods
\`\`\`typescript
tab.typeText(elementIndex: number | null, text: string): Promise<void>;
tab.paste(elementIndex: number | null, text: string, options?: { format?: "text"|"md"|"html" }): Promise<void>;
tab.pressKey(elementIndex: number | null, key: string, options?: { durationMs?: number }): Promise<void>;
tab.goto(url: string): Promise<void>;
tab.back(): Promise<void>;
tab.forward(): Promise<void>;
tab.reload(): Promise<void>;
tab.close(): Promise<void>;
tab.evaluate(expression: string | Function, ...args): Promise<any>; // invokes functions with JSON arguments, awaits promises
tab.requestUserTakeover(reason?: "authentication"|"captcha"|"user_requested"|"other", message?: string): Promise<any>;
tab.waitForUserTakeover({timeoutMs?: number}): Promise<{status: "done"|"cancelled"|"timeout", url: string}>;
cua.user.openTabs(): Promise<any[]>; // list unleased user tabs
cua.user.claimTab(tab): Promise<Tab>; // explicit control, does not regroup; close releases user tabs
// turnEnded closes unmarked agent tabs by default; marks are turn-scoped, latest wins.
// Deliverable: keep and ungroup. Handoff: keep grouped. Idle turn end: 10 minutes (ONEACT_TURN_IDLE_MINUTES).
// Takeover: request, tell user what to do, end turn or wait. The tab and its Chrome window come to the front automatically (the user must act); opt out with ONEACT_TAKEOVER_AUTO_FOCUS=0.
// Escape hatch for advanced DOM locators: tab.playwright (Playwright Page)
\`\`\`

### Discoverable skills
Built-ins: media.resolve, media.download, media.sites. Runs in real Chrome via the 1Act extension.
Use \`await cua.skills.list()\` for compact metadata, \`await cua.skills.describe("media.download")\` for parameters, policies and an example, and \`await cua.skills.run("media.download", { url })\` to run.
Results report the adapter or label generic DOM fallback as incomplete. Site policies cannot be bypassed; failures never fall back. One explicitly requested public item/post per call, no bulk crawl or access-control/DRM/watermark bypass. TikTok requires explicit creator downloadSetting=0 and saves only its provided download rendition.
Compatibility aliases: \`cua.x.resolveMedia/downloadMedia\`, \`cua.tiktok.resolveMedia/downloadMedia\`.
MCP has fixed \`skills_list\`, \`skills_describe\`, \`skills_run\` tools. Draft an adapter with \`1act skill new --site <name>\`; user adapter loading is phase 2.

### Multiple agents
Each calling agent gets its own JS bindings (set \`ONEACT_SESSION\` to choose the session explicitly). Calls from different agents run one at a time; if another agent holds 1Act you see \`[1act] busy: …\` on stderr and your call runs automatically when it is free — do not retry. \`1act status\` shows who holds 1Act and the queue. Only touch tabs you created.

### Discovery & Output
\`\`\`typescript
await cua.getState(); // apps + browsers + tabs
await cua.listApps();
await cua.getApp("Notes"); // launches if needed & emits full AX state
await cua.listBrowsers();
await cua.getBrowser({ id: "chrome" });
await cua.createBrowserTab("chrome", "https://example.com", { sessionName: "调研" });
await cua.getTab(tabId, { browser?: string });
await cua.listTabs({ browser?: string });
await cua.rewriteDocumentation();
nodeRepl.write(value);
await nodeRepl.emitImage(bytesOrPath);
\`\`\``;

// Tab leases are enforced by the extension; see docs/tab-lifecycle.md.
