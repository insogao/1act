import { fileURLToPath } from "node:url";
const extensionDirectory = fileURLToPath(new URL("../extension", import.meta.url));

export const TOOL_JS_DESCRIPTION = `Control native macOS apps or browsers by reading or operating UI via a persistent JavaScript REPL (\`cua\` API).

On the first invocation (or after \`js_reset\`), execute one of the entry points below, optionally assigning its result to a variable. The tool result will include API documentation and, when creating/selecting a tab or selecting an app, its initial UI state.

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
let tab = await cua.createBrowserTab("chrome", "https://example.com", { sessionName: "🔎 Task" });
\`\`\`
*(Strict fail-closed policy: if \`"chrome"\` fails because the Chrome Extension is not connected, do NOT silently fall back to headless \`"iab"\` — tell the user to load \`${extensionDirectory}\` in \`chrome://extensions\`.)*

Bind an existing tab by ID or exact URL:
\`\`\`javascript
let tab = await cua.getTab("chrome-tab-123", { browser: "chrome" });
let tab = await cua.getTab({ url: "https://example.com/" }, { browser: "chrome" });
\`\`\`

Use \`nodeRepl.write(value)\` for extra text output and \`await nodeRepl.emitImage(bytes)\` for images. The observation APIs above emit automatically unless passed \`{ emit: false }\`.`;

export const TOOL_RESET_DESCRIPTION = `Reset the persistent cua_repl JavaScript session. All JavaScript bindings are discarded and the next \`js\` call initializes a fresh runtime. This does not close open browser tabs or native apps.`;

export const CORE_DOCUMENTATION = `## Computer & Browser Use (\`cua\` API)

- \`cua_repl\` state is persistent across calls (\`let\`/\`const\` bindings survive between calls).
- Batch deterministic actions and the resulting \`getAXState()\` into ONE call to minimize round trips.
- Prefer element-index actions (\`click(42)\`, \`setValue(42, "...")\`) over coordinate actions (\`click([x, y])\`) whenever an accessibility element is available.
- \`getAXState()\` returns a token-efficient **diff** from the previous snapshot by default. Pass \`{ disableDiffing: true }\` for a full tree.
- Native input stays in the background. Foreground fallback is disabled; unsupported or ambiguous targets fail before input.
- CLI/MCP discovers its GUI caller for host-bound previews. If no GUI caller can be identified, register a host explicitly: \`await cua.hud.attach({ appId, windowId })\` (IDs from app inventory). External attachment follows the host; true embedded hosting requires a native host integration.
- Native plain-text paste uses routed Unicode input without changing the system clipboard. HTML paste uses and restores the clipboard.
- Do not add manual \`setTimeout\` waits between actions and \`getAXState()\`; the runtime automatically waits for UI settle.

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
tab.evaluate(expression: string): Promise<any>; // runs JS in the page (awaits promises), returns JSON value
// Escape hatch for advanced DOM locators: tab.playwright (Playwright Page)
\`\`\`

### Skills: X (Twitter) media
Runs inside the user's real Chrome through the 1Act extension; one user-requested post at a time, public posts only.
\`\`\`typescript
await cua.x.resolveMedia("https://x.com/<user>/status/<id>"); // { id, user, text, items: [{ kind: "video"|"animated_gif"|"photo", url, filename, bitrate?, fromQuote: boolean, sourcePostId: string }] }
await cua.x.downloadMedia(postUrl, { kinds?: ["video"], subdir?: "1Act/X" }); // saves via Chrome Downloads -> { files: [{ state, path }] }
\`\`\`

Photos use name=orig and matching extensions; GIFs are MP4. Mixed media retains post order. Quoted media is included with fromQuote=true and a _quote_<sourcePostId> filename suffix. Resolution fails for unavailable media or posts without media. Removed/protected/sensitive/age-restricted posts may share an indistinguishable public-endpoint error; no authenticated fallback is used.

### Multiple agents
Each calling agent gets its own JS bindings (set \`ONEACT_SESSION\` to choose the session explicitly). Calls from different agents run one at a time; if another agent holds 1Act you see \`[1act] busy: …\` on stderr and your call runs automatically when it is free — do not retry. \`1act status\` shows who holds 1Act and the queue. Only touch tabs you created.

### Skills: TikTok video
Runs in real Chrome via 1Act's extension. One explicitly requested public video at a time.
Only creator-enabled Save video downloads are allowed: downloadSetting must be 0;
disabled, unknown, private, removed or restricted items fail. Uses TikTok's downloadAddr
with its existing watermark; no playback/DRM bypass, no bulk crawl, no short URLs.
Opens and closes a dedicated inactive tab; does not disturb existing tabs.
\`\`\`typescript
await cua.tiktok.resolveMedia("https://www.tiktok.com/@<user>/video/<id>"); // { id, user, permission, items }
await cua.tiktok.downloadMedia(videoUrl); // Downloads/1Act/TikTok -> { files: [{ state: "complete", path }] }
\`\`\`
TikTok pages/feeds also have a Save video (1Act) button when a single target is identifiable.
Page fetch/CORS, sign-in challenges or unavailable download renditions fail with an error.

### Discovery & Output
\`\`\`typescript
await cua.getState(); // apps + browsers + tabs
await cua.listApps();
await cua.getApp("Notes"); // launches if needed & emits full AX state
await cua.listBrowsers();
await cua.getBrowser({ id: "chrome" });
await cua.createBrowserTab("chrome", "https://example.com", { sessionName: "🔎 Task" });
await cua.getTab(tabId, { browser?: string });
await cua.listTabs({ browser?: string });
await cua.rewriteDocumentation();
nodeRepl.write(value);
await nodeRepl.emitImage(bytesOrPath);
\`\`\``;
