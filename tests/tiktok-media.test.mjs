import assert from 'node:assert/strict';
import test from 'node:test';
const media = await import('../extension/tiktok-media.js');
const id = '6718335390845095173';
const url = `https://www.tiktok.com/@creator/video/${id}`;
const item = (extra = {}) => ({ id, author: { uniqueId: 'creator', downloadSetting: 0 }, video: { downloadAddr: 'https://v16.tiktokcdn.com/download.mp4', playAddr: 'https://v16.tiktokcdn.com/play.mp4' }, ...extra });
const snapshot = (i, statusCode = 0) => ({ universal: JSON.stringify({ __DEFAULT_SCOPE__: { 'webapp.video-detail': { statusCode, itemInfo: { itemStruct: i } } } }) });

test('TikTok URLs are strict canonical video URLs', () => {
  assert.equal(typeof media.parseTikTokUrl, 'function');
  assert.deepEqual(media.parseTikTokUrl(url + '?is_from_webapp=1'), { id, url });
  for (const bad of [`https://tiktok.com.evil.test/@x/video/${id}`, `https://evil.test/tiktok.com/@x/video/${id}`, 'https://vm.tiktok.com/abc', `http://www.tiktok.com/@x/video/${id}`]) assert.throws(() => media.parseTikTokUrl(bad), /TikTok video URL/);
});
test('hydration resolves only the download rendition and explicit permission', () => {
  assert.equal(typeof media.resolveTikTokSnapshot, 'function');
  const result = media.resolveTikTokSnapshot(url, snapshot(item()));
  assert.equal(result.permission.allowed, true);
  assert.equal(result.items[0].url, item().video.downloadAddr);
  assert.equal(result.items[0].filename, `creator_${id}.mp4`);
  const sigi = { sigi: JSON.stringify({ ItemModule: { [id]: item({ author: 'creator' }) }, UserModule: { users: { creator: { uniqueId: 'creator', downloadSetting: 0 } } } }) };
  assert.equal(media.resolveTikTokSnapshot(url, sigi).id, id);
});
test('disabled, unknown, private, removed and mismatched posts fail closed', () => {
  assert.equal(typeof media.resolveTikTokSnapshot, 'function');
  for (const i of [item({ author: { downloadSetting: 3 } }), item({ downloadSetting: 3 }), item({ author: {} }), item({ privateItem: true }), item({ secret: true }), item({ author: { privateAccount: true, downloadSetting: 0 } }), item({ id: '9999999999999999999' }), item({ video: { playAddr: 'https://v16.tiktokcdn.com/play.mp4' } })]) {
    assert.throws(() => media.resolveTikTokSnapshot(url, snapshot(i)), /disabled|permission|private|unavailable|download address/i);
  }
  assert.throws(() => media.resolveTikTokSnapshot(url, snapshot(item(), 10216)), /unavailable/);
  assert.throws(() => media.resolveTikTokSnapshot(url, {}), /unavailable/);
});

test('background workflow keeps tabs inactive and cleans up denied and successful requests', async () => {
  const events = [];
  let current = snapshot(item({ author: { downloadSetting: 3 } }));
  const event = () => ({ addListener() {}, removeListener() {} });
  const previousChrome = globalThis.chrome;
  globalThis.chrome = {
    tabs: {
      create: async (options) => { events.push(['create', options]); return { id: 321 }; },
      update: async () => {}, get: async () => ({ status: 'complete' }),
      remove: async (id) => events.push(['close', id]), onUpdated: event(), onRemoved: event(),
    },
    scripting: { executeScript: async ({ func, args }) => {
      if (args.length === 0) return [{ result: { ...current, url } }];
      events.push(['script', args]);
      return [{ result: args.length === 2 ? { url: 'blob:https://www.tiktok.com/test', bytes: 10 } : undefined }];
    } },
    downloads: {
      onChanged: event(),
      download: async (options) => { events.push(['download', options]); return 123; },
      search: async () => [{ state: 'complete', filename: '/Downloads/1Act/TikTok/saved.mp4' }],
    },
  };
  try {
    await assert.rejects(media.downloadTikTokMedia(url), /disabled/);
    assert.deepEqual(events.map(([type]) => type), ['create', 'close']);
    current = snapshot(item());
    events.length = 0;
    const result = await media.downloadTikTokMedia(url);
    assert.equal(result.files[0].state, 'complete');
    assert.deepEqual(events[0], ['create', { url, active: false }]);
    assert.equal(events.find(([type]) => type === 'download')[1].filename, `1Act/TikTok/creator_${id}.mp4`);
    assert.deepEqual(events.at(-1), ['close', 321]);
    events.length = 0;
    chrome.downloads.download = async () => { throw new Error('download blocked'); };
    await assert.rejects(media.downloadTikTokMedia(url), /download blocked/);
    assert.equal(events.at(-2)[1][0], 'blob:https://www.tiktok.com/test');
    assert.deepEqual(events.at(-1), ['close', 321]);
  } finally { globalThis.chrome = previousChrome; }
});
