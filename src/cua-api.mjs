import { pageExpression } from './page-expressions.mjs';
import fs from "node:fs";
import { createSkillRegistry } from "./skill-registry.mjs";
import path from "node:path";
import { AXDiffTracker } from "./ax-diff.mjs";
import { CORE_DOCUMENTATION } from "./instructions.mjs";

/**
 * Create the unified `cua` API surface for 1Act Computer Use & Browser Use.
 */
export function createCuaApi({
  macClient,
  browserRuntime,
  nodeRepl,
  screenshotDir,
  runtimeDir,
  surfaces = { computer: true, browser: true },
}) {
  const diffTracker = new AXDiffTracker();
  let docEmitted = false;
  let browserDocEmitted = false;

  const ensureDocEmitted = () => {
    if (!docEmitted) {
      docEmitted = true;
      nodeRepl.write(CORE_DOCUMENTATION);
    }
  };

  const maybeEmitText = (text, options) => {
    ensureDocEmitted();
    if (options?.emit !== false) {
      nodeRepl.write(text);
    }
  };

  const maybeEmitJson = (value, options) => {
    ensureDocEmitted();
    if (options?.emit !== false) {
      nodeRepl.write(JSON.stringify(value, null, 2));
    }
  };

  const maybeEmitImage = async (bytes, options) => {
    ensureDocEmitted();
    if (options?.emit !== false) {
      await nodeRepl.emitImage(bytes);
    }
  };

  const bindMacApp = (bundleId) => {
    const diffKey = `app:${bundleId}`;

    const fetchState = async (options = {}, includeScreenshot = false) => {
      const screenshotPath = includeScreenshot
        ? path.join(screenshotDir, `app-${bundleId.replace(/[^a-zA-Z0-9.-]/g, "_")}-${Date.now()}.png`)
        : undefined;
      const res = await macClient.getAppState(bundleId, {
        includeScreenshot,
        screenshotPath,
      });
      const formatted = diffTracker.format(diffKey, res.text, {
        disableDiffing: Boolean(options?.disableDiffing),
      });
      let screenshotBytes;
      if (includeScreenshot && res.screenshotPath && fs.existsSync(res.screenshotPath)) {
        screenshotBytes = new Uint8Array(fs.readFileSync(res.screenshotPath));
      }
      return { formatted, screenshotBytes, raw: res };
    };

    return {
      readonly_appId: bundleId,
      get id() {
        return bundleId;
      },
      async getAXState(options) {
        const { formatted } = await fetchState(options, false);
        maybeEmitText(formatted, options);
        return formatted;
      },
      async getScreenshot(options) {
        const { screenshotBytes, raw } = await fetchState({ disableDiffing: false }, true);
        if (!screenshotBytes) {
          throw new Error(
            `Screenshot unavailable for ${bundleId}: ${raw?.screenshotError || "capture failed. Verify screen capture in 1Act setup."}`
          );
        }
        await maybeEmitImage(screenshotBytes, options);
        return screenshotBytes;
      },
      async getAXStateAndScreenshot(options) {
        const { formatted, screenshotBytes } = await fetchState(options, true);
        maybeEmitText(formatted, options);
        if (screenshotBytes) {
          await maybeEmitImage(screenshotBytes, options);
          return { state: formatted, screenshot: screenshotBytes };
        }
        return { state: formatted };
      },
      async click(target, options) {
        await macClient.click(bundleId, target, options);
      },
      async drag(from, to, options) {
        await macClient.drag(bundleId, from, to, options);
      },
      async scroll(target, direction, distance = 1, options) {
        await macClient.scroll(bundleId, target, direction, distance, options);
      },
      async paste(text, options) {
        await macClient.paste(bundleId, text, options);
      },
      async pressKey(key, options) {
        await macClient.pressKey(bundleId, key, options);
      },
      async typeText(text, options) {
        if (options !== undefined && (options === null || typeof options !== "object" || Array.isArray(options))) {
          throw new Error("On macOS, typeText() types at current focus without elementIndex. Use click(idx) or setValue(idx, val) first.");
        }
        await macClient.typeText(bundleId, text, options);
      },
      async selectText(elementIndex, text, options) {
        await macClient.selectText(bundleId, elementIndex, text, options);
      },
      async setValue(elementIndex, value) {
        await macClient.setValue(bundleId, elementIndex, value);
      },
      async performSecondaryAction(elementIndex, action) {
        await macClient.performSecondaryAction(bundleId, elementIndex, action);
      },
    };
  };

  const bindBrowserTab = (managedTab) => {
    const diffKey = `tab:${managedTab.id}`;

    const validateTabElementIndex = (elementIndex) => {
      if (elementIndex !== null && (!Number.isInteger(elementIndex) || elementIndex < 0)) {
        throw new Error(
          "Browser input requires an element index from the latest AX snapshot, or null to use current focus."
        );
      }
    };

    return {
      get id() {
        return managedTab.id;
      },
      get browserId() {
        return managedTab.browserId;
      },
      get playwright() {
        return managedTab.page;
      },
      /** Evaluates a JS expression in the page (awaits promises) and returns its JSON value. */
      async evaluate(expression, ...args) {
        expression = pageExpression(expression, args);
        if (typeof managedTab.cdp === "function") {
          const res = await managedTab.cdp("Runtime.evaluate", {
            expression: String(expression),
            awaitPromise: true,
            returnByValue: true,
          });
          if (res?.exceptionDetails) {
            throw new Error(`Page evaluation failed: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
          }
          return res?.result?.value;
        }
        if (managedTab.page) return managedTab.page.evaluate(String(expression));
        throw new Error("evaluate is not supported for this tab.");
      },
      async getAXState(options) {
        const fullText = await managedTab.captureAXTree();
        const formatted = diffTracker.format(diffKey, fullText, {
          disableDiffing: Boolean(options?.disableDiffing),
        });
        maybeEmitText(formatted, options);
        return formatted;
      },
      async getScreenshot(options) {
        const bytes = await managedTab.screenshot();
        await maybeEmitImage(bytes, options);
        return bytes;
      },
      async getAXStateAndScreenshot(options) {
        const [fullText, bytes] = await Promise.all([
          managedTab.captureAXTree(),
          managedTab.screenshot(),
        ]);
        const formatted = diffTracker.format(diffKey, fullText, {
          disableDiffing: Boolean(options?.disableDiffing),
        });
        maybeEmitText(formatted, options);
        await maybeEmitImage(bytes, options);
        return { state: formatted, screenshot: bytes };
      },
      async click(target, options) {
        await managedTab.click(target, options);
      },
      async drag(from, to) {
        await managedTab.drag(from, to);
      },
      async scroll(target, direction, pages = 1) {
        await managedTab.scroll(target, direction, pages);
      },
      async paste(elementIndex, text, options) {
        validateTabElementIndex(elementIndex);
        await managedTab.paste(elementIndex, text, options);
      },
      async pressKey(elementIndex, key, options) {
        validateTabElementIndex(elementIndex);
        await managedTab.pressKey(elementIndex, key, options);
      },
      async typeText(elementIndex, text) {
        validateTabElementIndex(elementIndex);
        await managedTab.typeText(elementIndex, text);
      },
      async selectText(elementIndex, text, options) {
        await managedTab.selectText(elementIndex, text, options);
      },
      async setValue(elementIndex, value) {
        await managedTab.setValue(elementIndex, value);
      },
      async performSecondaryAction(elementIndex, action) {
        await managedTab.performSecondaryAction(elementIndex, action);
      },
      async goto(url) {
        await managedTab.goto(url);
      },
      async back() {
        await managedTab.back();
      },
      async forward() {
        await managedTab.forward();
      },
      async reload() {
        await managedTab.reload();
      },
      async focus() {
        await managedTab.focus?.();
      },
      async markDeliverable() {
        await managedTab.markDeliverable?.();
      },
      async markHandoff() {
        await managedTab.markHandoff?.();
      },
      async requestUserTakeover(reason, message) { return managedTab.requestUserTakeover(reason, message); },
      async waitForUserTakeover(options) { return managedTab.waitForUserTakeover(options); },
      async close() {
        diffTracker.reset(diffKey);
        return managedTab.close();
      },
    };
  };

  const cua = {
    user: {
      async openTabs() { return (await browserRuntime.listTabs("chrome")).filter(t => !t.sessionControlled); },
      async claimTab(tab) { return bindBrowserTab(await browserRuntime.claimChromeTab(Number(tab?.providerTabId || String(tab?.id || tab).replace("chrome-tab-", "")))); },
    },
    hud: {
      async attach({ appId, windowId }) {
        if (typeof appId !== "string" || !appId || !Number.isInteger(windowId) || windowId <= 0 || windowId > 0xffffffff) {
          throw new TypeError("hud.attach requires appId and a positive windowId from the app inventory.");
        }
        await macClient.request("pip_attach_host", { appId, windowId });
      },
      async show() {
        await macClient.pipShow();
      },
      async hide() {
        await macClient.pipHide();
      },
      async resize(maxDisplaySize) {
        await macClient.pipResize(maxDisplaySize);
      },
    },
    async turnEnded({ status = "completed", closeUnmarkedTabs = true } = {}) {
      await browserRuntime.handleTurnEnded({ closeUnmarked: closeUnmarkedTabs, status });
      await macClient.turnEnded({ status });
    },
    async rewriteDocumentation() {
      docEmitted = true;
      nodeRepl.write(CORE_DOCUMENTATION);
    },

    async getState(options) {
      const errors = [];
      let apps = [];
      let browsers = [];

      if (surfaces.computer) {
        try {
          apps = await macClient.listApps();
        } catch (err) {
          errors.push(`computer: ${err.message}`);
        }
      }

      if (surfaces.browser) {
        try {
          const browserInfos = await browserRuntime.listBrowsers();
          const allTabs = await browserRuntime.listTabs();
          browsers = browserInfos.map((b) => ({
            ...b,
            tabs: allTabs.filter((t) => t.browserId === b.id),
          }));
        } catch (err) {
          errors.push(`browser: ${err.message}`);
        }
      }

      const state = {
        apps,
        browsers,
        ...(errors.length ? { errors } : {}),
      };
      maybeEmitJson(state, options);
      return state;
    },
  };

  cua.initialize = cua.getState;

  if (surfaces.computer) {
    cua.computer = {
      target: "mac",
      async launch_app({ app }) {
        await macClient.launchApp(app, false);
      },
    };

    cua.listApps = async (options) => {
      const apps = await macClient.listApps();
      maybeEmitJson(apps, options);
      return apps;
    };

    cua.getApp = async (target) => {
      if (typeof target !== "string" || !target.trim()) {
        throw new Error("macOS getApp requires an app name, path, or bundle ID.");
      }
      const res = await macClient.getAppState(target, { includeScreenshot: false });
      const app = bindMacApp(res.app);
      const formatted = diffTracker.format(`app:${res.app}`, res.text, {
        disableDiffing: true,
      });
      maybeEmitText(formatted);
      return app;
    };
  }

  if (surfaces.browser) {
    cua.listBrowsers = async (options) => {
      const list = await browserRuntime.listBrowsers();
      maybeEmitJson(list, options);
      return list;
    };

    cua.getBrowser = async (options = {}) => {
      const id = browserRuntime.normalizeBrowserId(options.id || "chrome");
      const docText = `Selected browser "${id}". Use \`let tab = await cua.createBrowserTab("${id}", url)\` to open a tab, or \`await cua.listTabs({ browser: "${id}" })\` to inspect existing tabs.`;
      ensureDocEmitted();
      if (!browserDocEmitted) {
        browserDocEmitted = true;
        nodeRepl.write(docText);
      }
      return {
        browserId: id,
        async nameSession(name) {
          await browserRuntime.nameSession(id, name);
        },
        async documentation() {
          return docText;
        },
      };
    };

    cua.createBrowserTab = async (browserId, url, options = {}) => {
      const managed = await browserRuntime.createTab(browserId, url, options);
      const tab = bindBrowserTab(managed);
      const fullText = await managed.captureAXTree().catch(error => `Tab: ${managed.id} | Page inspection unavailable: ${error.message}. Ownership and close remain available.`);
      const formatted = diffTracker.format(`tab:${managed.id}`, fullText, {
        disableDiffing: true,
      });
      maybeEmitText(formatted);
      return tab;
    };

    const skillRegistry = createSkillRegistry(async (method, args) => {
      await browserRuntime.assertChromeExtensionConnected();
      return browserRuntime.extensionBridge.call(method, args, { timeoutMs: method === 'mediaDownload' || method === 'skillSave' ? 180_000 : 45_000 });
    }, { runtimeDir: macClient?.runtimeDir || runtimeDir, computerCall: async(id,method,args) => {
      const app=await cua.getApp(id);
      if(!['getAXState','getScreenshot','click','drag','scroll','pressKey','typeText','paste','setValue','selectText'].includes(method))throw new Error('Unsupported App method');
      return app[method](...args);
    }, uiCall:async(method,args)=>{if(method==='ui.preview'){await macClient.pipUpsert(args[0]);return {updated:true};}nodeRepl.write(String(args[0]));return {logged:true};} });
    cua.skills = {
      list() { const result = skillRegistry.list(); maybeEmitJson(result); return result; },
      describe(name) { const result = skillRegistry.describe(name); maybeEmitJson(result); return result; },
      async run(name, args = {}, options) {
        const result = await skillRegistry.run(name, args, options);
        maybeEmitJson(result, options);
        return result;
      },
    };
    // Compatibility names use the same discovery, dispatch and policy pipeline.
    for (const site of ['x', 'tiktok']) {
      cua[site] = {
        async resolveMedia(url, options) {
          const { findAdapter } = await import('../extension/media/registry.js');
          if (findAdapter(String(url))?.name !== site) throw new Error(`Expected ${site} media URL.`);
          return cua.skills.run('media.resolve', { url: String(url) }, options);
        },
        async downloadMedia(url, options = {}) {
          const { findAdapter } = await import('../extension/media/registry.js');
          if (findAdapter(String(url))?.name !== site) throw new Error(`Expected ${site} media URL.`);
          return cua.skills.run('media.download', { url: String(url), ...(options.kinds && { kinds: options.kinds }), ...(options.subdir && { subdir: options.subdir }) }, options);
        },
      };
    }

    cua.getTab = async (reference, options = {}) => {
      const managed = await browserRuntime.getTab(reference, options);
      const tab = bindBrowserTab(managed);
      const fullText = await managed.captureAXTree().catch(error => `Tab: ${managed.id} | Page inspection unavailable: ${error.message}. Ownership and close remain available.`);
      const formatted = diffTracker.format(`tab:${managed.id}`, fullText, {
        disableDiffing: true,
      });
      maybeEmitText(formatted);
      return tab;
    };

    cua.listTabs = async (options = {}) => {
      const tabs = await browserRuntime.listTabs(options.browser);
      maybeEmitJson(tabs, options);
      return tabs;
    };
  }

  return cua;
}
