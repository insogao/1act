# Codex Computer Use architecture investigation

Detailed evidence ledger and follow-up tasks: [2026-11-29 investigation](investigations/2026-11-29-computer-browser-use.md).

Date: 2026-11-28. Scope: read-only inspection of the user's installed application and public documentation. No OpenAI implementation code is included in this repository, imported, or used as a runtime dependency.

## Evidence and limits

The running desktop app is `/Applications/ChatGPT.app`, not `/Applications/Codex.app`. It ships readable JavaScript under `Contents/Resources/cua_node/lib/node_modules/@oai/sky` and `@oai/cua-repl`, renderer/main-process JavaScript in `Contents/Resources/app.asar`, and an installed native service at `~/.codex/computer-use/Codex Computer Use.app`.

The JavaScript is executable distribution code. The native Swift method bodies are **not available as source** here. Native exported symbols reveal component names and signatures; they do not establish the full algorithm, exact event sequence, or its guarantees. Conclusions below distinguish those forms of evidence.

## Confirmed host presentation design

The main-process bundle exposes `registerRemoteHostedPIPContentHost` and passes an actual native host window handle, host content bounds, anchor rectangle, interaction passthrough rectangle and presentation scope. It tracks windows and active chat IDs, unregisters closed hosts, and maintains per-chat/global hidden state. Browser frame delivery and native app content share the presentation system.

This is materially different from a global `.floating`, `.canJoinAllSpaces` panel. A separate program cannot become an embedded view inside an unrelated Electron app simply by choosing a similar position or window level. True embedding requires a supported host integration that provides a view/native window handle. A host-following external preview may approximate visibility but must be labelled as such.

## Confirmed native components

Exported native symbols include:

- `SyntheticAppFocusEnforcer`, with app-believes-active/focused state and enforcement methods.
- `SystemFocusStealPreventer`, with per-process event taps, keyboard/ViewBridge handling and menu-dismissal suppression.
- Distinct mouse and keyboard event targets; mouse targets carry PID, window ID, window bounds and coordinate convention.
- `outOfProcessTarget` and `outOfProcessTargetWindow`, covering controls hosted by another process.
- `RemoteHostedPIPWindowOwnership`, with modal, parent, recent and main window inputs.
- Per-process event posting and WindowServer/ApplicationRegistry wrappers.

Inference: background operation requires coordinating the app's synthetic focus, real event owner (including XPC-hosted file pickers), window-local coordinates and user-focus protection. Posting everything to Chrome's PID, or globally activating Chrome and restoring focus later, does not implement that behavior.

## Changes to 1Act's acceptance criteria

1. No foreground fallback in native tasks. Unsupported background actions must return a useful error before sending global input.
2. Do not move the real pointer or display a global synthetic pointer over the user's work; render the agent cursor in the preview.
3. Bind capture and input to the same observed window; resolve native hosted dialogs separately from their client app.
4. Attach previews to a registered host surface. Without a host integration, use a clearly documented host-following preview, hidden when the host is not active/visible; never call it true embedding.
5. Closing a preview remains effective for its chat/session; updates do not reopen it. Preview controls never focus target applications unless the user explicitly chooses Focus.
6. Test app/dialog operations while the host remains foreground and record activation notifications throughout. A before/after focus comparison alone cannot prove absence of transient activation.

## Public references

- [OpenAI Computer Use documentation](https://learn.chatgpt.com/docs/computer-use): macOS supports background scoped tasks, separately from Windows foreground operation.
- [OpenAI Codex repository](https://github.com/openai/codex): public CLI repository, not evidence of the desktop native service method bodies.
- [Codewhale native backend](https://github.com/codewhale-hq/codewhale-cu-plugin/blob/main/src/backends/darwin-accessibility.m) and [limitations](https://github.com/codewhale-hq/codewhale-cu-plugin/blob/main/docs/LIMITATIONS.md): independently published, MIT-licensed background event routing and hosted-dialog observations. These provide inspectable prior art for a separately written backend; they are not proof of Codex internals.

## Current status

The original foreground file-picker test failed and did not meet the revised acceptance criteria. Subsequent isolated `.regular` background fixture tests passed with desktop coverage, and the existing real Chrome folder picker was confirmed through 1Act to finish extension installation. Real browser screenshot validation, default host registration, completion UI and exact focus visuals remain open in the detailed ledger. No claim of a 100% replica is warranted.
