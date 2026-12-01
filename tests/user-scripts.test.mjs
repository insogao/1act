import test from 'node:test';
import assert from 'node:assert/strict';
import { createUserScripts } from '../extension/user-scripts.js';
function fixture(off = false) {
  const data = {}; const scripts = new Map(); const events = [];
  const chrome = { runtime: { id: 'ext' }, tabs: { get: async id => ({ id, url: 'https://example.com/a' }) }, storage: { local: {
    get: async key => ({ [key]: structuredClone(data[key]) }), set: async obj => Object.assign(data, structuredClone(obj)),
  } }, userScripts: off ? undefined : {
    getScripts: async () => [...scripts.values()], configureWorld: async () => {},
    register: async list => list.forEach(s => scripts.set(s.id, s)),
    update: async list => list.forEach(s => scripts.set(s.id, s)),
    unregister: async ({ ids }) => ids.forEach(id => scripts.delete(id)),
    execute: async input => input,
  } };
  const api = createUserScripts(chrome, { evaluate: async () => 42,
    request: async event => { events.push(event); return 'reply'; }, userAgent: 'Chrome/158.0' });
  return { api, chrome, data, scripts, events };
}
const matches = ['https://example.com/*'];
test('register namespaces, persists and reconciles any requested sites', async () => {
  const { api, scripts, chrome } = fixture();
  await api.register({ skill: 'demo', scripts: [{ id: 'a', matches: matches, js: 'act.notify("hi")' }] });
  assert.equal(scripts.get('1act:demo:a').worldId.startsWith('1act:demo:'), true);
  await api.register({ skill: 'demo', scripts: [{ id: 'b', matches: ['https://other.com/*'], js: '' }] });
  scripts.clear();
  await createUserScripts(chrome).reconcile();
  assert.equal(scripts.size, 2);
});
test('sender identity requires dedicated secret, correct extension and frame identity', async () => {
  const { api, scripts, events, chrome } = fixture();
  await api.register({ skill: 'demo', scripts: [{ id: 'a', matches: matches, js: '' }] });
  const source = scripts.get('1act:demo:a').js[0].code;
  const token = JSON.parse(source.match(/const token = ("[^"]+")/)[1]);
  const msg = { type: '1ACT_USER_SCRIPT', token, operation: 'hello', args: {} };
  const sender = { id: 'ext', tab: { id: 1 }, url: 'https://example.com/a', frameId: 0 };
  assert.equal(await api.message(msg, sender), 'reply');
  assert.equal(events[0].skill, 'demo');
  await assert.rejects(api.message({ ...msg, token: 'fake' }, sender), /sender/);
  await assert.rejects(api.message(msg, { ...sender, id: 'other' }), /sender/);
  await assert.rejects(api.message(msg, { ...sender, tab: null }), /sender/);
  await api.unregister({ skill: 'demo' });
  await assert.rejects(api.message(msg, sender), /sender/);
});
test('toggle off refuses persistent scripts and falls back for any named tab', async () => {
  const { api } = fixture(true);
  assert.deepEqual(await api.status(), { available: false, toggleEnabled: false, chromeVersion: '158', hint: 'Enable Allow User Scripts for 1Act in chrome://extensions → Details.' });
  await assert.rejects(api.register({ skill: 'demo', scripts: [] }), /Allow User Scripts/);
  assert.deepEqual(await api.execute({ skill: 'demo', tabId: 1, code: '42' }), { fallback: 'cdp', result: 42 });
  assert.equal((await api.execute({ skill: 'demo', tabId: 2, code: 'return 42' })).fallback, 'cdp');
});
test('defined API with rejected probe is unavailable', async () => {
  const { api, chrome } = fixture();
  chrome.userScripts.getScripts = async () => { throw Error('revoked'); };
  assert.equal((await api.status()).toggleEnabled, false);
});
test('one-shot pins a document and injected act messaging works', async () => {
  const { runInNewContext } = await import('node:vm');
  const { api, chrome } = fixture();
  chrome.webNavigation = { getFrame: async () => ({ documentId: 'doc-1', url: 'https://example.com/a' }) };
  const output = await api.execute({ skill: 'demo', tabId: 1, code: 'return await act.call("hello", { n: 2 });' });
  assert.deepEqual(output.results.target, { tabId: 1, documentIds: ['doc-1'] });
  const result = await runInNewContext(output.results.js[0].code, { chrome: { runtime: {
    sendMessage: async msg => ({ ok: true, result: msg.args.n + 1 }),
  } } });
  assert.equal(result, 3);
});
test('storage is isolated by skill and partial unregister revokes existing closures', async () => {
  const { api, scripts } = fixture();
  const tokens = {};
  for (const skill of ['one', 'two']) {
    await api.register({ skill, scripts: ['a', 'b'].map(id => ({ id, matches: matches, js: '' })) });
    tokens[skill] = JSON.parse(scripts.get(`1act:${skill}:a`).js[0].code.match(/const token = ("[^"]+")/)[1]);
  }
  const sender = { id: 'ext', tab: { id: 1 }, url: 'https://example.com/a', frameId: 0 };
  const message = (skill, operation, args) => api.message({ type: '1ACT_USER_SCRIPT', token: tokens[skill], operation, args }, sender);
  await message('one', 'storage.set', { key: 'x', value: 5 });
  assert.equal(await message('two', 'storage.get', { key: 'x' }), undefined);
  assert.equal(await message('one', 'storage.get', { key: 'x' }), 5);
  await api.unregister({ skill: 'one', ids: ['a'] });
  assert.equal(scripts.has('1act:one:b'), true);
  await assert.rejects(message('one', 'storage.get', { key: 'x' }), /sender/);
});
test('availability watcher probes registration, restores persisted scripts and notifies once',async()=>{
 const {api,chrome,scripts}=fixture();
 await api.register({skill:'demo',scripts:[{id:'a',matches,js:''}]});
 const implementation=chrome.userScripts;scripts.clear();chrome.userScripts=undefined;
 let notices=0;let notify;const available=new Promise(r=>notify=r);
 const watcher=createUserScripts(chrome,{onAvailable:status=>{notices++;notify(status);}});
 await watcher.watchAvailability();await watcher.watchAvailability();
 chrome.userScripts=implementation;
 assert.equal((await available).available,true);
 assert.equal(scripts.size,1);assert.ok(scripts.has('1act:demo:a'));assert.equal(notices,1);
});
