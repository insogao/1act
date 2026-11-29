import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Keep the user's real ~/.1act skills out of registry assertions.
process.env.ONEACT_RUNTIME_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), '1act-media-test-'));
const load = (name) => import(`../${name}`);
test('shared blocks select MP4 by bitrate then pixels and original photos', async () => {
  const { selectBestVariant } = await load('extension/media/blocks.js');
  assert.equal(selectBestVariant({ kind: 'video', variants: [{ url: 'https://cdn/a.m3u8', mime: 'application/x-mpegURL' }, { url: 'https://cdn/320x180/a.mp4', mime: 'video/mp4', bitrate: 20 }, { url: 'https://cdn/1280x720/a.mp4', mime: 'video/mp4', bitrate: 20 }] }).url, 'https://cdn/1280x720/a.mp4');
  assert.equal(selectBestVariant({ kind: 'photo', variants: [{ url: 'https://cdn/small.jpg', width: 10 }, { url: 'https://cdn/orig.jpg', original: true }] }).url, 'https://cdn/orig.jpg');
  assert.throws(() => selectBestVariant({ kind: 'video', variants: [{ url: 'blob:bad' }] }), /variant/);
});
test('adapter matching claims entire site including unsupported TikTok short links', async () => {
  const { findAdapter, listSites } = await load('extension/media/registry.js');
  assert.equal(findAdapter('https://x.com/a/status/20').name, 'x');
  assert.equal(findAdapter('https://vm.tiktok.com/short').name, 'tiktok');
  assert.equal(findAdapter('https://x.com.evil.test/a/status/20'), undefined);
  assert.deepEqual(listSites().map(x => x.name), ['x', 'tiktok']);
});
test('TikTok denial, unknown policy and resolver failure never invoke DOM fallback', async () => {
  const { runMedia } = await load('extension/media/registry.js');
  const snapshots = JSON.parse(fs.readFileSync(new URL('./fixtures/tiktok-media.json', import.meta.url)));
  let fallback = 0;
  const context = { withPage: async (_url, action) => action({ snapshot: snapshots.disabled, domMedia: () => { fallback++; return []; } }) };
  const url = 'https://www.tiktok.com/@creator/video/6718335390845095173';
  await assert.rejects(runMedia('resolve', url, {}, context), /disabled/);
  context.withPage = async (_url, action) => action({ snapshot: {}, domMedia: () => { fallback++; return []; } });
  await assert.rejects(runMedia('resolve', url, {}, context), /unavailable/);
  assert.equal(fallback, 0);
  context.withPage = async (_url, action) => action({ snapshot: snapshots.enabled });
  const result = await runMedia('resolve', url, {}, context);
  assert.equal(result.adapter, 'tiktok');
  assert.equal(result.items[0].needsPageContext, true);
  assert.equal(result.items[0].variants[0].url, result.items[0].url);
});
test('unknown sites explicitly label incomplete DOM fallback', async () => {
  const { runMedia } = await load('extension/media/registry.js');
  const result = await runMedia('resolve', 'https://example.com/photo', {}, { withPage: async (_, action) => action({ domMedia: async () => [{ kind: 'photo', filename: 'photo.jpg', variants: [{ url: 'https://example.com/photo.jpg' }] }] }) });
  assert.equal(result.adapter, null);
  assert.match(result.warning, /no site adapter; may be incomplete/);
});
test('registry is compact, describes policies and validates dispatch', async () => {
  const { createSkillRegistry } = await load('src/skill-registry.mjs');
  const calls = [];
  const skills = createSkillRegistry(async (...args) => { calls.push(args); return { adapter: 'x' }; });
  assert.deepEqual(skills.list().map(x => x.name), ['media.resolve', 'media.download', 'media.sites']);
  assert.equal(skills.list()[0].source, 'builtin');
  assert.match(skills.describe('media.download').policy, /downloadSetting/);
  assert.ok(skills.describe('media.resolve').example);
  await assert.rejects(skills.run('not.a.skill', {}), /Unknown skill/);
  await assert.rejects(skills.run('media.resolve', { url: ['https://x.com/a/status/20'] }), /url/);
  await assert.rejects(skills.run('media.download', { url: 'https://x.com/a/status/20', adapter: null }), /Unknown parameter/);
  await skills.run('media.resolve', { url: 'https://x.com/a/status/20' });
  assert.equal(calls[0][0], 'mediaResolve');
  assert.equal((await skills.run('media.sites')).length, 2);
});
test('scaffold writes commented modules without overwriting existing files', async () => {
  const { scaffoldSkill } = await load('src/skill-scaffold.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '1act-skill-'));
  try {
    const files = scaffoldSkill('example', dir);
    assert.equal(files.length, 2);
    assert.match(fs.readFileSync(files[1], 'utf8'), /tab.evaluate/);
    assert.throws(() => scaffoldSkill('example', dir), /exist/i);
    assert.throws(() => scaffoldSkill('../escape', dir), /site/i);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('recorded X evidence URLs are routed through X, including failed hypotheses', async () => {
  const { findAdapter } = await load('extension/media/registry.js');
  const { parseXPostId } = await load('extension/x-media.js');
  const evidence = JSON.parse(fs.readFileSync(new URL('../docs/investigations/evidence/x-media-resolution-2026-11-29.json', import.meta.url)));
  assert.ok(evidence.some(row => row.error));
  assert.ok(evidence.some(row => row.items?.some(item => item.fromQuote)));
  for (const row of evidence) {
    if (row.type === 'invalid') {
      assert.equal(findAdapter(row.url), undefined);
      assert.equal(parseXPostId(row.url), null);
    } else {
      assert.equal(findAdapter(row.url).name, 'x');
      assert.ok(parseXPostId(row.url));
    }
  }
});
test('generic redirects onto policy sites cannot use DOM fallback', async () => {
  const { runMedia } = await load('extension/media/registry.js');
  let sniffed = false;
  await assert.rejects(runMedia('resolve', 'https://example.com/redirect', {}, { withPage: async (_, action) => action({ snapshot: { url: 'https://www.tiktok.com/@creator/video/6718335390845095173' }, domMedia() { sniffed = true; return []; } }) }), /redirected/);
  assert.equal(sniffed, false);
});
test('completion handles already-finished and interrupted downloads and removes listeners', async () => {
  const { waitForDownload, safeSubdir } = await load('extension/media/blocks.js');
  const listeners = new Set();
  let state = 'complete';
  const api = { onChanged: { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) }, search: async () => [{ state, filename: '/Downloads/a.mp4', error: 'NETWORK_FAILED' }] };
  assert.equal((await waitForDownload(1, { api })).state, 'complete');
  assert.equal(listeners.size, 0);
  state = 'interrupted';
  await assert.rejects(waitForDownload(2, { api }), /NETWORK_FAILED/);
  assert.equal(listeners.size, 0);
  for (const directory of ['../private', '/absolute', 'a/../b', 'a\\b']) assert.throws(() => safeSubdir(directory), /subdir/);
});
test('page JSON and DOM blocks exclude blob/streaming media and do not mutate a page', async () => {
  const { pageJson, domMedia } = await load('extension/media/blocks.js');
  assert.equal(pageJson(null, ['scope', 'a.b'], '{"scope":{"a.b":42}}'), 42);
  const previous = globalThis.document;
  globalThis.document = { querySelectorAll: () => [
    { tagName: 'VIDEO', src: 'blob:https://example.com/id' },
    { tagName: 'VIDEO', src: 'https://example.com/a.m3u8' },
    { tagName: 'VIDEO', src: 'https://example.com/a.mp4' },
    { tagName: 'IMG', src: 'https://example.com/a.png' },
  ] };
  try { assert.deepEqual(domMedia().map(item => item.kind), ['video', 'photo']); }
  finally { globalThis.document = previous; }
});
test('generic download refuses ambiguous pages before any save', async () => {
  const { runMedia } = await load('extension/media/registry.js');
  const item = { kind: 'photo', filename: 'a.jpg', variants: [{ url: 'https://example.com/a.jpg' }] };
  await assert.rejects(runMedia('download', 'https://example.com/gallery', {}, { withPage: async (_, action) => action({ domMedia: async () => [item, item] }) }), /ambiguous/);
});
