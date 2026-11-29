# Background demo recording (P0)

`cua.recording.start({target: tabOrApp, outputDir?})` records a known window using
1Act.app's existing Screen Recording grant; `cua.recording.stop()` returns
`{videoPath, timelinePath, startedAt}`. No OpenScreen capture permission is needed.
Native app targets need a fresh AX snapshot and non-minimized known window.
Chrome recording selects the owned tab with `chrome.tabs.update(active:true)`;
it never calls windows.update(focused:true). Recording refuses ambiguous geometry,
minimized targets, missing capture grants and unknown handles. It does not request TCC.

The native `record_start`/`record_stop` RPCs use ScreenCaptureKit's
`SCContentFilter(desktopIndependentWindow:)` and AVAssetWriter H.264, native Retina
resolution, 30 fps maximum, no audio/system cursor/shadow. Static frames may be
sparse; presentation timestamps preserve real elapsed time. First-frame host-clock
PTS is converted to Unix milliseconds, accounting for delivery latency. Writer
status, frame count and errors remain in timeline.json. Window resizing during a
take is unsupported in P0; keep window geometry fixed.

The calling REPL session journals public App/Tab input methods to actions.ndjson
as they complete (including errors) and materializes timeline.json on stop. Events
contain wall/monotonic milliseconds, runtime, method/type, target ID, available
window/element bounds, role/label, virtual window/screen points and capture scale.
Text contents are omitted. Geometry errors are retained explicitly. Chrome input
clock is sampled immediately before CDP mouse-down/key-down/text dispatch when
available; timestamps otherwise bracket the API call, not proven OS delivery.
Raw page evaluate, direct Playwright/CDP calls, other REPL sessions, skill-child
input, and direct native socket calls bypass this API journal in P0. A daemon-wide
transport hook is P1; this API must not be advertised as a complete system audit.
Move/drag is currently one semantic event, not a sampled motion trajectory.

OpenScreen v2.4.0 public MCP setPointerTrack expects `{at,x,y,click?}` events:
`at` is Unix milliseconds on the `recordingStartedAt` clock; x/y are fractions of
the recorded window (0–1), not pixels. Divide window points by window size; Retina
scale cancels. The API writes pointer-track.json. Use createProject(videoPath),
createCheckpoint(projectId), setPointerTrack, exportVideo and getContactSheet.
A fresh standalone MCP process requires a fresh checkpoint even if createProject
returned a checkpoint in another process. Unset ELECTRON_RUN_AS_NODE when launching
the Electron executable. No OpenScreen code is copied or vendored.

The local reusable skill and scripts live at ~/1act-dev/demo-video. Its record.mjs
accepts an owned tab/native app, JSON steps or JS script, and a fresh output directory.
Keep all recordings, timeline labels, project files and observer logs outside Git.
Crop browser chrome before sharing: crop the pointer coordinates by the identical
rectangle. Selecting the tab does not isolate a browser window/session.

Public independent implementation references:
- https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-in-macos
- https://developer.apple.com/documentation/avfoundation/avassetwriter
- https://github.com/getopenscreen/openscreen/blob/v2.4.0/plugin/skills/openscreen-demo/SKILL.md
- https://github.com/getopenscreen/openscreen/blob/v2.4.0/plugin/skills/openscreen-capture/SKILL.md

Live demo evidence and unresolved alignment/foreground limits are recorded in
`docs/investigations/2026-11-29-demo-video.md`. Raw files remain in
~/Downloads/1Act/demo and are not repository artifacts.

During capture, the extension's page-side blue cursor is hidden and its move
animations are suppressed; stop restores normal cursor behavior. OpenScreen alone
renders the exported pointer. A daemon/extension crash can leave suppression set
until the tab closes or the extension reloads. That recovery needs a lease in P1.
