# Media skill registry and pipeline — offline implementation evidence

Date: 2026-11-29. Base: `63a0a000e68397136810cfdd33fea33363494729`;
branch: `t3/media-skill-registry-pipeline`. Runtime: Node v25.8.2.
Implementation fingerprint (SHA256 over sorted paths + bytes in
`extension/media/**/*.js`, `src/skill-registry.mjs`, `src/skill-scaffold.mjs`):
`1cdd555fb1a6eb4f575641d76ceb854821553ac1462bea735a520543f83d221a`.

## Commands and observations

- Focused new test run before implementation: six tests failed because the new
  modules did not yet exist. This establishes absence of the new entry points;
  it is not evidence of runtime behavior.
- `node --test tests/*.test.mjs` (one full direct run): 29 passed, two failed.
  The worktree had no installed `playwright-core`, so the presentation lifecycle
  module could not import. The new recorded-evidence routing assertion also
  incorrectly treated the existing `type: invalid` example.org counterexample
  as an X post. Preserved that counterexample and changed the test to assert
  rejection. No adapter matching was broadened to hide the failure.
- `npm ci --ignore-scripts`: installed the existing locked dependency; no package
  manifest/lock changes, extension reload, daemon restart or browser installation.
- Generated both scaffold modules in a temporary directory and ran `node --check`
  on each: both valid. Temporary files were removed.
- `npm test`: the single final run; unit phase 33 passed / 0 failed. Integration
  status is recorded below after completion. Do not infer live media success from
  fixture tests or mock extension transport.

The new TikTok hydration fixtures are minimal synthetic examples with creator
settings 0 and 3 and inert CDN paths, not private page captures. Recorded X
summary evidence is used for URL routing, preserving invalid/no-media/deleted
counterexamples. Existing deterministic X tests cover actual decoder shapes.

## Runtime boundary and open issues

No Codex built-in CUA participated. No live Chrome extension was reloaded or
reinstalled, no production daemon was restarted, and no user tab was claimed.
The repository's integration harness uses its own runtime directories, mock
extension port and explicit isolated Chromium. Its native inventory/HUD bridge
checks are not a media end-to-end test or window-order intrusion measurement.

Verified with high confidence by deterministic tests: built-in discovery,
parameter validation, alias dispatch, best-variant selection, TikTok denied/unknown
resolution without fallback, generic redirect rejection, terminal-download
listener cleanup, Blob/tab cleanup, X mixed/quoted media and button rerender
mechanics. Generic downloads reject ambiguous multi-item pages before saving.

Open: coordinated live extension load and Chrome button checks, real TikTok
CDN/cookie/CORS saves, final saved-file decoding and native window-order sampling
for those live runs. Parent integration must own that validation. User adapter
loading, network sniffing and per-chat browser isolation remain phase 2.

Public references reviewed: AnyUse `67a78b5ee747b556cdceebdd0ecc468fa171b350`
(MIT) meta registry; Browsentic `9c0892a457e86cf2a5c3d1f4a8eea7eeb0900632`
(Apache-2.0) metadata/code separation. No source copied from either or ScriptCat.

## Final integration result

The single `npm test` completed with exit code 0: **33 unit tests passed, zero
failed, and all end-to-end checks passed**. The MCP checks include all three new
meta tools, offline skill/site discovery, description policy and invalid-argument
errors. Existing extension hot-reload checks exercised only the harness's mock
extension transport and watched temporary directory; no live extension reload
was requested. The final `git diff --check` was clean. Confidence is high for
these isolated checks; live media and decoded-file open issues remain unchanged.
