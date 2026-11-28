import assert from "node:assert/strict";
import test from "node:test";
import { BrowserRuntime } from "../src/browser-runtime.mjs";

test("browser completion retains the preview for its completion animation", async () => {
  const events = [];
  const runtime = new BrowserRuntime({ extensionBridgeOptions: { port: 0, watch: false }, hudClient: {
    pipComplete: async id => events.push(["complete", id]),
    pipRemove: async id => events.push(["remove", id]),
  } });
  runtime.tabs.set("test", { presentationId: "browser:test" });
  try {
    await runtime.handleTurnEnded({ status: "completed" });
    assert.deepEqual(events, [["complete", "browser:test"]]);
    events.length = 0;
    await runtime.handleTurnEnded({ status: "cancelled" });
    assert.deepEqual(events, [["remove", "browser:test"]]);
  } finally { runtime.tabs.clear(); await runtime.closeAll(); }
});
