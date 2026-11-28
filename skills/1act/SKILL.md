---
name: 1act
description: Control macOS native desktop apps (Computer Use) and real Google Chrome tabs (Browser Use via hot-reloadable Chrome Extension, or explicit isolated Chromium `iab`) using 1Act's unified persistent JavaScript REPL (`cua` API) via CLI or MCP. Use whenever the user asks to open websites, search/click/fill/scroll/screenshot web pages, operate logged-in Chrome tabs, or read/control macOS desktop applications in the background with PiP thumbnail previews and simulated cursor feedback.
---

# 1Act — Unified Computer Use & Browser Use Skill

You have access to **`1act`**, a local persistent JavaScript UI automation runtime providing a unified `cua_repl` (`cua` API) experience:
- **CLI executable**: `/Users/gaoshizai/work/codexuse/bin/1act.mjs`
- **Background daemon**: Auto-starts on first call and keeps JavaScript variables (`let tab`, `let app`), browser sessions, Chrome extension WebSocket bridge (`ws://127.0.0.1:18923`), and AX diff history persistent across separate shell invocations.
- **Hot-Reloadable Chrome Extension**: Watches `/Users/gaoshizai/work/codexuse/extension` for `.js`/`.json`/`.css`/`.html` changes and safely auto-reloads Chrome when idle (or trigger manually via `1act ext-reload`).
- **PiP Thumbnail & Simulated Cursor**: Actions update a non-activating floating `200pt` PiP stack (`100..400pt` 4-corner diagonal resize, hover Focus & Hide buttons + target badge pill `"Chrome · <title>"` / `"App · <title>"`) and drive a 240Hz glowing simulated cursor without stealing foreground focus.

---

## 1. Strict Fail-Closed Browser Policy (READ FIRST!)

1. **PRIMARY DEFAULT**: Always use **`"chrome"`** (the user's real logged-in Google Chrome via the 1Act MV3 Chrome Extension):
   ```bash
   /Users/gaoshizai/work/codexuse/bin/1act.mjs js 'let tab = await cua.createBrowserTab("chrome", "https://example.com", { sessionName: "🔎 Task" });'
   ```
2. **NEVER SILENTLY FALL BACK TO HEADLESS `"iab"`**:
   - `"chrome"` is strictly **fail-closed**. If the Chrome Extension is not installed or not connected on `ws://127.0.0.1:18923`, `createBrowserTab("chrome", ...)`, `getTab(..., { browser: "chrome" })`, and `listTabs({ browser: "chrome" })` throw an actionable setup error.
   - **FORBIDDEN**: Do **NOT** catch that error and silently switch to headless `"iab"`!
   - Instead, stop and clearly guide the user to install/enable the unpacked extension (or open the wizard via `1act setup`):
     1. Open `chrome://extensions` in Google Chrome
     2. Enable **Developer mode** (top-right toggle)
     3. Click **Load unpacked** and select `/Users/gaoshizai/work/codexuse/extension` (supports automatic hot-reload!)
     4. Verify with `/Users/gaoshizai/work/codexuse/bin/1act.mjs doctor` (`Chrome Extension: CONNECTED`)
3. Only use **`"iab"`** when the user **explicitly** asks for a clean, isolated/incognito managed Chromium browser (or during automated tests).

---

## 2. Core Workflow (Follow Strictly)

1. **Execute JavaScript in the persistent REPL** via shell:
   ```bash
   /Users/gaoshizai/work/codexuse/bin/1act.mjs js 'let tab = await cua.createBrowserTab("chrome", "https://example.com", { sessionName: "🔎 Task" });'
   ```
   For multi-line code (strongly preferred for batching actions), pipe via stdin:
   ```bash
   /Users/gaoshizai/work/codexuse/bin/1act.mjs js - <<'EOF'
   await tab.click(17);
   await tab.typeText(17, "hello");
   await tab.pressKey(null, "Return");
   await tab.getAXState();
   EOF
   ```
2. **Minimize round trips**: Batch deterministic actions **and** the resulting `await target.getAXState()` into ONE `1act js` call.
3. **AX-First, Coordinates as Fallback**:
   - Always derive element indices (`[1]`, `[2]`, ...) from the latest accessibility tree output.
   - Prefer `click(42)`, `setValue(42, "...")`, `performSecondaryAction(42, "Expand")` over `click([x, y])`.
   - `getAXState()` returns a token-efficient **`[AX Diff]`** by default. Pass `{ disableDiffing: true }` only when you need a fresh full tree.
   - Do **not** add unnecessary `setTimeout` waits before `getAXState()`; actions settle internally (only add a short pause if waiting for a slow SPA or new popup tab to open).
4. **No Duplicate Output**:
   - `cua.getState()`, `cua.listApps()`, `cua.getApp()`, `cua.listBrowsers()`, `cua.createBrowserTab()`, `cua.getTab()`, `cua.listTabs()`, `getAXState()`, `getScreenshot()`, and `getAXStateAndScreenshot()` **automatically emit** their results.
   - Pass `{ emit: false }` when inspecting return values in JS without printing them. Use `nodeRepl.write(val)` for custom text and `await nodeRepl.emitImage(bytes)` for custom images.
5. **Finish Cleanly (`turn-ended`)**:
   - Before ending a task, mark any tab the user should keep open with `await tab.markDeliverable()` (green badge in Chrome) or `await tab.markHandoff()` (yellow badge if waiting for user login/input).
   - Then trigger turn completion so PiP cards play completion/cleanup and unmarked temporary tabs close:
     ```bash
     /Users/gaoshizai/work/codexuse/bin/1act.mjs turn-ended --close-unmarked
     ```
     *(Omit `--close-unmarked` if you want all tabs left open for follow-up turns.)*

---

## 3. Choosing the Right Surface

First run diagnostics if unsure what is available (or launch the native macOS graphical 3-step Permission Onboarding Wizard via `setup`):
```bash
/Users/gaoshizai/work/codexuse/bin/1act.mjs setup
/Users/gaoshizai/work/codexuse/bin/1act.mjs doctor
```
`setup` launches the standalone signed `~/.1act/1Act.app` (communicating over `~/.1act/runtime/mac.sock` so macOS TCC permanently attributes Accessibility & Screen Recording to `1Act.app` across all terminals and AI clients) and opens the native vertical 3-item Permission & Connection Wizard (Accessibility, Screen Recording with native prompt & 1-click "重启 1Act", and Chrome Extension live status). `doctor` checks macOS Accessibility/Screen Recording, signed `1Act.app`, live Chrome Extension WebSocket status, **and** read-only Chrome profile `Preferences` / `Secure Preferences` to confirm whether `/Users/gaoshizai/work/codexuse/extension` is installed & enabled.

| Goal | Entry Point | Notes |
|---|---|---|
| **Inspect all apps, browsers & open tabs** | `await cua.getState();` | Returns `{ apps, browsers, errors? }`; check `chrome.available` before automating Chrome. |
| **User's real Chrome (PRIMARY DEFAULT)** | `let tab = await cua.createBrowserTab("chrome", url, { sessionName: "🔎 Task" });` | Strictly uses the MV3 Chrome Extension (non-activating, colored Tab Group, favicon pointer badge, auto-muted background tab). **Fails closed** if extension is disconnected — never silently falls back to headless Chromium! |
| **Claim an existing Chrome tab** | `let tabs = await cua.listTabs({ browser: "chrome" });`<br>`let tab = await cua.getTab(tabId, { browser: "chrome" });` | Claims tab in-place without dragging it into an agent Tab Group. |
| **Explicit isolated background browser** | `let tab = await cua.createBrowserTab("iab", url, { visible: false });` | **Explicit-only** managed Chromium (no user logins). Clicking its headless PiP card toggles size `200pt <-> 400pt`. |
| **Control a macOS native app** | `let app = await cua.getApp("Calculator");` | Accepts display name, bundle ID (`"com.apple.Notes"`), or `.app` path. Runs background-first (`AXUIElement` + `postToPid`). Requires Accessibility (and Screen Recording for app screenshots/live stream) granted to `1Act.app`. |

---

## 4. Chrome Extension Hot-Reload & Debugging

When iterating on `/Users/gaoshizai/work/codexuse/extension` (`background.js`, `content-1act.js`, `manifest.json`, etc.):
- **Automatic Hot-Reload**: The daemon watches `/Users/gaoshizai/work/codexuse/extension` recursively (debounced 250ms, ignoring dotfiles/`.DS_Store`). Saving any `.js`/`.json`/`.css`/`.html` file sends `{ event: "reload_extension" }` to the connected extension.
- **Safe Idle Reload**: The extension tracks `activeRpcCount`. If idle, it immediately acks and calls `chrome.runtime.reload()`, reconnecting within ~500ms; if an RPC is in flight, it defers reload until `activeRpcCount === 0`.
- **Manual Reload from Terminal**:
  ```bash
  /Users/gaoshizai/work/codexuse/bin/1act.mjs ext-reload
  ```

---

## 5. Complete `cua` API Reference

### Shared `Target` Methods (both `App` and `Tab`)
```typescript
await target.getAXState(options?: { emit?: boolean; disableDiffing?: boolean }): Promise<string>;
await target.getScreenshot(options?: { emit?: boolean }): Promise<Uint8Array>;
await target.getAXStateAndScreenshot(options?: { emit?: boolean; disableDiffing?: boolean }): Promise<{ state: string; screenshot?: Uint8Array }>;

await target.click(target: number | [x, y], options?: {
  mouseButton?: "left" | "right" | "middle" | "l" | "r" | "m";
  clickCount?: number;
  key?: string;       // modifier/key held during click, e.g. "super"
  durationMs?: number;
  foreground?: boolean; // macOS App only: force foreground activation if background input is ignored
}): Promise<void>;

await target.drag(from: [x, y], to: [x, y]): Promise<void>;
await target.scroll(target: number | [x, y], direction: "up"|"down"|"left"|"right"|"u"|"d"|"l"|"r", pages?: number): Promise<void>;
await target.setValue(elementIndex: number, value: string): Promise<void>;
await target.selectText(elementIndex: number, text: string, options?: {
  prefix?: string;
  suffix?: string;
  selectionType?: "text" | "cursor_before" | "cursor_after";
}): Promise<void>;
await target.performSecondaryAction(elementIndex: number, action: string): Promise<void>;
```

### Browser `Tab` Methods
```typescript
// Pass elementIndex to focus first, or null to target current focus:
await tab.typeText(elementIndex: number | null, text: string): Promise<void>;
await tab.paste(elementIndex: number | null, text: string, options?: { format?: "text" | "md" | "html" }): Promise<void>;
await tab.pressKey(elementIndex: number | null, key: string, options?: { durationMs?: number }): Promise<void>;

await tab.goto(url: string): Promise<void>;
await tab.back(): Promise<void>;
await tab.forward(): Promise<void>;
await tab.reload(): Promise<void>;
await tab.focus(): Promise<void>;            // Bring tab into view without stopping AI
await tab.markDeliverable(): Promise<void>;  // Keep tab open after turn_ended (green badge)
await tab.markHandoff(): Promise<void>;      // Keep tab open waiting for user action (yellow badge)
await tab.close(): Promise<void>;
// Escape hatch on `iab`: tab.playwright (Playwright Page)
```

### Native macOS `App` Methods
```typescript
await app.typeText(text: string): Promise<void>;
await app.paste(text: string, options?: { format?: "text" | "md" | "html" }): Promise<void>; // auto-restores user's clipboard!
await app.pressKey(key: string, options?: { durationMs?: number; foreground?: boolean }): Promise<void>;
// xdotool-style key syntax: "Return", "Tab", "Escape", "BackSpace", "Up", "Down", "super+c", "super+a", "KP_0"
```

### Browser Session, HUD & Lifecycle Controls
```typescript
let browser = await cua.getBrowser({ id: "chrome" });
await browser.nameSession("🔎 Research"); // Rename Chrome Tab Group dynamically

await cua.hud.hide();        // Hide PiP thumbnail without stopping AI
await cua.hud.show();        // Re-show PiP thumbnail
await cua.hud.resize(280);   // Resize PiP thumbnail (100..400 pt, default 200 pt)
```

```bash
# Reset JS variable bindings WITHOUT closing open tabs or apps:
/Users/gaoshizai/work/codexuse/bin/1act.mjs reset

# Hot-reload connected Chrome extension manually:
/Users/gaoshizai/work/codexuse/bin/1act.mjs ext-reload

# End turn (clean up PiP & optionally close unmarked temporary tabs):
/Users/gaoshizai/work/codexuse/bin/1act.mjs turn-ended --close-unmarked

# Stop background daemon & close managed browsers completely:
/Users/gaoshizai/work/codexuse/bin/1act.mjs stop
```

---

## 6. Practical Patterns & Pitfalls

### Pattern A: Site Opens Search Results in a New Tab (e.g., Bilibili, Taobao, Zhihu)
After pressing `Return` or clicking a `target="_blank"` link, check `cua.listTabs({ browser: "chrome", emit: false })` and bind the newly opened tab:
```bash
/Users/gaoshizai/work/codexuse/bin/1act.mjs js - <<'EOF'
await tab.click(17);
await tab.typeText(17, "搞笑");
await tab.pressKey(null, "Return");
await new Promise(r => setTimeout(r, 1500));
let tabs = await cua.listTabs({ browser: "chrome", emit: false });
let resultTab = tabs.length > 1 ? await cua.getTab(tabs[tabs.length - 1].id, { browser: "chrome" }) : (await tab.getAXState(), tab);
EOF
```

### Pattern B: Reading Emitted Screenshots
When `getScreenshot()` runs in CLI mode, stdout prints:
`[Image emitted: /Users/.../.1act/runtime/screenshots/emit-....png (image/png, 420.1 KB)]`
Inspect that image path with your image/file-reading tool if you need visual confirmation.

### Pattern C: Handling User Cancellation
If the user presses `Esc` or clicks `Cancel` on Chrome's debugger infobar, the command fails with a cancellation error. Do not retry automatically or dump raw stack traces—calmly confirm to the user that automation was stopped and ask how they want to proceed.

### Pattern D: Native App Background Fallback
macOS apps run background-first by default. If an Electron/custom-rendered app ignores background `click` or `pressKey`, retry that specific call with `{ foreground: true }`.

---

## 7. Optional MCP Server Configuration

If your host agent supports MCP instead of CLI, configure:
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
This exposes the exact `js`, `js_reset`, and `turn_ended` MCP tools with native multimodal `image` content blocks for screenshots.
