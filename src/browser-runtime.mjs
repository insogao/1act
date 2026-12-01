import { browserSession } from './chrome-extension-bridge.mjs';
import { scrollExpression } from './page-expressions.mjs';
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { ChromeExtensionBridge, DEFAULT_EXTENSION_DIR } from "./chrome-extension-bridge.mjs";
import { INJECTED_CURSOR_SCRIPT } from "./cursor-physics.mjs";

export const EXTENSION_DIR = DEFAULT_EXTENSION_DIR;

function safeRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * Read-only inspection of ~/Library/Application Support/Google/Chrome profiles
 * (Preferences + Secure Preferences + Local State) to detect whether the unpacked
 * 1Act extension directory is installed and enabled.
 */
/** Directories 1Act may legitimately be loaded from: the dev checkout and the installed app bundle. */
export const INSTALLED_EXTENSION_DIR = path.join(os.homedir(), ".1act", "1Act.app", "Contents", "Resources", "extension");

export function inspectChromeExtensionProfiles(targetExtDir = EXTENSION_DIR) {
  const expectedPaths = new Set([safeRealpath(targetExtDir), safeRealpath(INSTALLED_EXTENSION_DIR)]);
  const chromeBase = path.join(os.homedir(), "Library", "Application Support", "Google", "Chrome");
  const result = {
    extensionPath: targetExtDir,
    chromeDirFound: fs.existsSync(chromeBase),
    installed: false,
    enabled: false,
    matches: [],
  };
  if (!result.chromeDirFound) return result;

  const profileNames = new Set();
  // Read Local State for profile keys (read-only)
  try {
    const localStatePath = path.join(chromeBase, "Local State");
    if (fs.existsSync(localStatePath)) {
      const localState = JSON.parse(fs.readFileSync(localStatePath, "utf8"));
      const infoCache = localState?.profile?.info_cache || {};
      for (const name of Object.keys(infoCache)) profileNames.add(name);
    }
  } catch {
    // ignore malformed or unreadable Local State
  }

  // Also scan Default / Profile * directories directly
  try {
    for (const entry of fs.readdirSync(chromeBase, { withFileTypes: true })) {
      if (entry.isDirectory() && (entry.name === "Default" || entry.name.startsWith("Profile "))) {
        profileNames.add(entry.name);
      }
    }
  } catch {
    // ignore
  }

  for (const profile of [...profileNames].sort()) {
    const mergedSettings = new Map();
    for (const fileName of ["Preferences", "Secure Preferences"]) {
      const prefPath = path.join(chromeBase, profile, fileName);
      if (!fs.existsSync(prefPath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(prefPath, "utf8"));
        const settings = parsed?.extensions?.settings || {};
        for (const [extId, meta] of Object.entries(settings)) {
          if (!meta || typeof meta !== "object") continue;
          const prev = mergedSettings.get(extId) || {};
          mergedSettings.set(extId, { ...prev, ...meta });
        }
      } catch {
        // ignore read/parse errors
      }
    }

    for (const [extId, meta] of mergedSettings.entries()) {
      if (!meta.path || typeof meta.path !== "string") continue;
      const extPath = safeRealpath(meta.path);
      if (expectedPaths.has(extPath)) {
        const disableReasons = Array.isArray(meta.disable_reasons) ? meta.disable_reasons : [];
        const enabled = meta.state !== 0 && disableReasons.length === 0;
        result.matches.push({
          profile,
          extensionId: extId,
          path: meta.path,
          enabled,
          state: meta.state ?? null,
        });
      }
    }
  }

  result.installed = result.matches.length > 0;
  result.enabled = result.matches.some((m) => m.enabled);
  return result;
}

export function findChromiumExecutable() {
  if (process.env.ONEACT_CHROME_PATH && fs.existsSync(process.env.ONEACT_CHROME_PATH)) {
    return process.env.ONEACT_CHROME_PATH;
  }

  const cacheDirs = [
    path.join(os.homedir(), "Library", "Caches", "ms-playwright"),
    path.join(os.homedir(), ".cache", "ms-playwright"),
  ];
  for (const cacheDir of cacheDirs) {
    if (!fs.existsSync(cacheDir)) continue;
    const entries = fs
      .readdirSync(cacheDir)
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort()
      .reverse();
    for (const entry of entries) {
      const candidates = [
        path.join(cacheDir, entry, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
        path.join(cacheDir, entry, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
        path.join(cacheDir, entry, "chrome-linux", "chrome"),
      ];
      for (const c of candidates) {
        if (fs.existsSync(c)) return c;
      }
    }
  }

  const systemCandidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  ];
  for (const c of systemCandidates) {
    if (fs.existsSync(c)) return c;
  }
  return undefined;
}

function translateKeyChord(raw) {
  const tokens = String(raw)
    .split("+")
    .map((s) => s.trim())
    .filter(Boolean);
  if (tokens.length === 0) throw new Error("pressKey requires a non-empty key string");

  const map = {
    super: "Meta", cmd: "Meta", command: "Meta", meta: "Meta",
    ctrl: "Control", control: "Control",
    alt: "Alt", option: "Alt",
    shift: "Shift",
    return: "Enter", enter: "Enter",
    tab: "Tab", escape: "Escape", esc: "Escape",
    backspace: "Backspace", delete: "Delete", space: "Space",
    up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight",
    home: "Home", end: "End",
    page_up: "PageUp", pageup: "PageUp",
    page_down: "PageDown", pagedown: "PageDown",
    kp_0: "Numpad0", kp_1: "Numpad1", kp_2: "Numpad2", kp_3: "Numpad3",
    kp_4: "Numpad4", kp_5: "Numpad5", kp_6: "Numpad6", kp_7: "Numpad7",
    kp_8: "Numpad8", kp_9: "Numpad9", kp_enter: "NumpadEnter",
  };

  return tokens
    .map((t) => {
      const lower = t.toLowerCase();
      if (map[lower]) return map[lower];
      if (/^f([1-9]|1[0-2])$/i.test(t)) return t.toUpperCase();
      return t;
    })
    .join("+");
}

function normalizeMouseButton(btn) {
  switch (String(btn ?? "left").toLowerCase()) {
    case "r": case "right": return "right";
    case "m": case "middle": return "middle";
    default: return "left";
  }
}

const INTERACTIVE_ROLES = new Set([
  "link", "button", "textbox", "searchbox", "combobox", "listbox", "option",
  "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox",
  "menuitemradio", "slider", "spinbutton", "treeitem",
]);

const CONTENT_ROLES = new Set([
  "heading", "StaticText", "text", "img", "image", "paragraph", "listitem",
  "cell", "columnheader", "rowheader", "status", "alert", "dialog",
  "alertdialog", "navigation", "main", "form", "search", "banner",
  "complementary", "region", "table", "row", "list",
]);

function escapeQuotes(str) {
  return String(str).replace(/\s+/g, " ").trim().replace(/"/g, '\\"');
}

function truncate(str, max = 140) {
  return str.length <= max ? str : `${str.slice(0, max)}…`;
}

/**
 * Shared CDP AX Tree serializer used by BOTH Playwright tabs (`iab`) and Chrome Extension tabs (`chrome`).
 */
function serializeAXTree({ tabId, title, url, nodes, elementMap }) {
  const byId = new Map();
  for (const node of nodes) byId.set(node.nodeId, node);

  const root = nodes[0];
  elementMap.clear();
  let nextIndex = 1;
  const lines = [`Tab: ${tabId} | "${escapeQuotes(title || "(untitled)")}" | ${url}`];
  const maxNodes = 700;
  let emitted = 0;

  const getProp = (node, name) => node.properties?.find((x) => x.name === name)?.value?.value;

  const walk = (node, depth) => {
    if (!node || emitted >= maxNodes || depth > 20) return;
    const role = node.role?.value || "";
    const name = node.name?.value ? String(node.name.value).trim() : "";
    const val = node.value?.value !== undefined ? String(node.value.value) : "";
    const ignored = Boolean(node.ignored);
    const isInteractive = INTERACTIVE_ROLES.has(role);

    let didEmit = false;
    if (!ignored && role && role !== "RootWebArea" && role !== "generic" && role !== "none" && role !== "InlineTextBox") {
      const shouldEmit =
        isInteractive ||
        (CONTENT_ROLES.has(role) &&
          (Boolean(name) || Boolean(val) || role === "dialog" || role === "form" || role === "navigation" || role === "main"));

      if (shouldEmit) {
        emitted++;
        didEmit = true;
        const indent = "  ".repeat(Math.min(depth, 12));
        const parts = [];

        if (
          node.backendDOMNodeId &&
          (isInteractive || role === "heading" || role === "img" || role === "StaticText" || role === "listitem" || role === "cell")
        ) {
          const idx = nextIndex++;
          elementMap.set(idx, {
            backendDOMNodeId: node.backendDOMNodeId,
            role,
            name,
            nodeId: node.nodeId,
          });
          parts.push(`[${idx}]`);
        }

        const displayRole = role === "StaticText" ? "text" : role;
        parts.push(displayRole);
        if (name) parts.push(`"${escapeQuotes(truncate(name, 140))}"`);
        if (val && val !== name) parts.push(`value="${escapeQuotes(truncate(val, 140))}"`);

        const attrs = [];
        const level = getProp(node, "level");
        if (level !== undefined) attrs.push(`level=${level}`);
        const checked = getProp(node, "checked");
        if (checked === true || checked === "true") attrs.push("checked");
        const expanded = getProp(node, "expanded");
        if (expanded === true) attrs.push("expanded");
        else if (expanded === false) attrs.push("collapsed");
        const selected = getProp(node, "selected");
        if (selected === true) attrs.push("selected");
        const focused = getProp(node, "focused");
        if (focused === true) attrs.push("focused");
        const disabled = getProp(node, "disabled");
        if (disabled === true) attrs.push("disabled");
        const required = getProp(node, "required");
        if (required === true) attrs.push("required");

        if (attrs.length) parts.push(`(${attrs.join(", ")})`);
        if (expanded !== undefined) parts.push(`[actions: ${expanded ? "Collapse" : "Expand"}]`);
        lines.push(`${indent}${parts.join(" ")}`);
      }
    }

    for (const cid of node.childIds || []) {
      const child = byId.get(cid);
      if (!child) continue;
      if (
        didEmit &&
        (isInteractive || role === "heading") &&
        child.role?.value === "StaticText" &&
        String(child.name?.value || "").trim() === name
      ) {
        continue;
      }
      walk(child, didEmit ? depth + 1 : depth);
    }
  };

  if (root) walk(root, 1);
  if (emitted >= maxNodes) lines.push(`  ... (truncated at ${maxNodes} elements)`);
  return lines.join("\n");
}

/**
 * Managed Playwright/CDP Tab (`iab`):
 * - Event-driven 2-stage CDP screenshots pushed to PIPStackWindow card `browser:<id>` (ZERO flickering!)
 * - In-page Closed Shadow DOM 240Hz spring/Bezier simulated cursor (visible in both PiP & focused window!)
 * - Clicking PiP card opens/focuses a visible preview window without stopping AI
 * - Supports markDeliverable() / markHandoff() for turn_ended cleanup
 */
class PlaywrightManagedTab {
  constructor({ id, browserId, page, hudClient, runtime, origin = "agent", onClosed }) {
    this.id = id;
    this.providerTabId = id;
    this.browserId = browserId;
    this.page = page;
    this.hudClient = hudClient || null;
    this.runtime = runtime || null;
    this.origin = origin;
    this.sessionId = browserSession.getStore() || "default";
    this.marked = null; // null | "deliverable" | "handoff"
    this.cdp = null;
    this.elementMap = new Map();
    this._onClosed = onClosed;

    // Inject 240Hz spring/Bezier Closed Shadow DOM cursor into every navigation
    page.addInitScript(INJECTED_CURSOR_SCRIPT).catch(() => {});

    page.on("close", () => {
      this.cdp = null;
      this.elementMap.clear();
      this.hudClient?.pipRemove?.(this.presentationId).catch(() => {});
      this._onClosed?.(this.id);
    });
  }

  get presentationId() {
    return `browser:${this.id}`;
  }

  _checkCancelled() {
    this.hudClient?.checkNotCancelled?.();
  }

  async ensureCdp() {
    if (!this.cdp) {
      this.cdp = await this.page.context().newCDPSession(this.page);
      await this.cdp.send("Accessibility.enable").catch(() => {});
      await this.cdp.send("DOM.enable").catch(() => {});
    }
    return this.cdp;
  }

  async ensureInPageCursor() {
    await this.page.evaluate(INJECTED_CURSOR_SCRIPT).catch(() => {});
  }

  /**
   * Event-driven 2-stage screenshot -> upserts cleanly into PIPStackWindow card.
   * No continuous multi-tab screencast race = ZERO flicker!
   */
  async updatePipThumbnail() {
    if (!this.hudClient?.hudEnabled) return;
    try {
      const cdp = await this.ensureCdp();
      const title = (await this.page.title().catch(() => "")) || this.page.url() || "Browser";
      // Stage 2 CDP captureScreenshot (fast & works reliably even on hidden/background tabs)
      const { data } = await cdp.send("Page.captureScreenshot", {
        format: "jpeg",
        quality: 76,
      });
      await this.hudClient.pipUpsert({
        presentationId: this.presentationId,
        mode: this.browserId === "iab" ? "iab" : "browser",
        title: truncate(title, 34),
        base64: data,
      });
    } catch {
      // ignore if tab closed mid-capture
    }
  }

  async moveSimulatedCursor(x, y, { click = false } = {}) {
    await this.ensureInPageCursor();
    const isVisible = Boolean(this.runtime?.browsers.get(this.browserId)?.visible);
    await this.page
      .evaluate(
        ({ px, py, anim, doClick }) => window.__oneactCursor?.moveTo(px, py, { animate: anim, click: doClick }),
        { px: x, py: y, anim: isVisible, doClick: click }
      )
      .catch(() => {});
    if (this.hudClient?.hudEnabled) {
      const vp = this.page.viewportSize() || { width: 1280, height: 800 };
      await this.hudClient.pipCursor({
        presentationId: this.presentationId,
        nx: x / Math.max(vp.width, 1),
        ny: y / Math.max(vp.height, 1),
        click,
      });
    }
  }

  async settle(ms = 160) {
    try {
      await this.page.waitForLoadState("domcontentloaded", { timeout: 2000 });
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, ms));
  }

  async captureAXTree() {
    this._checkCancelled();
    const cdp = await this.ensureCdp();
    const [{ nodes }, title, url] = await Promise.all([
      cdp.send("Accessibility.getFullAXTree"),
      this.page.title().catch(() => ""),
      Promise.resolve(this.page.url()),
    ]);
    const text = serializeAXTree({ tabId: this.id, title, url, nodes, elementMap: this.elementMap });
    await this.updatePipThumbnail();
    return text;
  }

  async resolveNodeObject(elementIndex) {
    const entry = this.elementMap.get(elementIndex);
    if (!entry) {
      throw new Error(`Element index ${elementIndex} not found in tab ${this.id}. Call getAXState() first.`);
    }
    const cdp = await this.ensureCdp();
    await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: entry.backendDOMNodeId }).catch(() => {});
    const { object } = await cdp.send("DOM.resolveNode", { backendNodeId: entry.backendDOMNodeId });
    if (!object?.objectId) throw new Error(`Element ${elementIndex} is stale or detached from DOM.`);
    return { cdp, entry, objectId: object.objectId };
  }

  async getElementCenter(elementIndex) {
    const entry = this.elementMap.get(elementIndex);
    if (!entry) {
      throw new Error(`Element index ${elementIndex} not found in tab ${this.id}. Call getAXState() first.`);
    }
    const cdp = await this.ensureCdp();
    await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: entry.backendDOMNodeId }).catch(() => {});
    const { model } = await cdp.send("DOM.getBoxModel", { backendNodeId: entry.backendDOMNodeId });
    const q = model.content || model.border;
    return [(q[0] + q[2] + q[4] + q[6]) / 4, (q[1] + q[3] + q[5] + q[7]) / 4];
  }

  async focusElement(elementIndex) {
    if (elementIndex === null || elementIndex === undefined) return;
    const { cdp, objectId } = await this.resolveNodeObject(elementIndex);
    await cdp.send("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: `function() { this.scrollIntoView?.({ block: "center", inline: "center" }); this.focus?.(); }`,
    });
  }

  async click(target, options = {}) {
    this._checkCancelled();
    let x, y;
    if (Array.isArray(target)) {
      [x, y] = [Number(target[0]), Number(target[1])];
    } else if (Number.isInteger(target)) {
      [x, y] = await this.getElementCenter(target);
    } else {
      throw new TypeError("click target must be an elementIndex integer or [x, y]");
    }

    await this.moveSimulatedCursor(x, y, { click: true });

    const button = normalizeMouseButton(options.mouseButton);
    const clickCount = options.clickCount ?? 1;
    const delay = options.durationMs ? Math.min(Number(options.durationMs), 30_000) : 0;
    const heldKey = options.key ? translateKeyChord(options.key) : null;

    if (heldKey) {
      for (const k of heldKey.split("+")) await this.page.keyboard.down(k);
    }
    try {
      await this.page.mouse.click(x, y, { button, clickCount, delay });
    } finally {
      if (heldKey) {
        for (const k of heldKey.split("+").reverse()) await this.page.keyboard.up(k);
      }
    }
    await this.settle();
    await this.updatePipThumbnail();
  }

  async drag(from, to) {
    this._checkCancelled();
    const [fx, fy] = [Number(from[0]), Number(from[1])];
    const [tx, ty] = [Number(to[0]), Number(to[1])];
    await this.moveSimulatedCursor(fx, fy);
    await this.page.mouse.move(fx, fy);
    await this.page.mouse.down();
    await this.moveSimulatedCursor(tx, ty);
    await this.page.mouse.move(tx, ty, { steps: 12 });
    await this.page.mouse.up();
    await this.settle();
    await this.updatePipThumbnail();
  }

  async scroll(target, direction, pages = 1) {
    this._checkCancelled();
    let x = 400, y = 300;
    if (Array.isArray(target)) [x, y] = [Number(target[0]), Number(target[1])];
    else if (Number.isInteger(target)) [x, y] = await this.getElementCenter(target);

    await this.moveSimulatedCursor(x, y);
    const vp = this.page.viewportSize() || { width: 1280, height: 800 };
    const distY = Math.round(vp.height * 0.8 * Number(pages));
    const distX = Math.round(vp.width * 0.8 * Number(pages));
    let dx = 0, dy = 0;
    switch (String(direction).toLowerCase()) {
      case "down": case "d": dy = distY; break;
      case "up": case "u": dy = -distY; break;
      case "right": case "r": dx = distX; break;
      case "left": case "l": dx = -distX; break;
      default: throw new Error(`Invalid scroll direction: ${direction}`);
    }
    await this.page.mouse.move(x, y);
    await this.page.mouse.wheel(dx, dy);
    await this.settle(150);
    await this.updatePipThumbnail();
  }

  async setValue(elementIndex, value) {
    this._checkCancelled();
    try {
      const [x, y] = await this.getElementCenter(elementIndex);
      await this.moveSimulatedCursor(x, y, { click: true });
    } catch {
      // ignore
    }
    const { cdp, objectId } = await this.resolveNodeObject(elementIndex);
    await cdp.send("Runtime.callFunctionOn", {
      objectId,
      arguments: [{ value: String(value) }],
      functionDeclaration: `function(val) {
        this.focus?.();
        if (this.isContentEditable) {
          this.textContent = val;
        } else if ("value" in this) {
          const proto = Object.getPrototypeOf(this);
          const desc = Object.getOwnPropertyDescriptor(proto, "value") || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value") || Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
          if (desc && desc.set) desc.set.call(this, val);
          else this.value = val;
        }
        this.dispatchEvent(new Event("input", { bubbles: true }));
        this.dispatchEvent(new Event("change", { bubbles: true }));
      }`,
    });
    await this.settle(120);
    await this.updatePipThumbnail();
  }

  async typeText(elementIndex, text) {
    this._checkCancelled();
    if (elementIndex !== null) {
      try {
        const [x, y] = await this.getElementCenter(elementIndex);
        await this.moveSimulatedCursor(x, y, { click: true });
      } catch {
        // ignore
      }
    }
    await this.focusElement(elementIndex);
    await this.page.keyboard.type(String(text));
    await this.settle(120);
    await this.updatePipThumbnail();
  }

  async paste(elementIndex, text, options = {}) {
    this._checkCancelled();
    if (elementIndex !== null) {
      try {
        const [x, y] = await this.getElementCenter(elementIndex);
        await this.moveSimulatedCursor(x, y);
      } catch {
        // ignore
      }
    }
    await this.focusElement(elementIndex);
    if ((options.format ?? "text") === "html") {
      await this.page.evaluate((html) => {
        const dt = new DataTransfer();
        dt.setData("text/html", html);
        dt.setData("text/plain", html);
        document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      }, String(text));
    } else {
      await this.page.keyboard.insertText(String(text));
    }
    await this.settle(120);
    await this.updatePipThumbnail();
  }

  async pressKey(elementIndex, key, options = {}) {
    this._checkCancelled();
    if (elementIndex !== null) {
      try {
        const [x, y] = await this.getElementCenter(elementIndex);
        await this.moveSimulatedCursor(x, y);
      } catch {
        // ignore
      }
    }
    await this.focusElement(elementIndex);
    const translated = translateKeyChord(key);
    const delay = options.durationMs ? Math.min(Number(options.durationMs), 30_000) : 0;
    await this.page.keyboard.press(translated, { delay });
    await this.settle(150);
    await this.updatePipThumbnail();
  }

  async selectText(elementIndex, text, options = {}) {
    this._checkCancelled();
    const { cdp, objectId } = await this.resolveNodeObject(elementIndex);
    const res = await cdp.send("Runtime.callFunctionOn", {
      objectId,
      returnByValue: true,
      arguments: [
        { value: String(text) },
        { value: options.prefix ?? "" },
        { value: options.suffix ?? "" },
        { value: options.selectionType ?? "text" },
      ],
      functionDeclaration: `function(target, prefix, suffix, selType) {
        this.focus?.();
        const full = ("value" in this && typeof this.value === "string") ? this.value : (this.textContent || "");
        const pos = full.indexOf(prefix + target + suffix);
        if (pos === -1) return { ok: false, error: "Text not found in element" };
        const start = pos + prefix.length;
        const end = start + target.length;
        const s = selType === "cursor_after" ? end : start;
        const e = selType === "text" ? end : s;
        if (typeof this.setSelectionRange === "function") {
          this.setSelectionRange(s, e);
          return { ok: true };
        }
        return { ok: false, error: "Element does not support setSelectionRange" };
      }`,
    });
    if (!res.result?.value?.ok) throw new Error(res.result?.value?.error || "selectText failed");
  }

  async performSecondaryAction(elementIndex, action) {
    const norm = String(action).toLowerCase();
    if (norm === "contextmenu" || norm === "showmenu") return this.click(elementIndex, { mouseButton: "right" });
    if (norm === "focus") return this.focusElement(elementIndex);
    if (norm === "expand" || norm === "collapse" || norm === "press") return this.click(elementIndex);
    throw new Error(`Unsupported browser secondary action: "${action}"`);
  }

  async screenshot() {
    this._checkCancelled();
    const buf = await this.page.screenshot({ type: "png" });
    return new Uint8Array(buf);
  }

  async goto(url) {
    this._checkCancelled();
    await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await this.settle(200);
    await this.updatePipThumbnail();
  }

  async back() {
    this._checkCancelled();
    await this.page.goBack({ waitUntil: "domcontentloaded", timeout: 15_000 });
    await this.settle(200);
    await this.updatePipThumbnail();
  }

  async forward() {
    this._checkCancelled();
    await this.page.goForward({ waitUntil: "domcontentloaded", timeout: 15_000 });
    await this.settle(200);
    await this.updatePipThumbnail();
  }

  async reload() {
    this._checkCancelled();
    await this.page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
    await this.settle(200);
    await this.updatePipThumbnail();
  }

  async focus() {
    await this.page.bringToFront().catch(() => {});
  }

  async markDeliverable() {
    this.marked = "deliverable";
  }

  async markHandoff() {
    this.marked = "handoff";
  }

  async close() {
    await this.hudClient?.pipRemove?.(this.presentationId).catch(() => {});
    await this.page.close();
  }

  async info() {
    return {
      id: this.id,
      providerTabId: this.id,
      browserId: this.browserId,
      title: await this.page.title().catch(() => ""),
      url: this.page.url(),
      marked: this.marked,
    };
  }
}

/**
 * Chrome Extension Tab (`chrome` backend via MV3 extension + `chrome.debugger` 1.3):
 * Colored Tab Groups, dynamic SVG favicon pointer/dots,
 * background auto-mute, non-activating CDP input, and 240Hz in-page simulated cursor!
 */
export class ChromeExtensionTab {
  constructor({ id, providerTabId, browserId = "chrome", bridge, hudClient }) {
    this.id = id;
    this.providerTabId = providerTabId;
    this.browserId = browserId;
    this.bridge = bridge;
    this.hudClient = hudClient || null;
    this.elementMap = new Map();
    this.marked = null;
    this.origin = "agent";
    this.sessionId = browserSession.getStore() || "default";
  }

  get presentationId() {
    return `browser:${this.id}`;
  }

  _checkCancelled() {
    this.hudClient?.checkNotCancelled?.();
  }

  async cdp(cdpMethod, cdpParams = {}) {
    this._checkCancelled();
    return this.bridge.call("cdp", {
      sessionId: this.sessionId, providerTabId: this.providerTabId,
      cdpMethod,
      cdpParams,
    });
  }

  async updatePipThumbnail({ title } = {}) {
    if (!this.hudClient?.hudEnabled) return;
    try {
      const [shot, meta] = await Promise.all([
        this.bridge.call("captureScreenshot", { sessionId: this.sessionId, providerTabId: this.providerTabId, format: "jpeg", quality: 76 }),
        this.bridge.call("getTabMeta", { sessionId: this.sessionId, providerTabId: this.providerTabId }),
      ]);
      await this.hudClient.pipUpsert({
        presentationId: this.presentationId,
        mode: "chrome",
        title: title || truncate(meta.title || meta.url || "Chrome", 34),
        base64: shot.data,
      });
    } catch {
      return; // tab closed
    }
    // The card is live (like Codex): keep streaming frames while the agent works on this tab.
    this._lastActionAt = Date.now();
    this._startLivePreview();
  }

  /** Streams ~4 fps downscaled frames into this tab's card. Runs while the agent keeps acting on
   *  the tab (stops 60 s after its last action), during a user takeover (up to 15 min), and ends
   *  at turn end, tab close or the first capture error. Frames never reorder or reopen cards. */
  _startLivePreview() {
    if (this._live || !this.hudClient?.pipFrame) return;
    this._live = true;
    const frameMs = Number(process.env.ONEACT_PREVIEW_FRAME_MS) || 333;
    const loop = async () => {
      while (this._live) {
        const started = Date.now();
        const idleLimit = this._takeoverMessage ? 15 * 60_000 : 60_000;
        if (started - this._lastActionAt > idleLimit) break;
        try {
          if (this._takeoverMessage) {
            const state = await this.bridge.call("takeoverStatus", { sessionId: this.sessionId, providerTabId: this.providerTabId });
            if (state.status !== "pending") { this._takeoverMessage = null; this._lastActionAt = Date.now(); }
          }
          const shot = await this.bridge.call("captureScreenshot", {
            // Same full-viewport capture as the action snapshots (no clip/scale): mixing two capture
            // geometries made the card jump between sizes and showed blank margins.
            sessionId: this.sessionId, providerTabId: this.providerTabId, format: "jpeg", quality: 60,
          });
          if (!this._live) break;
          await this.hudClient.pipFrame({ presentationId: this.presentationId, base64: shot.data });
        } catch {
          break; // tab closed or no longer claimed
        }
        await new Promise((r) => setTimeout(r, Math.max(30, frameMs - (Date.now() - started))));
      }
      this._live = false;
    };
    loop();
  }

  stopPreviewRefresh() {
    this._live = false;
    this._takeoverMessage = null;
  }

  async captureAXTree() {
    const [{ nodes }, meta] = await Promise.all([
      this.cdp("Accessibility.getFullAXTree"),
      this.bridge.call("getTabMeta", { sessionId: this.sessionId, providerTabId: this.providerTabId }),
    ]);
    const text = serializeAXTree({
      tabId: this.id,
      title: meta.title,
      url: meta.url,
      nodes,
      elementMap: this.elementMap,
    });
    await this.updatePipThumbnail();
    return text;
  }

  async getElementCenter(elementIndex) {
    const entry = this.elementMap.get(elementIndex);
    if (!entry) throw new Error(`Element index ${elementIndex} not found in tab ${this.id}. Call getAXState() first.`);
    await this.cdp("DOM.scrollIntoViewIfNeeded", { backendNodeId: entry.backendDOMNodeId }).catch(() => {});
    const { model } = await this.cdp("DOM.getBoxModel", { backendNodeId: entry.backendDOMNodeId });
    const q = model.content || model.border;
    return [(q[0] + q[2] + q[4] + q[6]) / 4, (q[1] + q[3] + q[5] + q[7]) / 4];
  }

  async resolveNodeObject(elementIndex) {
    const entry = this.elementMap.get(elementIndex);
    if (!entry) throw new Error(`Element index ${elementIndex} not found in tab ${this.id}.`);
    await this.cdp("DOM.scrollIntoViewIfNeeded", { backendNodeId: entry.backendDOMNodeId }).catch(() => {});
    const { object } = await this.cdp("DOM.resolveNode", { backendNodeId: entry.backendDOMNodeId });
    if (!object?.objectId) throw new Error(`Element ${elementIndex} detached.`);
    return { objectId: object.objectId };
  }

  async focusElement(elementIndex) {
    if (elementIndex === null || elementIndex === undefined) return;
    const { objectId } = await this.resolveNodeObject(elementIndex);
    await this.cdp("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: `function() { this.scrollIntoView?.({ block: "center" }); this.focus?.(); }`,
    });
  }

  async _tabMeta() {
    return this.bridge.call("getTabMeta", { sessionId: this.sessionId, providerTabId: this.providerTabId }).catch(() => null);
  }

  /**
   * If an input started a navigation (URL changed or the tab began loading within ~0.7 s),
   * wait for it to finish (<= 10 s) so the next observation shows the new page.
   */
  async _settleNavigation(before) {
    const start = Date.now();
    let navigating = false;
    while (Date.now() - start < 700) {
      const meta = await this._tabMeta();
      if (!meta) return;
      if (meta.status === "loading" || (before && meta.url !== before.url)) {
        navigating = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!navigating) return;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const meta = await this._tabMeta();
      if (!meta || meta.status === "complete") break;
      await new Promise((r) => setTimeout(r, 150));
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  async click(target, options = {}) {
    this._checkCancelled();
    let x, y;
    if (Array.isArray(target)) [x, y] = [Number(target[0]), Number(target[1])];
    else if (Number.isInteger(target)) [x, y] = await this.getElementCenter(target);
    else throw new TypeError("click target must be elementIndex or [x, y]");
    const beforeNav = await this._tabMeta();

    // Animate 240Hz cursor in Chrome if user is observing this tab (zero-wait if background!)
    await this.bridge.call("moveCursor", { sessionId: this.sessionId, providerTabId: this.providerTabId, x, y, pulseClick: true }).catch(() => {});

    const button = normalizeMouseButton(options.mouseButton);
    const clickCount = options.clickCount ?? 1;
    await this.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await this.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount });
    if (options.durationMs) await new Promise((r) => setTimeout(r, Math.min(options.durationMs, 30_000)));
    await this.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount });
    await new Promise((r) => setTimeout(r, 180));
    await this._settleNavigation(beforeNav);
    await this.updatePipThumbnail();
  }

  async drag(from, to) {
    this._checkCancelled();
    const [fx, fy] = [Number(from[0]), Number(from[1])];
    const [tx, ty] = [Number(to[0]), Number(to[1])];
    await this.bridge.call("moveCursor", { sessionId: this.sessionId, providerTabId: this.providerTabId, x: fx, y: fy }).catch(() => {});
    await this.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: fx, y: fy });
    await this.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: fx, y: fy, button: "left", clickCount: 1 });
    await this.bridge.call("moveCursor", { sessionId: this.sessionId, providerTabId: this.providerTabId, x: tx, y: ty }).catch(() => {});
    await this.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: tx, y: ty, buttons: 1 });
    await this.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: tx, y: ty, button: "left", clickCount: 1 });
    await new Promise((r) => setTimeout(r, 180));
    await this.updatePipThumbnail();
  }

  async scroll(target, direction, pages = 1) {
    this._checkCancelled();
    let x = 400, y = 300;
    if (Array.isArray(target)) [x, y] = [Number(target[0]), Number(target[1])];
    else if (Number.isInteger(target)) [x, y] = await this.getElementCenter(target);
    let dx = 0, dy = 0;
    const amt = Math.round(640 * Number(pages));
    switch (String(direction).toLowerCase()) {
      case "down": case "d": dy = amt; break;
      case "up": case "u": dy = -amt; break;
      case "right": case "r": dx = amt; break;
      case "left": case "l": dx = -amt; break;
      default: throw new Error(`Invalid direction: ${direction}`);
    }
    let scrolled=false;
    try {const result=await this.cdp("Runtime.evaluate",{expression:scrollExpression(x,y,dx,dy),returnByValue:true});scrolled=result.result?.value===true;}catch{}
    if(!scrolled) await this.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: dx, deltaY: dy });
    await new Promise((r) => setTimeout(r, 160));
    await this.updatePipThumbnail();
  }

  async setValue(elementIndex, value) {
    this._checkCancelled();
    const { objectId } = await this.resolveNodeObject(elementIndex);
    await this.cdp("Runtime.callFunctionOn", {
      objectId,
      arguments: [{ value: String(value) }],
      functionDeclaration: `function(val) {
        this.focus?.();
        if (this.isContentEditable) this.textContent = val;
        else if ("value" in this) this.value = val;
        this.dispatchEvent(new Event("input", { bubbles: true }));
        this.dispatchEvent(new Event("change", { bubbles: true }));
      }`,
    });
    await new Promise((r) => setTimeout(r, 140));
    await this.updatePipThumbnail();
  }

  async typeText(elementIndex, text) {
    this._checkCancelled();
    await this.focusElement(elementIndex);
    await this.cdp("Input.insertText", { text: String(text) });
    await new Promise((r) => setTimeout(r, 140));
    await this.updatePipThumbnail();
  }

  async paste(elementIndex, text) {
    await this.typeText(elementIndex, text);
  }

  async pressKey(elementIndex, key) {
    this._checkCancelled();
    await this.focusElement(elementIndex);
    const k = translateKeyChord(key);
    const parts = k.split("+");
    const main = parts[parts.length - 1];
    const beforeNav = main === "Enter" ? await this._tabMeta() : null;
    let modifiers = 0;
    for (const p of parts.slice(0, -1)) {
      if (p === "Alt") modifiers |= 1;
      if (p === "Control") modifiers |= 2;
      if (p === "Meta") modifiers |= 4;
      if (p === "Shift") modifiers |= 8;
    }
    const keyMap = { Enter: { key: "Enter", code: "Enter", keyCode: 13 }, Tab: { key: "Tab", code: "Tab", keyCode: 9 }, Escape: { key: "Escape", code: "Escape", keyCode: 27 }, Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 } };
    const info = keyMap[main] || { key: main, code: main.length === 1 ? `Key${main.toUpperCase()}` : main, keyCode: main.charCodeAt(0) };
    await this.cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", key: info.key, code: info.code, windowsVirtualKeyCode: info.keyCode, modifiers });
    if (main === "Enter") await this.cdp("Input.dispatchKeyEvent", { type: "char", text: "\r", unmodifiedText: "\r", modifiers });
    await this.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: info.key, code: info.code, windowsVirtualKeyCode: info.keyCode, modifiers });
    await new Promise((r) => setTimeout(r, 180));
    if (beforeNav) await this._settleNavigation(beforeNav);
    await this.updatePipThumbnail();
  }

  async selectText(elementIndex, text, options = {}) {
    const { objectId } = await this.resolveNodeObject(elementIndex);
    await this.cdp("Runtime.callFunctionOn", {
      objectId,
      arguments: [{ value: String(text) }, { value: options.prefix ?? "" }, { value: options.suffix ?? "" }, { value: options.selectionType ?? "text" }],
      functionDeclaration: `function(t, pre, suf, sel) {
        this.focus?.();
        const full = this.value ?? this.textContent ?? "";
        const i = full.indexOf(pre + t + suf);
        if (i !== -1 && this.setSelectionRange) {
          const s = i + pre.length, e = s + t.length;
          this.setSelectionRange(sel === "cursor_after" ? e : s, sel === "text" ? e : (sel === "cursor_after" ? e : s));
        }
      }`,
    });
  }

  async performSecondaryAction(elementIndex, action) {
    if (String(action).toLowerCase() === "contextmenu") return this.click(elementIndex, { mouseButton: "right" });
    return this.click(elementIndex);
  }

  async screenshot() {
    const res = await this.bridge.call("captureScreenshot", { sessionId: this.sessionId, providerTabId: this.providerTabId, format: "png" });
    return new Uint8Array(Buffer.from(res.data, "base64"));
  }

  async goto(url) {
    await this.bridge.call("navigate", { sessionId: this.sessionId, providerTabId: this.providerTabId, url });
    await this.updatePipThumbnail();
  }

  async back() {
    const beforeNav = await this._tabMeta();
    await this.cdp("Runtime.evaluate", { expression: "history.back()" });
    await new Promise((r) => setTimeout(r, 300));
    await this._settleNavigation(beforeNav);
    await this.updatePipThumbnail();
  }

  async forward() {
    const beforeNav = await this._tabMeta();
    await this.cdp("Runtime.evaluate", { expression: "history.forward()" });
    await new Promise((r) => setTimeout(r, 300));
    await this._settleNavigation(beforeNav);
    await this.updatePipThumbnail();
  }

  async reload() {
    await this.cdp("Page.reload");
    await new Promise((r) => setTimeout(r, 350));
    await this.updatePipThumbnail();
  }

  async focus() {
    await this.bridge.call("focusTab", { sessionId: this.sessionId, providerTabId: this.providerTabId });
  }

  async markDeliverable() {
    this.marked = "deliverable";
    await this.bridge.call("markTab", { sessionId: this.sessionId, providerTabId: this.providerTabId, kind: "deliverable" });
  }

  async markHandoff() {
    this.marked = "handoff";
    await this.bridge.call("markTab", { sessionId: this.sessionId, providerTabId: this.providerTabId, kind: "handoff" });
  }

  async close() {
    this.stopPreviewRefresh();
    await this.hudClient?.pipRemove?.(this.presentationId).catch(() => {});
    return this.bridge.call("closeTab", { sessionId: this.sessionId, providerTabId: this.providerTabId });
  }

  async requestUserTakeover(reason="other", message) {
    if(!["authentication","captcha","user_requested","other"].includes(reason))throw new Error("Invalid takeover reason");
    message ||= reason==='authentication'?'需要你登录':reason==='captcha'?'需要你完成验证码':'需要你处理';
    await this.bridge.call('requestUserTakeover',{sessionId:this.sessionId,providerTabId:this.providerTabId,reason,message});
    this.marked='handoff';this._takeoverMessage=message;await this.updatePipThumbnail({title:message});
    await this.hudClient?.request?.('pip_takeover',{presentationId:this.presentationId,message});
    // The user must act now (login, captcha): bring that exact tab and its Chrome window to the
    // front so they see it immediately. Opt out with ONEACT_TAKEOVER_AUTO_FOCUS=0.
    if(process.env.ONEACT_TAKEOVER_AUTO_FOCUS!=='0')await this.focus().catch(()=>{});
    return {status:'pending',message};
  }
  async waitForUserTakeover({timeoutMs=120000}={}) {
    const end=Date.now()+Math.max(0,Number(timeoutMs));
    do {
      let state;
      try {state=await this.bridge.call('takeoverStatus',{sessionId:this.sessionId,providerTabId:this.providerTabId});}
      catch(error) {if(/claim|No tab|Invalid tab/i.test(error.message))return {status:'cancelled',url:(await this._tabMeta())?.url || ''};throw error;}
      const meta=await this._tabMeta();
      if(state.status!=='pending')return {status:state.status,url:meta?.url || ''};
      if(Date.now()>=end)return {status:'timeout',url:meta?.url || ''};
      await new Promise(r=>setTimeout(r,500));
    }while(true);
  }

  async info() {
    const meta = await this.bridge.call("getTabMeta", { sessionId: this.sessionId, providerTabId: this.providerTabId });
    return { ...meta, browserId: "chrome", marked: this.marked };
  }
}

export class BrowserRuntime {
  constructor({ hudClient = null, extensionBridgeOptions = {} } = {}) {
    this.hudClient = hudClient;
    this.browsers = new Map();
    this.tabs = new Map(); // tabId -> PlaywrightManagedTab | ChromeExtensionTab
    this.nextTabSeq = 1;
    this.extensionBridge = new ChromeExtensionBridge(extensionBridgeOptions);
    this.extensionBridge.expectsReconnect = () =>
      inspectChromeExtensionProfiles(this.extensionBridge.extensionDir).enabled;
    this.extensionBridge.start();

    this.extensionBridge.onEvent((event, data) => {
      if(event === "user_takeover_done") {
        const tab=this.tabs.get(`chrome-tab-${data.tabId}`);
        if(tab)void this.hudClient?.request?.('pip_takeover_complete',{presentationId:tab.presentationId}).catch(()=>{});
      }
      if(event === "hello") void this.extensionBridge.call('listTabs').then(infos=>{
        for(const info of infos)if(info.sessionControlled && !this.tabs.has(info.id)){
          const tab=new ChromeExtensionTab({id:info.id,providerTabId:info.providerTabId,bridge:this.extensionBridge,hudClient:this.hudClient});
          tab.origin=info.origin;tab.sessionId=info.sessionId;tab.marked=info.marked;this.tabs.set(tab.id,tab);
        }
      }).catch(()=>{});
      if (event === "tabDetached" && data.reason === "canceled_by_user") {
        // Debugger detach banner Cancel interrupts current turn cleanly
        if (this.hudClient) this.hudClient.cancelled = true;
      }
    });

    // Wire PiP card click / Focus button -> focus the real tab WITHOUT stopping AI
    // For headless IAB tabs with no visible OS window, toggle PiP size (200pt <-> 400pt) for immediate feedback.
    this.hudClient?.onPipFocus?.(async ({ presentationId, takeoverDone }) => {
      if (!presentationId?.startsWith("browser:")) return;
      const tabId = presentationId.slice("browser:".length);
      const tab = this.tabs.get(tabId);
      if (!tab) return;
      if (tab instanceof ChromeExtensionTab) {
        if(takeoverDone) {await tab.bridge.call("completeTakeover",{sessionId:tab.sessionId,providerTabId:tab.providerTabId});return;}
        await tab.focus().catch(() => {});
      } else if (tab instanceof PlaywrightManagedTab) {
        const isVisible = Boolean(this.browsers.get(tab.browserId)?.visible);
        if (isVisible) {
          await tab.focus().catch(() => {});
        } else {
          await this.hudClient?.pipToggleSize?.().catch(() => {});
        }
      }
    });
  }

  chromeExtensionUnavailableError() {
    return new Error(
      `Cannot communicate with the 1Act Chrome Extension (${this.extensionBridge.bridgeUrl}). ` +
        `To control your real Chrome browser without silent headless fallback: ` +
        `1) Open chrome://extensions in Google Chrome, ` +
        `2) Enable "Developer mode", ` +
        `3) Click "Load unpacked" and select ${this.extensionBridge.extensionDir} (supports automatic hot-reload).`
    );
  }

  /**
   * Fail closed when the extension is missing, but give an installed extension time to reconnect:
   * Chrome suspends its idle MV3 worker and only wakes it on the keepalive alarm (>= 30 s).
   */
  async assertChromeExtensionConnected() {
    if (this.extensionBridge.isConnected) return;
    let installed = false;
    try {
      installed = Boolean(this.extensionBridge.expectsReconnect());
    } catch {
      installed = false;
    }
    if (installed && this.extensionBridge.reconnectGraceMs > 0) {
      await this.extensionBridge.waitForConnection(this.extensionBridge.reconnectGraceMs);
    }
    if (!this.extensionBridge.isConnected) {
      throw this.chromeExtensionUnavailableError();
    }
  }

  async checkAvailability({probeMs=0} = {}) {
    const execPath = findChromiumExecutable();
    const profileCheck = inspectChromeExtensionProfiles(this.extensionBridge.extensionDir);
    if(probeMs && !this.extensionBridge.isConnected && profileCheck.enabled) await this.extensionBridge.waitForConnection(probeMs).catch(()=>{});
    return {
      chromeExtensionReconnecting: !this.extensionBridge.isConnected && profileCheck.enabled,
      executablePath: execPath || null,
      chromeExtensionConnected: this.extensionBridge.isConnected,
      chromeExtensionInfo: this.extensionBridge.extensionInfo,
      chromeExtensionBridgeUrl: this.extensionBridge.bridgeUrl,
      chromeExtensionPath: this.extensionBridge.extensionDir,
      chromeExtensionProfileCheck: profileCheck,
    };
  }

  async listBrowsers() {
    const avail = await this.checkAvailability();
    return [
      {
        id: "chrome",
        name: avail.chromeExtensionConnected
          ? "Google Chrome (1Act Extension Connected)"
          : "Google Chrome (1Act Extension Not Connected)",
        family: "chrome",
        type: "extension",
        available: this.extensionBridge.isConnected,
        extensionPath: avail.chromeExtensionPath,
        bridgeUrl: avail.chromeExtensionBridgeUrl,
        extensionInstalled: avail.chromeExtensionProfileCheck.installed,
        extensionEnabled: avail.chromeExtensionProfileCheck.enabled,
      },
      {
        id: "iab",
        name: "Managed Chromium (IAB)",
        family: "chromium",
        type: "iab",
        available: Boolean(avail.executablePath),
      },
    ];
  }

  normalizeBrowserId(browserId) {
    // Default to "chrome" when omitted; Playwright managed browser is ONLY used when caller explicitly passes "iab".
    const raw = String(browserId || "chrome").trim().toLowerCase();
    if (!raw || raw === "chrome" || raw === "google-chrome") return "chrome";
    if (raw === "iab" || raw === "chromium") return "iab";
    return raw;
  }

  async nameSession(browserId, name) {
    const id = this.normalizeBrowserId(browserId);
    if (id === "chrome") {
      await this.assertChromeExtensionConnected();
      await this.extensionBridge.call("nameSession", { sessionId: browserSession.getStore() || "default", name });
    }
  }

  async ensurePlaywrightBrowser(browserId, { visible = false } = {}) {
    const id = this.normalizeBrowserId(browserId);
    if (id === "chrome") {
      // Strict fail-closed policy: NEVER launch headless Playwright Chromium for "chrome"!
      await this.assertChromeExtensionConnected();
      throw new Error('Internal error: "chrome" must route exclusively through ChromeExtensionBridge.');
    }
    if (id !== "iab") {
      throw new Error(`Unsupported browser "${browserId}". Use "chrome" (default, via Chrome Extension) or "iab" (explicit managed Chromium).`);
    }

    const existing = this.browsers.get(id);
    if (existing && existing.context) return existing;

    const executablePath = findChromiumExecutable();
    if (!executablePath) throw new Error("No Chromium/Chrome binary found for explicit IAB mode.");
    const browser = await chromium.launch({ executablePath, headless: !visible });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const entry = { id, browser, context, type: "iab", visible };
    this.browsers.set(id, entry);
    return entry;
  }

  _syncExistingPages(browserId, context) {
    for (const page of context.pages()) {
      const already = [...this.tabs.values()].find((t) => t.page === page);
      if (!already) {
        const tid = `tab-${this.nextTabSeq++}`;
        const managed = new PlaywrightManagedTab({
          id: tid,
          browserId,
          page,
          hudClient: this.hudClient,
          runtime: this,
          onClosed: (closedId) => this.tabs.delete(closedId),
        });
        this.tabs.set(tid, managed);
      }
    }
  }

  async createTab(browserId, url, options = {}) {
    const id = this.normalizeBrowserId(browserId);

    // Strict fail-closed policy for "chrome" (also the default when browserId is omitted!)
    if (id === "chrome") {
      await this.assertChromeExtensionConnected();
      const created = await this.extensionBridge.call("createTab", {
        sessionId: browserSession.getStore() || "default",
        sessionName: options.sessionName,
        url: url || "about:blank",
      });
      const tab = new ChromeExtensionTab({
        id: created.id,
        providerTabId: created.providerTabId,
        browserId: "chrome",
        bridge: this.extensionBridge,
        hudClient: this.hudClient,
      });
      this.tabs.set(tab.id, tab);
      if (url) await new Promise((r) => setTimeout(r, 450));
      return tab;
    }

    // Explicit "iab" managed browser only
    const visible = options.visible ?? false;
    const entry = await this.ensurePlaywrightBrowser(id, { visible });
    const page = await entry.context.newPage();
    const tid = `tab-${this.nextTabSeq++}`;
    const managed = new PlaywrightManagedTab({
      id: tid,
      browserId: id,
      page,
      hudClient: this.hudClient,
      runtime: this,
      onClosed: (closedId) => this.tabs.delete(closedId),
    });
    this.tabs.set(tid, managed);
    if (url) {
      await managed.goto(url);
    }
    return managed;
  }

  async claimChromeTab(providerTabId) {
    await this.assertChromeExtensionConnected();
    const claimed = await this.extensionBridge.call("claimTab", {
      sessionId: browserSession.getStore() || "default",
      providerTabId: Number(providerTabId),
    });
    const tab = new ChromeExtensionTab({
      id: claimed.id,
      providerTabId: claimed.providerTabId,
      browserId: "chrome",
      bridge: this.extensionBridge,
      hudClient: this.hudClient,
    });
    tab.origin = claimed.origin || "user";
    tab.marked = claimed.marked || null;
    this.tabs.set(tab.id, tab);
    return tab;
  }

  async listTabs(browserFilter) {
    const normFilter = browserFilter ? this.normalizeBrowserId(browserFilter) : null;
    if (normFilter === "chrome") {
      await this.assertChromeExtensionConnected();
    }

    const infos = [];
    if ((!normFilter || normFilter === "chrome") && this.extensionBridge.isConnected) {
      const extTabs = await this.extensionBridge.call("listTabs").catch(() => []);
      for (const t of extTabs) {
        infos.push({ ...t, browserId: "chrome" });
      }
    }

    for (const [bid, entry] of this.browsers) {
      if (!normFilter || bid === normFilter) this._syncExistingPages(bid, entry.context);
    }
    for (const tab of this.tabs.values()) {
      if (tab instanceof ChromeExtensionTab) continue;
      if (normFilter && tab.browserId !== normFilter) continue;
      infos.push(await tab.info());
    }
    return infos;
  }

  async getTab(reference, { browser } = {}) {
    const normBrowser = browser ? this.normalizeBrowserId(browser) : null;
    if (normBrowser === "chrome") {
      await this.assertChromeExtensionConnected();
    }

    if (typeof reference === "string") {
      const existing = this.tabs.get(reference);
      if (existing && (!normBrowser || existing.browserId === normBrowser)) {
        if(existing instanceof ChromeExtensionTab) return this.claimChromeTab(existing.providerTabId);
        if(existing.sessionId && existing.sessionId!==(browserSession.getStore() || "default"))throw new Error("Tab belongs to another session");
        return existing;
      }

      // Support claiming an existing Chrome tab by numeric providerTabId or "chrome-tab-<id>"
      const chromeMatch = reference.match(/^(?:chrome-tab-)?(\d+)$/);
      if (chromeMatch && (!normBrowser || normBrowser === "chrome")) {
        await this.assertChromeExtensionConnected();
        return this.claimChromeTab(Number(chromeMatch[1]));
      }
      throw new Error(`Tab "${reference}" not found.`);
    }

    if (reference && typeof reference === "object" && "url" in reference) {
      const targetUrl = String(reference.url);
      const matches = [];
      for (const tab of this.tabs.values()) {
        if (normBrowser && tab.browserId !== normBrowser) continue;
        if(tab.sessionId && tab.sessionId!==(browserSession.getStore() || "default"))continue;
        const info = await tab.info().catch(() => null);
        if (info?.url === targetUrl) matches.push(tab);
      }
      if (matches.length === 1) return matches[0] instanceof ChromeExtensionTab ? this.claimChromeTab(matches[0].providerTabId) : matches[0];
      if (matches.length > 1) throw new Error(`Ambiguous URL "${targetUrl}": matched ${matches.length} tabs.`);

      // Also check unclaimed real Chrome tabs (wait for an installed extension to reconnect)
      if ((!normBrowser || normBrowser === "chrome") && !this.extensionBridge.isConnected) {
        await this.assertChromeExtensionConnected().catch(() => {});
      }
      if ((!normBrowser || normBrowser === "chrome") && this.extensionBridge.isConnected) {
        const extTabs = await this.extensionBridge.call("listTabs").catch(() => []);
        const extMatches = extTabs.filter((t) => t.url === targetUrl);
        if (extMatches.length === 1) return this.claimChromeTab(extMatches[0].providerTabId);
        if (extMatches.length > 1) {
          throw new Error(`Ambiguous URL "${targetUrl}": matched ${extMatches.length} Chrome tabs.`);
        }
      }
      throw new Error(`No open tab matches exact URL "${targetUrl}".`);
    }

    throw new TypeError("getTab requires a tab ID string or { url } reference.");
  }

  /**
   * `turn_ended` browser cleanup:
   * - Removes Browser Use PiP cards immediately
   * - Optionally closes unmarked temporary tabs when closeUnmarked=true
   */
  async handleTurnEnded({ closeUnmarked = true, status = "completed" } = {}) {
    for (const [tid, tab] of Array.from(this.tabs.entries())) {
      if (tab.sessionId && tab.sessionId !== (browserSession.getStore() || "default")) continue;
      if (tab.marked === "handoff") continue;
      tab.stopPreviewRefresh?.(); // live frames must not keep running into a completed card
      if (status === "completed") await this.hudClient?.pipComplete?.(tab.presentationId).catch(() => {});
      else await this.hudClient?.pipRemove?.(tab.presentationId).catch(() => {});
      if (closeUnmarked && tab instanceof PlaywrightManagedTab && tab.origin === "agent" && !tab.marked) {
        await tab.close().catch(() => {});
        this.tabs.delete(tid);
      }
      if(tab instanceof PlaywrightManagedTab && closeUnmarked){
        if(tab.marked==="deliverable")tab.origin="user";
        tab.marked=null;
      }
    }
    if (closeUnmarked && this.extensionBridge.isConnected) {
      const result = await this.extensionBridge.call("turnEnded");
      for(const id of [...result.closedTabIds || [], ...result.releasedTabIds || []])this.tabs.delete(`chrome-tab-${id}`);
      for(const tab of this.tabs.values())if(tab.sessionId===(browserSession.getStore() || "default"))tab.marked=null;
    }
  }

  async closeAll() {
    for (const tab of this.tabs.values()) {
      await this.hudClient?.pipRemove?.(tab.presentationId).catch(() => {});
    }
    for (const [, entry] of this.browsers) {
      try {
        if (entry.type === "cdp-attached") await entry.browser?.close();
        else if (entry.type === "cdp-persistent") await entry.context?.close();
        else await entry.browser?.close();
      } catch {
        // ignore
      }
    }
    this.browsers.clear();
    this.tabs.clear();
    this.extensionBridge.close();
  }
}
