import { ActionRecorder } from "./action-recorder.mjs";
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
  const recorder = new ActionRecorder();
  let recordingDescriptor;
  const targets = new WeakMap();
  const actionTypes = {click:'click',drag:'move',scroll:'scroll',paste:'type',typeText:'type',setValue:'type',selectText:'key',pressKey:'key',goto:'navigate',back:'navigate',forward:'navigate',reload:'navigate',performSecondaryAction:'click'};
  const wrapRecorded = (api, descriptor) => {
    targets.set(api, descriptor);
    for (const [method,type] of Object.entries(actionTypes)) {
      if (!api[method]) continue;
      const original=api[method];
      api[method]=async (...args) => {
        if(!recorder.active) return original(...args);
        let geometry={};
        try { geometry=await descriptor.geometry(args[0]); } catch(error) { geometry={geometryError:error.message}; }
        const event={type,method,targetId:api.id,runtime:descriptor.runtime,...geometry,
          wallTimeMs:Date.now(),monotonicMs:performance.now()};
        descriptor.currentEvent=event;
        try { const result=await original(...args); recorder.append({...event,status:'ok',completedAt:Date.now()}); return result; }
        catch(error) { recorder.append({...event,status:'error',error:error.message}); throw error; }
        finally { descriptor.currentEvent=null; }
      };
    }
    return api;
  };
  const browserGeometry=async(tab,target)=>{
    const res=await tab.cdp('Runtime.evaluate',{expression:'JSON.stringify({x:screenX,y:screenY,ow:outerWidth,oh:outerHeight,iw:innerWidth,ih:innerHeight,dpr:devicePixelRatio,visible:document.visibilityState})',returnByValue:true});
    const g=JSON.parse(res.result.value);
    // Bind the tab's Chrome window to a macOS window: same frame, and the macOS window title is
    // the title of the tab that window shows. A recording must show this tab, not another one.
    const info=await tab.bridge.call('getTabWindow',{sessionId:tab.sessionId,providerTabId:tab.providerTabId});
    const apps=await macClient.listApps();
    const near=(a,b)=>Math.abs(Number(a||0)-Number(b||0))<4;
    const framed=(apps.find(a=>a.id==='com.google.Chrome')?.windows||[]).filter(w=>near(w.bounds.X,info.bounds.left)&&near(w.bounds.Y,info.bounds.top)&&near(w.bounds.Width,info.bounds.width)&&near(w.bounds.Height,info.bounds.height));
    let windows=framed.length>1?framed.filter(w=>w.title===info.activeTitle):framed;
    if(windows.length===1) tab._recordingWindowId=windows[0].id;
    else if(tab._recordingWindowId && framed.some(w=>w.id===tab._recordingWindowId)) windows=framed.filter(w=>w.id===tab._recordingWindowId);
    else if(framed.length>1 && info.tabActive) {
      // Several identical windows show the same title: tag our tab's title briefly, find that window, restore.
      const marker=`⟨1act-${Math.random().toString(36).slice(2,8)}⟩`;
      await tab.cdp('Runtime.evaluate',{expression:`window.__oneActTitle=document.title;document.title=document.title+' ${marker}';`});
      try {
        for(let i=0;i<10&&windows.length!==1;i++) {
          await new Promise(r=>setTimeout(r,150));
          const again=(await macClient.listApps()).find(a=>a.id==='com.google.Chrome')?.windows||[];
          windows=again.filter(w=>String(w.title||'').includes(marker));
        }
      } finally {
        await tab.cdp('Runtime.evaluate',{expression:`if(window.__oneActTitle!==undefined){document.title=window.__oneActTitle;delete window.__oneActTitle;}`}).catch(()=>{});
      }
      if(windows.length===1) { tab._recordingWindowId=windows[0].id; windows=framed.filter(w=>w.id===tab._recordingWindowId); }
    }
    if(windows.length!==1) throw new Error(`Cannot uniquely bind browser window for recording (${framed.length} Chrome windows with this frame, ${windows.length} with title "${info.activeTitle}")`);
    if(!info.tabActive) throw new Error('Recording target tab is not the visible tab of its window; call recording.start again so 1Act can give it its own window');
    const w=windows[0], b=w.bounds;
    const frame={x:Number(b.X),y:Number(b.Y),width:Number(b.Width),height:Number(b.Height)};
    let point,elementBounds,entry;
    if(Number.isInteger(target)) {
      entry=tab.elementMap.get(target);
      if(entry) {
        const {model}=await tab.cdp('DOM.getBoxModel',{backendNodeId:entry.backendDOMNodeId});
        const q=model.content; const xs=[q[0],q[2],q[4],q[6]],ys=[q[1],q[3],q[5],q[7]];
        elementBounds={x:Math.min(...xs),y:Math.min(...ys),width:Math.max(...xs)-Math.min(...xs),height:Math.max(...ys)-Math.min(...ys)};
        point=[elementBounds.x+elementBounds.width/2,elementBounds.y+elementBounds.height/2];
      }
    } else if(Array.isArray(target)) point=target;
    const border=(g.ow-g.iw)/2;
    const windowPoint=point && [point[0]+border,point[1]+g.oh-g.ih-border];
    return {windowId:w.id,windowFrame:frame,scale:g.dpr,windowPoint,screenPoint:windowPoint&&[frame.x+windowPoint[0],frame.y+windowPoint[1]],elementBounds,elementBoundsSpace:'viewport-css-points',role:entry?.role,label:entry?.name,visible:g.visible};
  };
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

    const api = {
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
    return wrapRecorded(api,{runtime:'1act-native',geometry:async target=>{
      const meta=await macClient.request('record_metadata',{app:bundleId,elementIndex:Number.isInteger(target)?target:undefined});
      // The native layer reports window ids as strings; record_start needs an integer.
      if(meta.windowId!=null) meta.windowId=Number(meta.windowId);
      if(Array.isArray(target)) { meta.screenPoint=target; meta.windowPoint=[target[0]-meta.windowFrame.x,target[1]-meta.windowFrame.y]; }
      return meta;
    }});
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

    const api = {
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
    const descriptor={runtime:'1act-extension',prepare:()=>managedTab.bridge.call('selectRecordingTab',{sessionId:managedTab.sessionId,providerTabId:managedTab.providerTabId}),geometry:target=>browserGeometry(managedTab,target),cursor:recording=>managedTab.bridge.call('setRecordingCursor',{sessionId:managedTab.sessionId,providerTabId:managedTab.providerTabId,recording})};
    if(typeof managedTab.cdp==='function') {
      const cdp=managedTab.cdp.bind(managedTab);
      managedTab.cdp=async(method,params)=>{
        if(descriptor.currentEvent && ['Input.dispatchMouseEvent','Input.dispatchKeyEvent','Input.insertText'].includes(method) && !descriptor.currentEvent.dispatchedAt && (params.type==='mousePressed' || params.type==='mouseWheel' || params.type==='keyDown' || method==='Input.insertText')) {
          descriptor.currentEvent.dispatchedAt=Date.now();
          descriptor.currentEvent.wallTimeMs=Date.now();
          descriptor.currentEvent.monotonicMs=performance.now();
        }
        return cdp(method,params);
      };
    }
    return wrapRecorded(api,descriptor);
  };

  const cua = {
    recording: {
      async start({target,outputDir}={}) {
        if(recorder.active) throw new Error('A recording is already active');
        const descriptor=targets.get(target);
        if(!descriptor) throw new Error('recording.start requires a bound 1Act tab or app');
        await descriptor.prepare?.();
        // A freshly created recording window can take a moment to appear in the macOS window list.
        let geometry;
        for(let attempt=0;;attempt++) {
          try { geometry=await descriptor.geometry(); break; }
          catch(error) { if(attempt>=8||!/uniquely bind/.test(error.message)) throw error; await new Promise(r=>setTimeout(r,250)); }
        }
        if(geometry.visible && geometry.visible!=='visible') throw new Error('Recording requires the selected tab in its background window');
        outputDir ||= path.join(runtimeDir || screenshotDir,'recordings',String(Date.now()));
        fs.mkdirSync(outputDir,{recursive:true,mode:0o700});
        await descriptor.cursor?.(true);
        let capture;
        try { capture=await macClient.request('record_start',{windowId:geometry.windowId,path:path.join(outputDir,'raw.mp4')},{timeoutMs:30000}); }
        catch(error) { await descriptor.cursor?.(false); throw error; }
        recordingDescriptor=descriptor;
        try { await recorder.start({outputDir,targetId:target.id,...capture}); }
        catch(error) { await macClient.request('record_stop'); await descriptor.cursor?.(false); recordingDescriptor=null; throw error; }
        return {startedAt:capture.startedAt,videoPath:capture.videoPath,outputDir};
      },
      async stop() {
        if(!recorder.active) throw new Error('No active recording');
        let capture;
        try { capture=await macClient.request('record_stop',{}, {timeoutMs:30000}); }
        catch(error) { await recorder.stop({captureError:error.message}); throw error; }
        finally {
          await recordingDescriptor?.cursor?.(false).catch(()=>{});
          recordingDescriptor=null;
        }
        return recorder.stop(capture);
      }
    },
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
