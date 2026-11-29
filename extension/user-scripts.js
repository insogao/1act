import { worldSource } from './user-scripts-world.js';
const KEY = '1act.userScripts.v1';
const HINT = 'Enable Allow User Scripts for 1Act in chrome://extensions → Details.';
const name = value => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(value)) throw Error('Invalid skill/script id');
  return value;
};
function codeSource(token, code, once = false) {
  if (typeof code !== 'string' || code.length > 1_000_000) throw Error('Invalid user script code');
  return `(async (act) => {\n${code}\n})(${worldSource(token)})`;
}
export function createUserScripts(chrome, { evaluate, request, onAvailable = () => {}, userAgent = globalThis.navigator?.userAgent || '' } = {}) {
  let state; let loading; let queue = Promise.resolve();
  const serial = fn => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };
  async function load() {
    if (!loading) loading = chrome.storage.local.get(KEY).then(result => { state = result[KEY] || {}; });
    await loading; return state;
  }
  const save = () => chrome.storage.local.set({ [KEY]: state });
  async function status() {
    let enabled = false;
    try { await chrome.userScripts.getScripts(); enabled = true; } catch {}
    return { available: enabled, toggleEnabled: enabled, chromeVersion: /(?:Chrome|Chromium)\/(\d+)/.exec(userAgent)?.[1] || null, hint: enabled ? null : HINT };
  }
  let watchingAvailability = false;
  async function watchAvailability() {
    if (watchingAvailability) return;
    watchingAvailability = true;
    const probe = async () => {
      try {
        // Independently written capability probe; no page can match this reserved host.
        const id = '1act-probe-' + crypto.randomUUID();
        await chrome.userScripts.register([{ id, matches: ['https://1act-probe.invalid/*'], js: [{ code: '' }] }]);
        await chrome.userScripts.unregister({ ids: [id] });
        await serial(sync);
        await onAvailable(await status());
        watchingAvailability = false;
        return;
      } catch {}
      setTimeout(probe, 500);
    };
    setTimeout(probe, 500);
  }
  async function requireAPI() { if (!(await status()).available) throw Error(HINT); }
  function fresh(skill) {
    const token = crypto.randomUUID() + crypto.randomUUID();
    return { skill, token, worldId: `1act:${skill}:${crypto.randomUUID()}`, scripts: [] };
  }
  async function configure(record) {
    await chrome.userScripts.configureWorld({ worldId: record.worldId, messaging: true,
      csp: "script-src 'self'; object-src 'none'" });
  }
  async function sync() {
    await load(); await requireAPI();
    const current = await chrome.userScripts.getScripts();
    const wanted = Object.values(state).flatMap(r => r.scripts);
    const ids = new Set(wanted.map(s => s.id));
    const stale = current.filter(s => s.id.startsWith('1act:') && !ids.has(s.id)).map(s => s.id);
    if (stale.length) await chrome.userScripts.unregister({ ids: stale });
    for (const r of Object.values(state)) await configure(r);
    const existing = new Set(current.map(s => s.id));
    const update = wanted.filter(s => existing.has(s.id));
    const add = wanted.filter(s => !existing.has(s.id));
    if (update.length) await chrome.userScripts.update(update);
    if (add.length) await chrome.userScripts.register(add);
  }
  return {
    status,
    watchAvailability,
    reconcile: () => serial(sync),
    register: params => serial(async () => {
      await requireAPI(); await load();
      const skill = name(params.skill);
      if (!Array.isArray(params.scripts) || !params.scripts.length || params.scripts.length > 100) throw Error('Expected 1–100 scripts');
      const old = Object.hasOwn(state, skill) ? state[skill] : null;
      const record = old ? structuredClone(old) : fresh(skill);
      const additions = params.scripts.map(s => {
        const id = `1act:${skill}:${name(s.id)}`;
        if (!Array.isArray(s.matches) || !s.matches.length || !s.matches.every(m => typeof m === 'string' && m.length > 0)) throw Error('Invalid matches');
        if (s.excludeMatches !== undefined) { if (!Array.isArray(s.excludeMatches)) throw Error('Invalid excludes'); if (!s.excludeMatches.every(m => typeof m === 'string')) throw Error('Invalid excludes'); }
        const runAt = s.runAt || 'document_idle';
        if (!['document_start', 'document_end', 'document_idle'].includes(runAt)) throw Error('Invalid runAt');
        if (s.allFrames !== undefined && typeof s.allFrames !== 'boolean') throw Error('Invalid allFrames');
        return { id, matches: s.matches, excludeMatches: s.excludeMatches || [], runAt, allFrames: s.allFrames || false,
          world: 'USER_SCRIPT', worldId: record.worldId, js: [{ code: codeSource(record.token, s.js) }] };
      });
      if (new Set(additions.map(s => s.id)).size !== additions.length) throw Error('Duplicate script ids');
      const replaced = new Set(additions.map(s => s.id));
      record.scripts = [...record.scripts.filter(s => !replaced.has(s.id)), ...additions];
      state[skill] = record;
      await save(); // Durable desired state; sync failure is retryable, keeps desired registrations.
      await sync();
      return { ids: additions.map(s => s.id), worldId: record.worldId };
    }),
    unregister: params => serial(async () => {
      await load(); const skill = name(params.skill); const r = Object.hasOwn(state, skill) ? state[skill] : null;
      if (!r) return { ids: [] };
      const ids = params.ids === undefined ? r.scripts.map(s => s.id) : params.ids.map(id => `1act:${skill}:${name(id)}`);
      // Rotate credentials even on partial removal: already injected closures lose broker access.
      const keep = r.scripts.filter(s => !ids.includes(s.id));
      delete state[skill]; await save();
      if ((await status()).available) {
        if (ids.length) await chrome.userScripts.unregister({ ids });
        if (keep.length) await chrome.userScripts.unregister({ ids: keep.map(s => s.id) });
      }
      // Partial removal requires re-registering the retained scripts with new credentials.
      if (keep.length) {
        const next = fresh(skill);
        next.scripts = keep.map(s => ({ ...s, worldId: next.worldId,
          js: s.js.map(j => ({ code: j.code.replaceAll(r.token, next.token) })) }));
        state[skill] = next; await save();
        if ((await status()).available) await sync();
      }
      if ((await status()).available) await chrome.userScripts.resetWorldConfiguration?.(r.worldId);
      return { ids };
    }),
    execute: params => serial(async () => {
      await load(); const skill = name(params.skill), tabId = params.tabId;
      if (!Number.isInteger(tabId) || tabId < 0) throw Error('Invalid tabId');
      if (typeof params.code !== 'string' || params.code.length > 1_000_000) throw Error('Invalid user script code');
      const tab = await chrome.tabs.get(tabId);
      if (!(await status()).available) {
        if (!evaluate) throw Error(HINT);
        return { fallback: 'cdp', result: await evaluate(tabId, params.code, tab.url) };
      }
      let r = Object.hasOwn(state, skill) ? state[skill] : null;
      if (!r) { r = state[skill] = fresh(skill); await save(); }
      await configure(r);
      // Restrict target to the exact document observed before injection; redirects cannot retarget it.
      const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
      if (!frame?.documentId || frame.url !== tab.url) throw Error('Tab navigated before injection');
      return { fallback: null, results: await chrome.userScripts.execute({ target: { tabId, documentIds: [frame.documentId] },
        world: 'USER_SCRIPT', worldId: r.worldId, js: [{ code: codeSource(r.token, params.code, true) }] }) };
    }),
    async message(msg, sender) {
      await load();
      const r = Object.values(state).find(v => v.token === msg?.token);
      if (!r || msg.type !== '1ACT_USER_SCRIPT' || sender?.id !== chrome.runtime.id || !Number.isInteger(sender.tab?.id) || !Number.isInteger(sender.frameId)) throw Error('Invalid user-script sender');
      const tab = await chrome.tabs.get(sender.tab.id);
      if (typeof sender.url !== 'string' || !sender.url || !tab.url) throw Error('Invalid sender URL');
      if (typeof msg.operation !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_.-]{0,99}$/.test(msg.operation) || !msg.args || typeof msg.args !== 'object' || Array.isArray(msg.args) || JSON.stringify(msg.args).length > 65536) throw Error('Invalid user-script message');
      if (msg.operation === 'storage.get' || msg.operation === 'storage.set') {
        const { key, value } = msg.args;
        if (typeof key !== 'string' || key.length > 256) throw Error('Invalid storage key');
        const storageKey = `1act.skill:${r.skill}:${key}`;
        if (msg.operation === 'storage.get') return (await chrome.storage.local.get(storageKey))[storageKey];
        if (value === undefined) throw Error('Missing storage value');
        await chrome.storage.local.set({ [storageKey]: value }); return null;
      }
      if (msg.operation === 'ui.notify' && (typeof msg.args.text !== 'string' || msg.args.text.length > 4096)) throw Error('Invalid notification text');
      if (!request) throw Error('Skill broker disconnected');
      return request({ skill: r.skill, operation: msg.operation, args: msg.args, pageUrl: sender.url, tabId: sender.tab.id });
    },
  };
}
