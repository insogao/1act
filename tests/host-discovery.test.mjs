import assert from "node:assert/strict";
import test from "node:test";
import { callerProcessChain } from "../src/presentation-host.mjs";

test("host discovery follows caller ancestors without selecting an unrelated foreground app", () => {
  const parents = new Map([[10, 20], [20, 30], [30, 1]]);
  assert.deepEqual(callerProcessChain(10, pid => parents.get(pid)), [10, 20, 30]);
  assert.deepEqual(callerProcessChain(10, () => 10), [10]);
  assert.deepEqual(callerProcessChain(10, () => { throw new Error("process exited"); }), [10]);
  assert.deepEqual(callerProcessChain(-1, () => 1), []);
});
