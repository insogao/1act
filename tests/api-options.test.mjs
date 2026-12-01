import assert from "node:assert/strict";
import test from "node:test";
import { createCuaApi } from "../src/cua-api.mjs";

test("App preserves foreground options for drag, scroll and Unicode input", async () => {
  const calls = [];
  const macClient = {
    getAppState: async () => ({ app: "fixture", text: "App: fixture" }),
    drag: async (...args) => calls.push(["drag", ...args]),
    scroll: async (...args) => calls.push(["scroll", ...args]),
    typeText: async (...args) => calls.push(["typeText", ...args]),
  };
  const cua = createCuaApi({ macClient, nodeRepl: { write() {} }, surfaces: { computer: true, browser: false } });
  const app = await cua.getApp("fixture");
  await app.drag([1, 2], [3, 4], { foreground: true });
  await app.scroll(7, "down", 2, { foreground: true });
  await app.typeText("目录😀", { foreground: true });
  assert.deepEqual(calls, [
    ["drag", "fixture", [1, 2], [3, 4], { foreground: true }],
    ["scroll", "fixture", 7, "down", 2, { foreground: true }],
    ["typeText", "fixture", "目录😀", { foreground: true }],
  ]);
});

test("TikTok API uses Chrome extension RPCs and returns results", async () => {
  const calls = [];
  const resolved = { id: '12345', user: 'creator', permission: { allowed: true }, items: [{ filename: 'creator_12345.mp4' }] };
  const downloaded = { id: '12345', user: 'creator', files: [{ state: 'complete', path: '/Downloads/1Act/TikTok/creator_12345.mp4' }] };
  const cua = createCuaApi({
    nodeRepl: { write() {} }, surfaces: { computer: false, browser: true },
    browserRuntime: {
      assertChromeExtensionConnected: async () => calls.push('connected'),
      extensionBridge: { call: async (method, params) => { calls.push([method, params]); return method === 'mediaResolve' ? resolved : downloaded; } },
    },
  });
  assert.equal(await cua.tiktok.resolveMedia('https://www.tiktok.com/@creator/video/12345'), resolved);
  assert.equal(await cua.tiktok.downloadMedia('https://www.tiktok.com/@creator/video/12345'), downloaded);
  assert.deepEqual(calls.map((c) => Array.isArray(c) ? c[0] : c), ['connected', 'mediaResolve', 'connected', 'mediaDownload']);
});

test('skill discovery works offline and X compatibility alias uses generic dispatch', async () => {
  let connected = 0;
  const calls = [];
  const cua = createCuaApi({
    nodeRepl: { write() {} }, surfaces: { computer: false, browser: true },
    browserRuntime: {
      assertChromeExtensionConnected: async () => { connected++; },
      extensionBridge: { call: async (...args) => { calls.push(args); return { adapter: 'x', items: [] }; } },
    },
  });
  assert.equal(cua.skills.list()[0].name, 'media.resolve');
  assert.equal(cua.skills.describe('media.resolve').params.required[0], 'url');
  assert.equal((await cua.skills.run('media.sites')).length, 2);
  assert.equal(connected, 0);
  await cua.x.resolveMedia('https://x.com/NASA/status/20', { emit: false });
  assert.equal(calls[0][0], 'mediaResolve');
  await assert.rejects(cua.x.resolveMedia('https://www.tiktok.com/@creator/video/12345'), /Expected x/);
  assert.equal(connected, 1);
});
