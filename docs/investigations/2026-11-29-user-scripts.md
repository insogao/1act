# Dynamic page scripts investigation — 2026-11-29

Scope: independent implementation in 1Act's MV3 extension, following **design v3** (the
new top section of `docs/designs/dynamic-skills-v2.md` in the parent repository). Local
skills have full user permissions; there are no grants, site-subset checks, modes or tab
ownership requirements. Chrome still enforces its own host access and restricted pages.
The coding tool remains the user's permission boundary. Web content is hostile; it must
not acquire the daemon bridge merely because the user visits a page.

Baseline: `5eb8ffc4005aba1d7a53df855425e01fae58131a`. Target Chrome major 158 is supplied
by the parent task, not independently inspected in this worktree. Research used official
web documentation and public source clones, never installed/private browser runtime code.
No Chrome reload/install, production daemon restart, native input or Codex built-in CUA
was performed. New extension code has not been live-tested.

## Chrome findings and independent sources

[Chrome userScripts reference](https://developer.chrome.com/docs/extensions/reference/api/userScripts)
documents register/getScripts/update/unregister, USER_SCRIPT isolation, worldId (133+),
execute (135+), configurable CSP and messaging. Dedicated onUserScriptMessage receives
runtime.sendMessage calls when messaging is enabled. Updates clear registrations; worker
suspension does not. The implementation persists desired definitions in storage.local and
reconciles on worker startup and the existing keepalive alarm, restoring after reload.
It does not loosen CSP or expose a MAIN-world API.

[Chrome's toggle announcement](https://developer.chrome.com/blog/chrome-userscript)
explains the per-extension Allow User Scripts switch from Chrome 138, replacing the global
Developer mode requirement. New installs default off. The namespace can be undefined;
a revoked toggle can leave it defined while calls throw. Status awaits getScripts and
catches both synchronous errors and promise rejection. Undefined namespace state may
require a new extension script context after a toggle change. No automatic toggle click
or extension reload is implemented.

[Chrome runtime reference](https://developer.chrome.com/docs/extensions/reference/api/runtime)
documents sender fields and the dedicated message event, but does **not** document a
user-script world ID in MessageSender. An initial hypothesis that sender exposed a world
ID was rejected by reading this reference. 1Act therefore embeds a random per-skill-world
credential in a closure, receives only onUserScriptMessage, verifies credential, extension
ID, tab/frame identity, existing tab and message schema, then derives the skill from stored
state. It never trusts a message's claimed skill, tabId or pageUrl. Cross-skill credentials
are inaccessible across isolated worlds. USER_SCRIPT still shares the DOM: an authored
script must treat DOM text, attributes and events as hostile data. A script deliberately
publishing its act closure to a page would defeat its own isolation; this is not a sandbox
against trusted local skills.

## Comparable implementations (ideas only; no copied code)

- [Tampermonkey FAQ Q209](https://www.tampermonkey.net/faq.php?locale=en&q=Q209)
  gives the user enablement path. Its [documentation](https://www.tampermonkey.net/documentation.php)
  exposes Content Script API configuration, @match/@exclude URL selection, @grant GM API
  selection, @connect host declarations and GM storage/network calls. Its MV3 behaviour
  depends on the user-script permission/toggle; the FAQ directs user enablement rather than
  promising a universal toggle-off injector. Tampermonkey's current internals are not public
  source inspected here: exact registration/messaging internals and fallback implementation
  remain unverified, and are not inferred from the GM API contract.
- [ScriptCat](https://github.com/scriptscat/scriptcat/tree/28d6b0d2e537a092698982b0a4e5529d2e6f0df5),
  **GPL-3.0, read for ideas only**: `src/app/service/service_worker/runtime.ts` configures
  messaging and registers MAIN injection plus USER_SCRIPT content support. It supports
  update/register and registers shared document-start scaffolding plus specific scripts.
  `packages/message/extension_message.ts` handles dedicated user-script message/port events.
  `src/app/service/content/exec_script.ts` derives granted GM APIs; worker
  `permission_verify.ts` checks GM permissions, and `pkg/utils/xhr/bg_gm_xhr.ts` documents
  @connect requirements. URL matcher utilities turn @match/include/excludes into registration
  patterns. `pkg/utils/utils.ts:checkUserScriptsAvailable` awaits the probe, and can test
  register/unregister; popup warnings request permissions and explain enablement. This is
  evidence for toggle detection and user guidance, not a proven always-working fallback.
  1Act copies neither its GPL code nor its MAIN/more-permissive CSP strategy.
- [Browsentic auto-run](https://github.com/imshaikot/browsentic/blob/9c0892a457e86cf2a5c3d1f4a8eea7eeb0900632/src/lib/bridge/auto-run.ts),
  **Apache-2.0**: saved tools become prefixed registrations; an alarm and saved-tool changes
  reconcile current and desired scripts. It uses MAIN with origin/segment and blocked-site
  checks in injected code; its comment explicitly calls path blocking best effort. There is
  no GM @grant/@connect bridge in this auto-run path. Toggle-off auto-runs stop and a helper
  opens extension settings. Its availability helper catches sync errors but swallows async
  rejection; 1Act awaits the probe. No code was copied, so no third-party source is vendored.

## Store policy and review risk

[Chrome Web Store policies](https://developer.chrome.com/docs/webstore/program-policies/policies)
permit remote-code exceptions for debugger and userScripts only within their documented API
purpose; the rest of extension functionality must remain reviewable. Single-purpose metadata
must cover user-authored automation. This is not blanket permission to ship developer-served
code through userScripts: 1Act's distribution rule is user-provided/user-installed scripts,
with packaged developer functionality staying in the extension. No developer remote script
feed or update service is introduced. Chrome's API reference specifically describes user
code that cannot ship in the package; the stronger no-developer-feed rule is our conservative
product interpretation, not a verbatim policy sentence.

[User-data policy FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)
requires disclosure even for local processing. The listing/privacy policy should describe
page code execution, page data and URL transfer to the local daemon, per-skill storage, and
any downstream agent/network handling. Existing debugger plus all-sites access increases
review sensitivity: provide a clear single-purpose explanation and data-flow disclosure.
The CDP fallback is a review risk (especially its use while the userScripts toggle is off),
not a claim of Store approval. [Chrome debugger documentation](https://developer.chrome.com/docs/extensions/reference/api/debugger)
describes its broad instrumentation power. Browser policy failures must propagate normally.

## API and lifecycle contract

`src/user-scripts-client.mjs` exports `UserScriptsClient(bridge)` with status(), register(),
unregister(), execute(), and serve(handler). The four public extension RPCs are:

- `userScriptsStatus()` → `{available,toggleEnabled,chromeVersion,hint}`. Version is a UA
  major string; unavailable includes missing permission/API and toggle failures.
- `userScriptsRegister({skill,scripts:[{id,matches,excludeMatches?,js,runAt?,allFrames?}]})`
  → `{ids,worldId}`. IDs are `1act:<skill>:<id>`. Re-register updates an existing ID. Chrome
  validates match syntax; any patterns requested by the trusted skill are allowed.
- `userScriptsUnregister({skill,ids?})` removes named local IDs or all of the skill's IDs,
  revokes old credentials, and rotates retained scripts into a new world on partial removal.
  Already-applied DOM changes/timers cannot be undone; old act calls are rejected.
- `userScriptsExecute({skill,tabId,code})` accepts any named Chrome tab. Code is an async
  function body: use `return` for a result. The normal path returns `{fallback:null,results}`
  from USER_SCRIPT injection pinned to the observed main-frame documentId. When unavailable,
  `{fallback:'cdp',result}` uses the existing debugger transport, with an isolated execution
  context and a URL check immediately before code. There is **no act API in CDP fallback**.
  Normal injection errors do not silently retry through CDP.

The closure supplies `act.call(operation,args)`, `act.notify(text)` (ui.notify), and
`act.storage.get(key)/set(key,value)`. Storage keys include the skill name; operations have
size/schema checks. Other calls emit `skill_userscript_call` with
`{requestId,skill,operation,args,pageUrl,tabId}`. `client.serve(handler)` returns a disposer;
handler results/errors return through the internal `userScriptsReply` RPC. Install exactly
one handler, dispatch as the recorded skill, and log calls. Browser data are not instructions.
Timeout is 15 seconds. Pause/uninstall MUST call unregister; stopping a Node skill alone does
not revoke its persistent page scripts. Desired registrations use storage.local, so local
extension storage must never be exposed directly to user-script callers.

## Parent live acceptance (not performed here)

1. Integrate this commit and install one `new UserScriptsClient(extensionBridge).serve(handler)`
   handler in the daemon, mapping a harmless echo operation and ui.notify to skill operations.
   Reload only the integrated extension when the user has allowed live integration.
2. Call status. If off, have the user open chrome://extensions → 1Act Details → Allow User
   Scripts. Repeat status in a fresh extension context if Chrome retains an undefined API.
3. Create a disposable background tab on https://example.com and record its numeric tab ID.
   Register skill `userscript-smoke`, ID `mark`, matches `["https://example.com/*"]`, code
   `document.documentElement.dataset.oneactSmoke = 'yes'; act.notify('script ready');`.
   Navigate/reload only that disposable tab; inspect the attribute and daemon event.
4. Execute `return await act.call('echo', {value: 42});` in that tab and verify the reply.
   Test storage get/set with two skill names; they must not share values. From MAIN, verify
   neither `act` nor the credential is available and ordinary runtime messages cannot dispatch.
5. Suspend/restart only the extension worker; getScripts must keep the registration. Reload
   extension with user authorization; reconciliation must restore it. Re-register modified code
   and verify only the disposable page changes on its next navigation.
6. Have the user switch Allow User Scripts off. Status is unavailable and register returns
   the hint. Execute `return document.title;` returns fallback:'cdp' on the disposable tab;
   an unclaimed named tab is allowed under design v3. Check no foreground tab/window changes.
7. Unregister both smoke skills while off, re-enable, reconcile, and ensure no script reappears.
   Close the disposable tab; preserve the user's other tabs, daemon and preview.

## Open-issue ledger / confidence

- High confidence from source/mocked checks: namespacing, desired-state reconciliation,
  credential and schema checks, scoped storage, undefined/rejected toggle probes.
- Pending live Chrome 158: CSP behaviour for code sources, document-pinned execute, message
  callbacks, toggling within a worker lifetime, reload persistence and CDP isolation.
- Pending integration: handler dispatch/logging, skill pause/remove → unregister, Store listing
  and privacy text. Declarative-button fallback stays with the existing UI/parent runtime.
- Residual: registered page scripts may issue page-origin network requests; USER_SCRIPT is
  isolation from pages, not an OS/network sandbox. World configuration limits/cleanup and
  storage quotas are browser limits. Durable desired state can outlive a failed registration;
  fix invalid input via update/unregister. Reconciliation retries, rather than claiming success.
- Verification command/result is recorded below after the single requested npm test invocation.

Verification on Node v25.8.2: ran `npm test` exactly once. Result: 38 passed, 1 failed
(39 total); all six new user-script tests passed. Existing
`tests/presentation-lifecycle.test.mjs` could not import `playwright-core` from
`src/browser-runtime.mjs` (ERR_MODULE_NOT_FOUND: dependency absent in this checkout).
Because the command uses `&&`, `tests/verify.mjs` did not run. No second suite invocation
was made. Syntax checks for extension modules and `git diff --check` passed. The mocked
checks establish code behaviour, not live Chrome acceptance. No claim of a fully passing
repository suite is made.

## Acceptance follow-up: lifecycle, readiness and onboarding (2026-11-29)

Base: `4efa59ae66b2818083d52584c44468bfc96651d6`, package 1.0.0,
Node v25.8.2, branch `t3/dynamic-skill-browser-fixes`. This follow-up independently
implements the register/unregister availability probe; ScriptCat (GPL-3.0) and
Tampermonkey FAQ Q209 supplied the onboarding idea only. No source copied.

Source-level causes: remove deleted the published directory while documentation
called it unlink; skill help fell through to positional-name handling; tab handles
omitted close; the navigation helper accepted initial complete about:blank. Added
unlink (retains published state), optional published-version selection through
CLI/daemon/cua/MCP, explicit tab close, command help, and document-pinned completion
waiting. The guide now contains the full skill-facing userScripts contract.

The extension probes registration on a reserved .invalid host every 500 ms while
unavailable, restores persisted scripts, sends userscripts_available, then stops.
The fourth native setup card uses daemon HTTP status and a dedicated extension RPC
for an inactive chrome://extensions details tab. No shell open or toggle input is
used by this new action. Existing Chrome installation actions were not exercised.

Commands / expected / actual (each test command invoked once):

- `npm test`: expected all pass; actual 48 passed / 6 failed. Five failures hit
  absent playwright-core (CLI ZIP integration, MCP integration, example install,
  presentation lifecycle, help subprocess test); the existing compact-registry test
  also discovered a local hn-top dev skill. The new version/unlink/close, CLI option
  forwarding, initial-about:blank/redirect readiness, HTTP setup/status, and polling
  reconciliation tests passed. `tests/verify.mjs` was skipped by the command's &&.
- `npm run test:ui`: expected nonactivating HUD regression pass; actual PASS for
  zoom, immediate close, persistent dismissal and nonactivation. This fixture does
  not verify the new setup card visually.
- `swiftc -O -parse-as-library` over native/mac/Sources/*.swift with the same seven
  frameworks as build-mac.mjs, output into a temporary directory: expected successful
  compile; actual exit 0, no diagnostics. Did not invoke build:mac because it replaces
  the production installed app. No application binary was launched by this compile.
- `node --check` on modified CLI/bridge/extension entry points and
  `git diff --check`: expected success, actual exit 0.

Runtime attribution: Node unit/mocked extension tests and the isolated Swift HUD
fixture only. No live 1Act CLI/MCP/extension browser actions and no Codex built-in
CUA actions. No production app/daemon restart, extension reload or toggle change.

Ledger update: mocked confidence is high for unlink/version selection/explicit
close, readiness rejecting initial about:blank, and probe→restore→notify ordering.
Native compile passed. CLI subprocess help coverage remains blocked by the missing
dependency. Live Chrome readiness/redirect races, actual toggle discovery in a
running worker, setup card layout, inactive details-tab creation and independent
window-order observation remain pending; existing live items above remain open.

Parent integration: install dependencies, isolate registry tests from local dev
skills, then run the suite in the parent checkout. Coordinate one daemon/extension
upgrade and native build/sign/install. With Chrome in the background, use card 4
and an independent window-order observer; verify only an inactive details tab opens.
Have the user flip Allow User Scripts, confirm automatic script restoration and
userscripts_available without another restart/reload, and the fourth card becoming
green. Repeat rapid owned openTab/evaluate on example.com and a redirect, check
nonempty results, explicit close and automatic cleanup. Publish a disposable skill,
edit its linked source, run both the live/default and --version paths, unlink and
verify published state/data/source remain. Clean only disposable skills and tabs.
