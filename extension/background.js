import { TabLeases } from './tab-leases.js';
import { skillRpc } from './skill-runtime.js';
import { matchesSkillSite } from './skill-sites.js';
import { createUserScripts } from "./user-scripts.js";
import { runMedia } from "./media/registry.js";
/**
 * 1Act MV3 Chrome Extension Background Service Worker.
 * - Connects to local 1Act WebSocket bridge (ws://127.0.0.1:18923) with alarm keepalive
 * - Colored Chrome Tab Groups (default "1Act", dynamic rename via nameSession, ungrouping on cleanup)
 * - Claiming existing user tabs WITHOUT moving them into agent group
 * - Non-activating window/tab creation (focused: false, active: false)
 * - Direct CDP control via chrome.debugger (1.3) on background tabs
 * - Dynamic SVG favicon pointer / deliverable (green) / handoff (yellow) badges
 * - Automatic background tab muting & unmuting on release
 * - Observed-tab tracking so 240Hz simulated cursor animates only when visible to user
 * - Debugger detach interruption detection (canceled_by_user)
 * - Safe idle hot-reload (`reload_extension`) & fast 500ms initial reconnect
 */
import { resolveXMedia, downloadXMedia } from "./x-media.js";
import { resolveTikTokMedia, downloadTikTokMedia } from "./tiktok-media.js";


const BRIDGE_URL = "ws://127.0.0.1:18923";
const GROUP_COLORS = ["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"];
const DEFAULT_GROUP_TITLE = "1Act";

let ws = null;
let reconnectTimer = null;
let fastReconnectAttempts = 0;
let moveSequence = 1;
let activeRpcCount = 0;
let pendingReload = false;
let pendingReloadReason = null;

const attachedTabs = new Set(); // tabIds with chrome.debugger attached
const managedGroupIds = new Set(); // Chrome group IDs created by 1Act
const sessionGroupTitles = new Map(); // sessionId -> title
const agentTabsBySession = new Map(); // sessionId -> Set<tabId>
const leases = new TabLeases(chrome);
const tabLeases = leases.map; // tabId -> { sessionId, origin: "agent"|"user", marked?: "deliverable"|"handoff" }
const mutedByUs = new Set(); // tabIds muted by this extension
const unseenFinalizedBadges = new Map(); // tabId -> "deliverable"|"handoff"
void leases.ready.then(async()=>{
  for(const [tabId,l] of tabLeases)if(l.origin==='agent'){
    if(!agentTabsBySession.has(l.sessionId))agentTabsBySession.set(l.sessionId,new Set());
    agentTabsBySession.get(l.sessionId).add(tabId);
    const tab=await chrome.tabs.get(tabId).catch(()=>null);if(tab?.groupId>=0)managedGroupIds.add(tab.groupId);
  }
});
const recordingTabs = new Set();
const cursorWaiters = new Map(); // moveSequence -> { resolve, timer }

// User-script requests use correlated events; only the daemon broker supplies replies.
const userScriptReplies = new Map();
const userScripts = createUserScripts(chrome, {
  onAvailable: status => sendWsEvent("userscripts_available", status),
  request: data => new Promise((resolve, reject) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) { reject(new Error("Skill broker disconnected")); return; }
    const requestId = crypto.randomUUID();
    const timer = setTimeout(() => { userScriptReplies.delete(requestId); reject(new Error("Skill broker timed out")); }, 15000);
    userScriptReplies.set(requestId, { resolve, reject, timer });
    sendWsEvent("skill_userscript_call", { ...data, requestId });
  }),
  evaluate: async (tabId, code, expectedUrl) => {
    const { frameTree } = await cdpSend(tabId, "Page.getFrameTree");
    if (frameTree.frame.url !== expectedUrl) throw new Error("Tab navigated before injection");
    const { executionContextId } = await cdpSend(tabId, "Page.createIsolatedWorld", {
      frameId: frameTree.frame.id, worldName: "1act-user-script-fallback", grantUniveralAccess: false,
    });
    const result = await cdpSend(tabId, "Runtime.evaluate", {
      contextId: executionContextId,
      expression: `(() => { if (location.href !== ${JSON.stringify(expectedUrl)}) throw new Error('Tab navigated before injection'); return (async () => {\n${code}\n})(); })()`,
      awaitPromise: true, returnByValue: true,
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "User script failed");
    return result.result?.value;
  },
});
chrome.runtime.onUserScriptMessage?.addListener((msg, sender, sendResponse) => {
  userScripts.message(msg, sender).then(result => sendResponse({ ok: true, result }),
    error => sendResponse({ ok: false, error: error.message }));
  return true;
});
// Registrations survive worker suspension; reload/update clears them. Restore desired state.
void userScripts.reconcile().catch(() => userScripts.watchAvailability());

// Track observed tabs (active tab in a focused normal window)
let focusedWindowId = chrome.windows.WINDOW_ID_NONE;
const activeTabByWindow = new Map();

async function refreshObservedState() {
  try {
    const wins = await chrome.windows.getAll({ populate: true, windowTypes: ["normal"] });
    focusedWindowId = chrome.windows.WINDOW_ID_NONE;
    activeTabByWindow.clear();
    for (const w of wins) {
      if (w.focused && w.state !== "minimized") focusedWindowId = w.id;
      const active = w.tabs?.find((t) => t.active);
      if (active) activeTabByWindow.set(w.id, active.id);
    }
  } catch {
    // ignore
  }
}

async function isTabObserved(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active) return false;
    const win = await chrome.windows.get(tab.windowId);
    return win.type === "normal" && win.state !== "minimized";
  } catch {
    return false;
  }
}

// --- Favicon Helper ---
async function fetchFaviconDataUrl(pageUrl) {
  try {
    const tabIconUrl = chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(pageUrl)}&size=32`);
    const resp = await fetch(tabIconUrl);
    if (!resp.ok) return null;
    const buf = await resp.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return `data:${resp.headers.get("content-type") || "image/png"};base64,${btoa(bin)}`;
  } catch {
    return null;
  }
}

async function ensureContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content-1act.js"],
    });
  } catch {
    // chrome:// or restricted pages
  }
}

async function sendFaviconBadge(tabId, badge) {
  try {
    const tab = await chrome.tabs.get(tabId);
    await ensureContentScript(tabId);
    const faviconDataUrl = badge === "clear" ? null : await fetchFaviconDataUrl(tab.url || "");
    await chrome.tabs.sendMessage(tabId, {
      type: "TAB_FAVICON_BADGE",
      badge,
      faviconDataUrl,
    });
  } catch {
    // ignore
  }
}

// --- Tab Groups Manager ---
function randomColor() {
  return GROUP_COLORS[Math.floor(Math.random() * GROUP_COLORS.length)];
}

// Group label = one fixed brand mark + 2–4 characters + an arrow pointing at the tabs, so it never
// reads as a tab itself and leaves the tab strip to the real tabs. Chrome group titles are text only
// (no custom images), so the brand mark is a character.
const GROUP_MARK = "✦";
function groupTitle(name) {
  const raw = String(name || DEFAULT_GROUP_TITLE).replace(/^[^\p{L}\p{N}]+/u, "").trim() || DEFAULT_GROUP_TITLE;
  // Prefer the first CJK run (up to 4 chars), else the first word (up to 10 chars).
  const cjk = raw.match(/[\u2E80-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF\u3040-\u30FF]+/u)?.[0];
  const short = cjk ? [...cjk].slice(0, 4).join("") : [...raw.split(/\s+/)[0]].slice(0, 10).join("");
  return `${GROUP_MARK} ${short} ›`;
}

/** A session's tabs are grouped only once it has two or more: one tab needs no group label. */
async function ensureAgentTabGroup(sessionId, tabId) {
  const existingSet = agentTabsBySession.get(sessionId) || new Set();
  const title = groupTitle(sessionGroupTitles.get(sessionId));
  const tab = await chrome.tabs.get(tabId);
  const siblings = [];
  for (const existingId of existingSet) {
    if (existingId === tabId) continue;
    try {
      const t = await chrome.tabs.get(existingId);
      if (t.windowId !== tab.windowId || leases.map.get(existingId)?.marked === "handoff") continue;
      if (t.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE && managedGroupIds.has(t.groupId)) {
        await chrome.tabs.group({ groupId: t.groupId, tabIds: [tabId] });
        return t.groupId;
      }
      siblings.push(existingId);
    } catch {
      existingSet.delete(existingId);
    }
  }
  if (!siblings.length) return null; // first tab of the session: no group yet

  const groupId = await chrome.tabs.group({ createProperties: { windowId: tab.windowId }, tabIds: [...siblings, tabId] });
  managedGroupIds.add(groupId);
  await chrome.tabGroups.update(groupId, { color: randomColor(), title });
  return groupId;
}

async function setSessionGroupTitle(sessionId, title) {
  const clean = String(title || DEFAULT_GROUP_TITLE).trim() || DEFAULT_GROUP_TITLE;
  sessionGroupTitles.set(sessionId, clean);
  const tabSet = agentTabsBySession.get(sessionId);
  if (!tabSet) return;
  const updatedGroups = new Set();
  for (const tid of tabSet) {
    try {
      const t = await chrome.tabs.get(tid);
      if (t.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE && managedGroupIds.has(t.groupId) && !updatedGroups.has(t.groupId)) {
        updatedGroups.add(t.groupId);
        await chrome.tabGroups.update(t.groupId, { title: groupTitle(clean) });
      }
    } catch {
      // ignore
    }
  }
}

/** A tab the user must act on (login, captcha) leaves the group and sits right of the user's
 *  current tab as a normal full-width tab, so it is easy to find. Not activated: the user (or a
 *  click on the 1Act preview/notification) brings it up. */
async function bringTabToUser(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) await chrome.tabs.ungroup(tabId).catch(() => {});
  const [active] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
  if (active && active.id !== tabId) {
    const fresh = await chrome.tabs.get(tabId);
    const index = fresh.index < active.index ? active.index : active.index + 1;
    await chrome.tabs.move(tabId, { index }).catch(() => {});
  }
}

// --- Debugger Attachment & Background Muting ---
async function ensureDebugger(tabId) {
  if (attachedTabs.has(tabId)) return;
  await chrome.debugger.attach({ tabId }, "1.3");
  attachedTabs.add(tabId);
  await chrome.debugger.sendCommand({ tabId }, "Accessibility.enable").catch(() => {});
  await chrome.debugger.sendCommand({ tabId }, "DOM.enable").catch(() => {});
  await chrome.debugger.sendCommand({ tabId }, "Page.enable").catch(() => {});
}

async function cdpSend(tabId, method, params = {}) {
  await ensureDebugger(tabId);
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

async function muteIfBackground(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active && !tab.mutedInfo?.muted) {
      await chrome.tabs.update(tabId, { muted: true });
      mutedByUs.add(tabId);
    }
  } catch {
    // ignore
  }
}

async function restoreMute(tabId) {
  if (!mutedByUs.has(tabId)) return;
  mutedByUs.delete(tabId);
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.mutedInfo?.reason === "extension" && tab.mutedInfo?.extensionId === chrome.runtime.id) {
      await chrome.tabs.update(tabId, { muted: false });
    }
  } catch {
    // ignore
  }
}

// --- Simulated Cursor Control ---
async function animateCursorOnTab(tabId, x, y, { pulseClick = false } = {}) {
  if(recordingTabs.has(tabId)) return;
  const observed = await isTabObserved(tabId);
  if (!observed) return; // Zero-wait bypass for unobserved background tabs

  await ensureContentScript(tabId);
  const seq = ++moveSequence;
  const arrival = new Promise((resolve) => {
    const timer = setTimeout(() => {
      cursorWaiters.delete(seq);
      resolve();
    }, 1500);
    cursorWaiters.set(seq, { resolve, timer });
  });

  await chrome.tabs
    .sendMessage(tabId, {
      type: "AGENT_CURSOR_STATE",
      state: {
        isVisible: true,
        animateMovement: true,
        moveSequence: seq,
        target: { x, y },
        pulseClick,
      },
    })
    .catch(() => {
      const w = cursorWaiters.get(seq);
      if (w) {
        clearTimeout(w.timer);
        cursorWaiters.delete(seq);
        w.resolve();
      }
    });

  await arrival;
}

async function hideCursorOnTab(tabId) {
  await chrome.tabs
    .sendMessage(tabId, {
      type: "AGENT_CURSOR_STATE",
      state: { isVisible: false },
    })
    .catch(() => {});
}

// --- RPC Command Handlers ---
async function findTargetWindowId() {
  const wins = await chrome.windows.getAll({ windowTypes: ["normal"] });
  const focused = wins.find((w) => w.focused && w.state !== "minimized");
  if (focused) return focused.id;
  if (wins.length > 0) return wins[0].id;
  // Never steal focus when creating a fallback window!
  const created = await chrome.windows.create({ focused: false, type: "normal", url: "about:blank" });
  return created.id;
}

async function handleRpc(method, params = {}) {
  await leases.ready;
  const sessionId = params.sessionId || "default";
  await leases.touch(sessionId, params.turnIdleMinutes);
  if (params.providerTabId != null && !["claimTab", "getTabMeta", "getTabWindow"].includes(method)) {
    leases.assert(Number(params.providerTabId), sessionId);
  }
  if (['skillOpenTab','skillCloseTab','skillTab','skillSave'].includes(method)) return skillRpc(method,params,{cdp:cdpSend});
  if(method==='skillButtonSpecs'){await chrome.storage.local.set({skillButtonSpecs:params.specs});return {};}
  if(method==='skillButtonResult'){const p=skillButtonPending.get(params.id);if(p){clearTimeout(p.timer);skillButtonPending.delete(params.id);p.reply(params.error?{ok:false,error:params.error}:{ok:true,result:params.result});}return {};}
  switch (method) {
    case "userScriptsStatus": {
      const status = await userScripts.status();
      if (!status.available) void userScripts.watchAvailability();
      return status;
    }
    case "userScriptsOpenSettings": {
      const tab = await chrome.tabs.create({url: `chrome://extensions/?id=${chrome.runtime.id}`, active: false});
      return {tabId: tab.id};
    }
    case "userScriptsRegister": return userScripts.register(params);
    case "userScriptsUnregister": return userScripts.unregister(params);
    case "userScriptsExecute": return userScripts.execute(params);
    case "userScriptsReply": {
      const pending = userScriptReplies.get(params.requestId);
      if (!pending) throw new Error("Unknown user-script request");
      clearTimeout(pending.timer); userScriptReplies.delete(params.requestId);
      if (params.error) pending.reject(new Error(String(params.error)));
      else pending.resolve(params.result);
      return { ok: true };
    }
    case "touchSession": return {ok:true};
    case "ping":
      return { ok: true, extensionId: chrome.runtime.id, version: chrome.runtime.getManifest().version };

    case "listTabs": {
      const all = await chrome.tabs.query({});
      return all.map((t) => {
        const lease = tabLeases.get(t.id);
        return {
          id: `chrome-tab-${t.id}`,
          providerTabId: t.id,
          windowId: t.windowId,
          title: t.title || "",
          url: t.url || "",
          active: t.active,
          groupId: t.groupId,
          sessionControlled: Boolean(lease),
          sessionId: lease?.sessionId || null,
          origin: lease?.origin || "user",
          marked: lease?.marked || null,
        };
      });
    }

    case "createTab": {
      const sessionId = params.sessionId || "default";
      if (params.sessionName) {
        sessionGroupTitles.set(sessionId, params.sessionName);
      }
      const windowId = await findTargetWindowId();
      // Non-activating tab creation (active: false)
      const tab = await chrome.tabs.create({
        windowId,
        url: params.url || "about:blank",
        active: false,
      });

      if (!agentTabsBySession.has(sessionId)) agentTabsBySession.set(sessionId, new Set());
      agentTabsBySession.get(sessionId).add(tab.id);
      await leases.create(tab.id, sessionId);

      await ensureAgentTabGroup(sessionId, tab.id).catch(() => {});
      await muteIfBackground(tab.id);
      // Debugger attachment is lazy: ownership must work on restricted pages.
      await sendFaviconBadge(tab.id, "active");

      return {
        id: `chrome-tab-${tab.id}`,
        providerTabId: tab.id,
        windowId: tab.windowId,
        title: tab.title || "",
        url: tab.url || params.url || "about:blank",
      };
    }

    case "claimTab": {
      const tabId = Number(params.providerTabId);
      const sessionId = params.sessionId || "default";
      const tab = await chrome.tabs.get(tabId);
      const lease = await leases.claim(tabId, sessionId);
      return {
        id: `chrome-tab-${tab.id}`, providerTabId: tab.id, windowId: tab.windowId,
        title: tab.title || "", url: tab.url || "", origin: lease.origin, marked: lease.marked || null,
      };
    }

    case "nameSession": {
      await setSessionGroupTitle(params.sessionId || "default", params.name);
      return { ok: true };
    }

    case "setRecordingCursor": {
      const tabId=Number(params.providerTabId);
      if(params.recording) {
        recordingTabs.add(tabId);
        await chrome.tabs.sendMessage(tabId,{type:'AGENT_CURSOR_STATE',state:{isVisible:false}}).catch(()=>{});
      } else recordingTabs.delete(tabId);
      return {ok:true};
    }
    case "selectRecordingTab": {
      // Recording captures a whole window, i.e. whatever tab that window shows. Never switch the
      // user's visible tab: if the agent tab shares a window with other tabs, move it into its own
      // unfocused window (same size/position) and record that one.
      const tab = await chrome.tabs.get(Number(params.providerTabId));
      let window = await chrome.windows.get(tab.windowId, { populate: true });
      if (window.state === 'minimized') throw new Error('Recording target is minimized; refusing restore');
      let movedToOwnWindow = false;
      if ((window.tabs || []).length > 1) {
        const groupTitle = tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE
          ? (await chrome.tabGroups.get(tab.groupId).catch(() => null))?.title : null;
        window = await chrome.windows.create({
          tabId: tab.id, focused: false, state: 'normal',
          left: window.left, top: window.top, width: window.width, height: window.height,
        });
        movedToOwnWindow = true;
        if (groupTitle) {
          const groupId = await chrome.tabs.group({ tabIds: [tab.id], createProperties: { windowId: window.id } }).catch(() => null);
          if (groupId != null) await chrome.tabGroups.update(groupId, { title: groupTitle }).catch(() => {});
        }
        window = await chrome.windows.get(window.id, { populate: true });
      } else if (!tab.active) {
        await chrome.tabs.update(tab.id, { active: true });
      }
      const fresh = await chrome.tabs.get(tab.id);
      return {
        ok: true, movedToOwnWindow, windowId: window.id,
        bounds: { left: window.left, top: window.top, width: window.width, height: window.height },
        title: fresh.title || '',
      };
    }
    case "getTabWindow": {
      const tab = await chrome.tabs.get(Number(params.providerTabId));
      const window = await chrome.windows.get(tab.windowId, { populate: true });
      const active = (window.tabs || []).find(t => t.active);
      return {
        windowId: window.id, state: window.state, focused: window.focused,
        bounds: { left: window.left, top: window.top, width: window.width, height: window.height },
        tabActive: Boolean(tab.active), activeTitle: active?.title || '', tabCount: (window.tabs || []).length,
      };
    }
    case "focusTab": {
      const tabId = Number(params.providerTabId);
      const tab = await chrome.tabs.get(tabId);
      await chrome.windows.update(tab.windowId, { focused: true });
      await chrome.tabs.update(tabId, { active: true });
      return { ok: true };
    }

    case "markTab": {
      const tabId = Number(params.providerTabId);
      const kind = params.kind; // "deliverable" | "handoff"
      await leases.mark(tabId, sessionId, kind);
      return { ok: true };
    }
    case "closeTab": {
      const tabId = Number(params.providerTabId);
      await restoreMute(tabId);
      if (attachedTabs.delete(tabId)) await chrome.debugger.detach({tabId}).catch(()=>{});
      return leases.close(tabId, sessionId);
    }
    case "turnEnded": {
      for (const [tabId,l] of tabLeases) if(l.sessionId===sessionId) {
        await hideCursorOnTab(tabId); await restoreMute(tabId);
        if(attachedTabs.delete(tabId))await chrome.debugger.detach({tabId}).catch(()=>{});
      }
      const result=await leases.end(sessionId);
      for(const id of [...result.closedTabIds,...result.releasedTabIds])agentTabsBySession.get(sessionId)?.delete(id);
      return result;
    }
    case "requestUserTakeover": {
      const tabId=Number(params.providerTabId), l=leases.assert(tabId,sessionId);
      l.takeover={status:"pending",url:(await chrome.tabs.get(tabId)).url,reason:params.reason,message:params.message};
      await leases.mark(tabId,sessionId,"handoff");
      await bringTabToUser(tabId).catch(()=>{});await sendFaviconBadge(tabId,"handoff");
      return l.takeover;
    }
    case "takeoverStatus": return leases.assert(Number(params.providerTabId),sessionId).takeover || {status:"cancelled"};
    case "completeTakeover": {
      const l=leases.assert(Number(params.providerTabId),sessionId);if(l.takeover)l.takeover.status="done";await leases.save();return {ok:true};
    }

    case "mediaResolve":
      return runMedia('resolve', params.url);
    case "mediaDownload":
      return runMedia('download', params.url, { kinds: params.kinds, subdir: params.subdir });

    case "tiktokMediaResolve":
      return resolveTikTokMedia(params.url);

    case "tiktokMediaDownload":
      return downloadTikTokMedia(params.url);

    case "xMediaResolve":
      return resolveXMedia(params.url);

    case "xMediaDownload":
      return downloadXMedia(params.url, {
        subdir: params.subdir || "1Act/X",
        kinds: Array.isArray(params.kinds) ? params.kinds : null,
        wait: params.wait !== false,
      });

    case "cdp": {
      const tabId = Number(params.providerTabId);
      return cdpSend(tabId, params.cdpMethod, params.cdpParams || {});
    }

    case "moveCursor": {
      await animateCursorOnTab(Number(params.providerTabId), Number(params.x), Number(params.y), {
        pulseClick: Boolean(params.pulseClick),
      });
      return { ok: true };
    }

    case "captureScreenshot": {
      const tabId = Number(params.providerTabId);
      const format = params.format || "jpeg";
      const quality = params.quality ?? 80;
      // Live preview frames ask for a downscaled capture (maxWidth in CSS px) to keep them light.
      let clip;
      if (params.maxWidth) {
        const m = await cdpSend(tabId, "Page.getLayoutMetrics", {});
        const vp = m.cssVisualViewport || m.visualViewport;
        const scale = vp?.clientWidth ? Math.min(1, Number(params.maxWidth) / vp.clientWidth) : 1;
        if (scale < 1) clip = { x: vp.pageX, y: vp.pageY, width: vp.clientWidth, height: vp.clientHeight, scale };
      }
      const res = await cdpSend(tabId, "Page.captureScreenshot", {
        format,
        ...(format === "jpeg" ? { quality } : {}),
        ...(clip ? { clip, optimizeForSpeed: true } : {}),
      });
      return { data: res.data, format };
    }

    case "navigate": {
      const tabId = Number(params.providerTabId);
      await chrome.tabs.update(tabId, { url: String(params.url) });
      // Wait briefly for navigation commit
      await new Promise((r) => setTimeout(r, 450));
      await sendFaviconBadge(tabId, "active");
      const tab = await chrome.tabs.get(tabId);
      return { url: tab.url, title: tab.title };
    }

    case "getTabMeta": {
      const tab = await chrome.tabs.get(Number(params.providerTabId));
      return { id: `chrome-tab-${tab.id}`, providerTabId: tab.id, title: tab.title || "", url: tab.url || "", status: tab.status || "" };
    }

    default:
      throw new Error(`Unknown extension RPC method: ${method}`);
  }
}

// --- Chrome Event Listeners ---
const skillButtonPending=new Map();
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if(msg?.type==='ONEACT_SKILL_SPECS'){chrome.storage.local.get('skillButtonSpecs').then(data=>sendResponse(data.skillButtonSpecs || []));return true;}
  if(msg?.type==='ONEACT_SKILL_RUN'){
    (async()=>{if(_sender.id!==chrome.runtime.id||_sender.frameId!==0)throw new Error('Invalid button sender');const specs=(await chrome.storage.local.get('skillButtonSpecs')).skillButtonSpecs || [];const spec=specs.find(s=>s.id===msg.specId);if(!spec||!matchesSkillSite(_sender.url,spec.match))throw new Error('Button unavailable');if(!ws || ws.readyState!==WebSocket.OPEN)throw new Error('1Act daemon is disconnected');const id=crypto.randomUUID();const timer=setTimeout(()=>{skillButtonPending.delete(id);sendResponse({ok:false,error:'Skill button timed out'});},125000);skillButtonPending.set(id,{reply:sendResponse,timer});sendWsEvent('skill_button',{id,skill:spec.skill,index:Number(spec.id.split('-').pop()),hash:spec.hash,pageUrl:_sender.url,args:msg.args});})().catch(e=>sendResponse({ok:false,error:e.message}));return true;
  }
  if (msg?.type === "ONEACT_TIKTOK_MEDIA_DOWNLOAD") {
    if (_sender.id !== chrome.runtime.id || _sender.frameId !== 0 || !/^https:\/\/(www\.)?tiktok\.com\//.test(_sender.url || "")) {
      sendResponse({ ok: false, error: "TikTok download requires a TikTok page." });
      return;
    }
    downloadTikTokMedia(msg.url)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }
  if (msg?.type === "ONEACT_X_MEDIA_DOWNLOAD") {
    downloadXMedia(msg.url)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true; // async response
  }
  if (msg.type === "AGENT_CURSOR_ARRIVED") {
    const w = cursorWaiters.get(msg.moveSequence);
    if (w) {
      clearTimeout(w.timer);
      cursorWaiters.delete(msg.moveSequence);
      w.resolve();
    }
  }
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  await refreshObservedState();
  if (unseenFinalizedBadges.has(tabId)) {
    unseenFinalizedBadges.delete(tabId);
    await sendFaviconBadge(tabId, "clear");
  }
  if (tabLeases.has(tabId)) {
    await sendFaviconBadge(tabId, "active");
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  const takeover=tabLeases.get(tabId)?.takeover;
  const remainsLogin = changeInfo.url && /(?:login|signin|sign-in|auth|captcha|challenge)/i.test(new URL(changeInfo.url).pathname);
  if(changeInfo.url && !remainsLogin && takeover?.status==='pending' && changeInfo.url!==takeover.url) {
    takeover.status='done';void leases.save();sendWsEvent('user_takeover_done',{tabId,url:changeInfo.url});
  }
  if (changeInfo.status === "complete" && tabLeases.has(tabId)) {
    sendFaviconBadge(tabId, "active");
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  attachedTabs.delete(tabId);
  tabLeases.delete(tabId);
  void leases.save();
  mutedByUs.delete(tabId);
  unseenFinalizedBadges.delete(tabId);
  for (const set of agentTabsBySession.values()) set.delete(tabId);
});

chrome.tabGroups.onRemoved.addListener((group) => {
  managedGroupIds.delete(group.id);
});

chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId) {
    attachedTabs.delete(source.tabId);
    hideCursorOnTab(source.tabId);
    if (reason === "canceled_by_user") {
      sendWsEvent("tabDetached", { providerTabId: source.tabId, reason });
    }
  }
});

// --- Safe Idle Hot-Reload ---
function executeReload(reason = "reload_extension") {
  pendingReload = false;
  pendingReloadReason = null;
  sendWsEvent("reloading", { reason, timestamp: Date.now() });
  // Yield briefly so the "reloading" ack flushes over WebSocket before reloading
  setTimeout(() => {
    chrome.runtime.reload();
  }, 40);
}

function requestSafeReload(reason = "reload_extension") {
  if (activeRpcCount <= 0) {
    executeReload(reason);
  } else {
    pendingReload = true;
    pendingReloadReason = reason;
  }
}

chrome.runtime.onUpdateAvailable.addListener(() => {
  requestSafeReload("update_available");
});

// --- WebSocket Bridge to Local 1Act Daemon ---
function sendWsEvent(event, data) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ event, data }));
  }
}

function connectBridge() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  try {
    ws = new WebSocket(BRIDGE_URL);
    ws.onopen = () => {
      fastReconnectAttempts = 0;
      void userScripts.status().then(status => {sendWsEvent("userscripts_status",status);if(!status.available)void userScripts.watchAvailability();});
      ws.send(
        JSON.stringify({
          event: "hello",
          data: {
            extensionId: chrome.runtime.id,
            version: chrome.runtime.getManifest().version,
          },
        })
      );
    };
    ws.onmessage = async (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }

      if (msg.event === "reload_extension") {
        const reason = msg.data?.changedFile
          ? `file_changed:${msg.data.changedFile}`
          : msg.data?.manual
            ? "manual"
            : "reload_extension";
        requestSafeReload(reason);
        return;
      }

      if (!msg.id || !msg.method) return;
      activeRpcCount++;
      try {
        const result = await handleRpc(msg.method, msg.params || {});
        ws?.send(JSON.stringify({ id: msg.id, result }));
      } catch (err) {
        ws?.send(
          JSON.stringify({
            id: msg.id,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      } finally {
        activeRpcCount = Math.max(0, activeRpcCount - 1);
        if (pendingReload && activeRpcCount === 0) {
          executeReload(pendingReloadReason || "deferred_idle");
        }
      }
    };
    ws.onclose = () => {
      ws = null;
      scheduleReconnect();
    };
    ws.onerror = () => {
      ws?.close();
    };
  } catch {
    scheduleReconnect();
  }
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  // Fast initial retry (500ms) right after reload/startup, then 2000ms steady-state
  const delayMs = fastReconnectAttempts < 5 ? 500 : 2000;
  fastReconnectAttempts++;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectBridge();
  }, delayMs);
}

chrome.alarms.create("oneact-keepalive", { periodInMinutes: 0.4 });
// One-time cleanup: older versions renamed a waiting tab's group to a long "⏸ 需要你：…" label that
// squeezed the real tab. Tabs that need the user now sit outside any group, so ungroup those.
(async () => {
  for (const g of await chrome.tabGroups.query({}).catch(() => [])) {
    if (!String(g.title || "").startsWith("⏸ 需要你")) continue;
    const tabs = await chrome.tabs.query({ groupId: g.id }).catch(() => []);
    if (tabs.length) await chrome.tabs.ungroup(tabs.map((t) => t.id)).catch(() => {});
  }
})();

chrome.alarms.create("oneact-turn-idle",{periodInMinutes:0.5});
chrome.alarms.onAlarm.addListener((alarm) => {
  if(alarm.name==="oneact-turn-idle") {
    void leases.ready.then(async()=>{
      const sessions=new Set([...tabLeases.values()].filter(l=>Date.now()-l.lastUsed>=l.idleMs).map(l=>l.sessionId));
      for(const sessionId of sessions)await handleRpc('turnEnded',{sessionId});
    }).catch(console.error);return;
  }
  if (alarm.name === "oneact-keepalive") { connectBridge(); void userScripts.reconcile().catch(() => userScripts.watchAvailability()); }
});

refreshObservedState();
connectBridge();
