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
