# Reliable native input and onboarding implementation plan

**Goal:** Install the real Chrome extension using 1Act's own macOS controls and make onboarding reflect verified capabilities.

**Architecture:** Keep the existing signed macOS app, Unix socket, persistent REPL and Chrome extension bridge. Associate AX elements with their actual windows, prefer modal/focused windows, and use process-local background input without activation or global HID fallback. Treat capture permission, successful capture, and browser connection as distinct states.

**Tech stack:** Swift/AppKit, Accessibility, CoreGraphics, ScreenCaptureKit, Node.js ESM, MV3.

> Revised after the user clarified the requirement: all ordinary actions remain in the background. Earlier ideas to focus an app for recovery are superseded. Evidence and remaining work are tracked in `docs/investigations/2026-11-29-computer-browser-use.md`.

## 1. Establish a baseline
- Initialize Git with the user-provided remote; exclude dependencies and generated app bundles.
- Run existing `npm test` and `doctor`; record real connection/permission state.
- Baseline: tests pass, AX and capture permission granted, Chrome extension disconnected. Existing bridge tests use a mock extension.

## 2. Reproduce native failures before fixing
- Add `tests/api-options.test.mjs` for foreground option propagation through `src/cua-api.mjs`.
- Add `tests/fixtures/NativeFixture.swift` and `tests/native.mjs`: two windows, a file picker, background chord, Unicode path entry, directory contents and matching screenshot.
- Run against current signed engine; retain observed failures as regression evidence.

## 3. Fix native targeting and input
- `native/mac/Sources/MacEngine.swift`: filter auxiliary windows, prioritize sheets and focused windows, cache owning AX window, resolve CG window by frame without private APIs.
- Use process-local synthetic focus and exact input owners, including XPC-hosted panels. Never raise/activate an app or send global keyboard input as a fallback.
- Deliver modifier transitions in order and release them on exit; use a dedicated CGEventSource. Preserve clipboard changes made by the user during paste.
- Traverse visible AX columns/rows with deduplication and a real visit budget; prioritize sheets before unrelated web content.
- Preserve API option propagation and explicitly reject foreground fallback; document signatures.

## 4. Make captures and setup truthful
- `ScreenCapture.swift` / `HudOverlay.swift`: capture and stream the same selected window as AX and input; fail explicitly rather than falling back to an unrelated full-screen capture.
- `PermissionWindowController.swift`: warm up a real capture in setup after explicit user action, expose capture failure/retry, remove skipped-as-ready state and permanent-grant claims.
- Keep manual extension installation available. Verify a real bridge handshake before displaying connected.

## 5. Real extension installation and verification
- Build and sign using `npm run build`; restart 1Act to load the changed binary.
- Run API and native regression tests, then `npm test`.
- Use only 1Act's public Computer Use API to load `extension/` through Chrome's file picker.
- Confirm `doctor` says CONNECTED and exercise a real Chrome tab, screenshot, input and completion.
- Visually inspect setup and capture UI; update README and handoff with evidence and limitations.
- Review the staged files for generated/private material, commit and push to `https://github.com/insogao/1act`.
