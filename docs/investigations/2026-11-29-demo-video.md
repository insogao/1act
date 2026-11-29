# Background window recording / OpenScreen P0 — 2026-11-29

Branch: cua-parity-round2. Pre-commit HEAD: 9abd23e8e956b16374cab11fa1b1f9206d10fbd8.
Evidence is local only at ~/Downloads/1Act/demo.
Runtime separation: all target actions and observations used 1Act CLI/Node/MV3;
1Act.app ScreenCaptureKit recorded Chrome. OpenScreen stdio MCP edited/exported.
No Codex built-in CUA participated. No TCC prompt was approved. No login item or
agent MCP configuration was added. Existing user apps were not terminated.

Official OpenScreen v2.4.0 arm64 ZIP downloaded with curl from
https://github.com/getopenscreen/openscreen/releases/tag/v2.4.0 to /tmp, extracted
into ~/Applications. ZIP SHA256 matched GitHub release asset digest:
b4051852434dded2dcff2f358ad94978bd7149fffe2c5c19d1711c4a53ce1845.
Executable SHA256: b79644d5c12c52c7b0cb75ccb9b9a42608ce777d87e1abc70ce327279b2c9eb7.
`codesign --verify --deep --strict` succeeded. Developer ID: Etienne Lescot
(M4LK7C6S84). No code was copied into 1Act.
1Act native executable after final signed build:
8cd595f9535a8ae268b819131628d3f5975b140498589ab21be209936f5fbf1c.
Signing identity: Developer ID Application jian gao (RAXC5D3A3S).

## Results and counterexamples

- take1: native H.264 worked; 2940×1844 at scale 2. Navigation was stopped too
  quickly. Geometry-only binding correctly rejected two same-size Chrome windows;
  exact current title + frame now resolves uniquely, otherwise fails closed.
- take2: completed browser flow interactively but included development pauses.
- take3: 28.13 s rendered, 3 clicks/10 semantic actions, two auto zooms. getFrames
  around the first click exposed a blue page cursor burned into footage alongside
  OpenScreen's pointer. Preserved as a counterexample. Suppression added.
- take4: start rejected `Unknown extension RPC method: setRecordingCursor`.
  The installed app carries a copied extension directory. Rebuild + reload fixed
  the stale bundle. No video was recorded for this attempt.
- take5: final 29.4 s, 1920×1080, H.264, 30 fps. example.com → IANA → Reserved
  Domains → scroll → Wikipedia → type screen recording → Enter → Screencast →
  scroll twice. 10 semantic events, 3 clicks, two OpenScreen automatic zooms.
  Native recorder returned writerStatus=2 (completed), no error. Toolbar cropped
  by 143 points / 286 Retina pixels before export to remove unrelated tabs.
  Reviewed final contact sheet and source frames. Duplicate blue cursor absent.

`setPointerTrack` input verified against v2.4.0 MCP tools/list and public skill:
Unix-ms `at`, fraction x/y of footage, boolean click, recordingStartedAt first
frame. Compared generated content.mp4.cursor.json to the three recorded click
centres after crop: all inside element bounds; 0.0 point coordinate error;
-0.183 ms rounding difference per event. This is **telemetry conversion accuracy**,
not an independent claim of sub-100 ms rendered/physical input alignment. Frame
sampling is 33 ms, CDP delivery latency is not independently measured. Typed
input/page autofocus shifts some elements; semantic bounds-driven zooms remain P1.

Independent Swift NSWorkspace + CGWindowList observer sampled every ~200 ms:
144 samples inside final take; Chrome foreground 0, Chrome top normal window 0;
T3 Code frontmost in all 144; maximum gap 217.233 ms; first sample 2.655 ms after
first frame, last 36.034 ms before stop. Host 3776 and target 1750 were both present in all 144 samples; target
was above host in zero samples. Window-order lists retained locally. This sampling cannot exclude shorter
intrusions. No native CUA contamination. High confidence in observed samples;
no claim of continuous zero intrusion.

Commands: `node bin/1act.mjs js "$(cat /tmp/1act-final-take5.js)"`,
`node ~/1act-dev/demo-video/render.mjs ~/Downloads/1Act/demo/take5/timeline.json ~/Downloads/1Act/demo/final 143`.
Exact script and observer source retained under ~/1act-dev/demo-video.

## Verification / open ledger

- Verified: signed build; native single-window footage without new TCC; three
  element-centred clicks converted correctly; OpenScreen export/contact sheet;
  background browser flow; cursor suppression in final take.
- `node --test tests/*.test.mjs`: 68/68 pass after feature changes; focused recorder
  suite 4/4 after final stop-error cleanup. `npm run test:ui`: PASS.
- `node tests/verify.mjs`: all bridge/CLI/MCP/IAB checks pass (same verification
  command used by npm test after its Node suite).
- `npm run test:native`: **exit 1**. Capture, Unicode, scroll and open-panel
  children passed. `Cmd+Shift+G, paste and Return work in a native open panel`
  failed with `Go to Folder did not open`. Its captured AX actually contains one
  focused `sheet id="GoToWindow"`; assertion expects two sheet lines, inconsistent
  with current modal-only AX output. This is a test-expectation hypothesis, not a
  repaired/passing regression. Foreground and independent window-order guard
  checks passed with 1,569 valid samples, visible host coverage and fresh heartbeat.
  Production recorder socket separate from native fixture runtime. No observer
  weakening or test changes were made. Initial progress summary incorrectly
  called this passed before checking the complete log/exit code; corrected here.
- Native app video scenario omitted: avoid launching/raising TextEdit; native input
  fixture regression provides partial input evidence, not a second polished demo.
- OpenScreen export warned `clip #0 déclaré audio mais sans flux décodable; silence
  conservé`; footage intentionally has no audio and final silent export succeeded.
- Initial executable invocation inherited ELECTRON_RUN_AS_NODE and failed with
  `Cannot find module '/Users/gaoshizai/work/codexuse/help'`; remove that env var.
- P1: daemon-wide transport-level action hooks (currently REPL public API only),
  true drag/move samples, native OS-delivery timestamps and native-app video,
  fixed-geometry guard for moving/resizing windows, cursor suppression recovery
  lease after crash, deterministic visual click-timing checks, bounds-sized zooms,
  robust Chrome-native identity beyond title+frame; investigate native regression
  sheet-count assertion against modal-only AX output. Shared default sessions remain
  shared; no per-chat isolation claim.
