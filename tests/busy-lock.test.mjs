import assert from "node:assert/strict";
import test from "node:test";
import { BusyError, BusyLock } from "../src/busy-lock.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("second caller is told who holds 1Act and runs after release", async () => {
  const lock = new BusyLock();
  const order = [];
  const releaseA = await lock.acquire({ session: "a", label: "agent A" });
  let queued = null;
  const b = lock.acquire({ session: "b", label: "agent B" }, { onQueued: (i) => (queued = i) }).then((rel) => {
    order.push("b");
    rel();
  });
  await sleep(20);
  assert.equal(queued.position, 1);
  assert.equal(queued.holder.label, "agent A");
  assert.equal(lock.status().waiting[0].label, "agent B");
  order.push("a");
  releaseA();
  await b;
  assert.deepEqual(order, ["a", "b"]);
  assert.equal(lock.status().busy, false);
});

test("queue timeout and disconnect drop the caller without blocking later ones", async () => {
  const lock = new BusyLock();
  const releaseA = await lock.acquire({ session: "a" });
  await assert.rejects(lock.acquire({ session: "b" }, { queueTimeoutMs: 30 }), (err) => err instanceof BusyError && /did NOT run/.test(err.message));
  let markGone;
  const gone = new Promise((r) => (markGone = r));
  const c = assert.rejects(lock.acquire({ session: "c" }, { gone }), BusyError);
  markGone();
  await c;
  let dRan = false;
  const d = lock.acquire({ session: "d" }).then((rel) => {
    dRan = true;
    rel();
  });
  releaseA();
  await d;
  assert.equal(dRan, true);
  assert.equal(lock.status().waiting.length, 0);
});
