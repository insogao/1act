# Dynamic skills: implementation and verification, 2026-11-29

## Final scope

Implementation branch: t3/dynamic-runtime-skills. Initial implementation commit
5c02be5; userScripts integration merge bb28ac2; subsequent CLI/lifecycle corrections
are recorded in this branch's final commit. The parent should use its final HEAD.
The authoritative design changed during implementation: worker/VM plus per-hash
approval → Seatbelt plus capability grants → full-permission Node plus third-party
confirmation → final full-permission Node with **zero human confirmation**.
Abandoned sandbox, policy, grant and native approval-panel code was removed.

Final behavior: ordinary Node child per run, live module imports, informational
origin/hash locks, modified installed skills remain runnable. Built-in media policy
and background App input rules are unchanged. No OpenAI private runtime copied or
used. Public AnyUse/Browsentic ideas retained with citations; no copied ScriptCat
code. The public Codex Seatbelt implementation was read while evaluating the now
superseded v2, but Seatbelt is not in the delivered implementation.

## Commands, results and confidence

All native observations/actions in verification used 1Act's runtime, not Codex CUA.
The production daemon/app was not restarted and the live extension was not reloaded.
The verifier uses isolated runtime directories, an alternate extension port, a mock
extension directory and native stdio fixture. Its reload/focus checks are mock/IAB
checks, not production Chrome input or extension installation.

- `npm test`: initial design run found missing playwright-core and an unknown-skill
  message regression. Installed locked dependencies using `npm ci --ignore-scripts`;
  corrected the message; targeted tests and isolated verifier passed.
- Final-design `npm test` was invoked once: 35/38 unit tests passed, three failed
  (two browser-only API fixtures omitted macClient; one expected the noncanonical
  macOS /var temporary path). No final full-suite pass is claimed. Fixed optional
  native client access and canonicalized the path assertion.
- `node --test tests/api-options.test.mjs tests/dynamic-skills.test.mjs
  tests/dynamic-skills-integration.test.mjs tests/dynamic-extension.test.mjs
  tests/user-scripts.test.mjs`: 14/14 passed after the corrections and merge.
- `node --test tests/dynamic-skill-bridge.test.mjs`: 1/1 passed; one dispatcher per
  bridge, named operation dispatch, pause/remove unregister flushing.
- `node --test tests/dynamic-cli.test.mjs`: exposed Python backslash quoting and
  daemon response-envelope bugs. Corrected each and reran the affected test:
  final 1/1 passed (ZIP install, offline child via isolated daemon, logs, disabled
  CLI exit status). No security prompt or native app was needed by that test.
- `node --test tests/dynamic-remove.test.mjs`: 1/1 passed; default dev remove keeps
  files, hides discovery and relink restores it.
- `npm run test:ui`: PASS: PiP zoom, immediate close, persistent dismissal,
  nonactivation. Ran once; final work adds no native preview code.
- `swiftc -O -parse-as-library -framework Cocoa -framework ApplicationServices
  -framework CoreGraphics -framework ScreenCaptureKit -framework QuartzCore
  -framework VideoToolbox -framework CoreMedia native/mac/Sources/*.swift
  -o /tmp/1act-dynamic-compile-check`: exit 0. No production app installation.
  Final work contains no native Swift modifications.
- `node tests/verify.mjs`: isolated API/bridge/MCP verification; final result is
  not a final pass: its browser/CLI checks passed, then MCP startup failed because
  native helper options were accidentally referenced before construction. Its
  cleanup awaited an already-fired exit event, so the isolated verifier was stopped
  and only its own isolated daemon was shut down. Fixed the MCP constructor.
  Earlier pre-merge isolated verifier passed all checks. No final verifier pass
  or full npm test pass is claimed.
- `node --test tests/dynamic-mcp.test.mjs`: 1/1 passed after the constructor fix;
  real MCP startup, user-skill discovery and offline operation, without native or
  browser access. The test registers its exit waiter before startup and times out
  its own child cleanup, so an early process exit cannot hide a startup failure.

Expected vs actual (high confidence in deterministic results): edits appear on
next run with no prompt; Node fs writes outside skill source and shell exec work;
third-party code modified after install reports modified and executes new code;
pause fails a run; rollback selects stored version; logs contain calls/errors and
integrity; ZIP install and offline CLI work without user intervention.

Live confidence remains limited: native App convenience operations, Chrome generic
RPCs, declarative button layout, real USER_SCRIPT-to-daemon calls, Bluesky public
API/CDN and downloaded-file decoding require the parent's coordinated live run.
Exact commands are in docs/dynamic-skills.md, Parent live acceptance. Browser
sessions remain shared profile sessions, not per-chat isolation. No expansion of
native zero-intrusion claims is made by this implementation.
