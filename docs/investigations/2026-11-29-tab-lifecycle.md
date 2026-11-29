# Tab lifecycle / takeover implementation evidence

Date: 2026-11-29. Baseline: `2113f704da717963f15dc6bcbf137ae6045d0db3`.
Branch: `t3/tab-lifecycle-takeover`; implementation is the commit containing this file.
Runtime used: repository Node tests, mock Chrome APIs, isolated 1Act CLI/MCP daemon
and IAB test contexts, standalone Swift UI fixture. No Codex built-in CUA, production
daemon/app restart, live extension reload, live Chrome input, or user config edits.

## Verified issue ledger

| Issue | Expected / actual | Confidence |
| --- | --- | --- |
| User tab accidentally closed | close releases user lease; mocked Chrome remove never called, cross-session close rejected | High for tested RPC/lease path; live pending |
| Ownership lost on reconnect | extension session storage rebuild preserves origin and session, claim preserves agent origin | High deterministic; daemon reconnect live pending |
| Default turn cleanup | unmarked agent removed, user released, deliverable ungrouped/released, handoff renamed; latest mark consumed | High deterministic |
| Unscriptable-page handle | API returns handle when AX throws gallery error; close does not require CDP/scripting | High deterministic; live restricted URLs pending |
| Function evaluate returns object stub | serialized function is invoked with arguments and awaited, string promise still works | High deterministic |
| Background wheel stalls | page-side scrollable ancestor selected; wheel used only when unavailable | High deterministic; real lazy loading pending |
| Needs-you preview | visible action buttons, pending state survives completion, Done callback fires, host/dismissal invariants pass | High standalone UI; Chrome focus/notification pending |
| Doctor connection race | doctor probes enabled extension up to 4 seconds; reports RECONNECTING if still disconnected | Implementation inspected, real suspended-worker timing pending |

## Commands and results

- `npm test`: initial attempt failed because this new worktree lacked playwright-core.
  `npm ci` installed the lockfile dependency; retry passed 62 Node tests plus all
  existing isolated E2E checks. This does not reload the real extension; E2E uses a
  temporary extension directory/port, runtime directory, stdio native child and mock WS.
- After follow-up fixes/tests, `node --test tests/page-evaluation.test.mjs tests/tab-leases.test.mjs tests/presentation-lifecycle.test.mjs`:
  11/11 passed. Includes caller session propagation, takeover pending/done/timeout,
  both scroll paths, restricted-page API handles, ownership persistence and cleanup.
- `npm run test:ui`: passed; rerun after adding takeover controls/regression assertions
  also passed. Existing no-global-panel, dismissal, zoom, nonactivation checks retained.
- `swiftc -parse-as-library native/mac/Sources/*.swift -o /tmp/1act-implementation-native`:
  exit 0. `codesign --force --sign - /tmp/1act-implementation-native`: exit 0.
  Temporary binary was not installed or launched.
- `git diff --check`: clean.

The initial new-module regression invocations failed with missing-module errors
before those implementations existed. An integration test subsequently exposed
getTab's mandatory AX inspection and was fixed by returning the owned handle with
an inspection-unavailable diagnostic. No observer was weakened to pass tests.

## Parent live acceptance steps (after authorized integration/reload)

Use only 1Act, with an independent fresh-heartbeat window-order observer, a visible
known host and isolated test session. Stop/record any intrusion before further input.
Do not use production user tabs for cleanup tests. Use explicitly disposable IDs.

1. Set `ONEACT_SESSION=lifecycle-live` for every command and hook in this example.
   Run `1act doctor`, then `1act js 'await cua.listBrowsers();'`. For worker-reconnect
   timing, use the parent's separately authorized restart test; doctor should report
   CONNECTED or RECONNECTING during its brief grace period rather than definitive absence.
2. `1act js 'let t = await cua.createBrowserTab("chrome","https://example.com",{sessionName:"🧪 Lifecycle"}); nodeRepl.write(t.id); nodeRepl.write(await t.evaluate(async x => x+document.title,"title:"));'`
   Confirm no foreground/window-order intrusion. Create another disposable tab as an
   unmarked temporary. `await t.markDeliverable()` then `1act turn-ended`: only t stays,
   ungrouped; the temporary tab closes.
3. With a human-created disposable tab, list `await cua.user.openTabs()`, claim its
   exact provider ID using `cua.user.claimTab`, call close and inspect the returned
   released=true. Confirm it stays open/in its original group. Repeat turn-ended.
   An independent second ONEACT_SESSION must be rejected while the lease is held.
4. Create an agent-owned `chrome://version` or Chrome Web Store tab, retain its exact
   ID, close via its returned handle. Page inspection may be unavailable; close works.
   Never use URL substring cleanup. Restart only the disposable daemon while keeping
   the extension connected; list/get exact IDs and confirm origins remain agent.
5. Create t again. Run `await t.requestUserTakeover("authentication","需要你登录：测试");`
   Expect amber host-bound preview, visible 去处理/完成 controls and notification if
   native notification authorization is already granted. Confirm Chrome stays in the
   background until user clicks 去处理 or the notification; that gesture must reveal
   only t's window/tab. Do not approve permission prompts automatically.
6. Run `await t.waitForUserTakeover({timeoutMs:60000})` and click 完成. Expect done+URL.
   Repeat with a test login URL and navigate manually to a non-auth pathname; expect
   done. Repeat closing exact disposable t manually; expect cancelled. A zero timeout
   on a pending takeover returns timeout without focus/cancellation.
7. On an owned long page with lazy-loaded images, `await t.scroll([400,300],"down",5)`;
   verify scroll position via evaluate and screenshot, measure latency and lazy loading.
   Focus/lifecycle emulation is intentionally not enabled without this evidence.
8. For idle cleanup use `ONEACT_TURN_IDLE_MINUTES=1` in an isolated daemon environment,
   create/mark disposable tabs, make no session calls for at least 90 seconds, then
   inspect via a different observer/session. Timer cadence is 30 seconds. Restore the
   default environment after testing. Hooks are documentation only, never installed.

## Open limitations

Notification posting requires previously granted macOS notification authorization;
this change neither requests it automatically nor adds a setup authorization UI.
Foreground notification presentation, notification clicks across daemon restarts,
OAuth redirect variants and real Chrome background scrolling/lazy loading require
live acceptance. URL completion is a pathname heuristic, not authenticated-state
proof; same-URL workflows use 完成. No profile/cookie/per-chat isolation is claimed.
Marks are turn-scoped, so an unattended handoff can close at the following idle
period unless renewed. Storage is Chrome session storage, surviving daemon/worker
restarts but not a full browser-session reset. Skill-run cleanup is unchanged.
