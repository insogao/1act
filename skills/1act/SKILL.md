---
name: 1act
description: Use when operating macOS applications or real Chrome tabs through the 1Act CLI or MCP, especially for background input, native file dialogs, host-bound previews, browser screenshots, and diagnosing 1Act connection or window-targeting failures.
---

# 1Act

1Act is this repository's own runtime and Chrome extension. It is separate from Codex's built-in Computer Use and Browser Use. Identify which runtime performed an action when reporting results.

Run commands from the actual checkout root. Examples use `node ./bin/1act.mjs`; substitute the real absolute checkout path when configuring MCP. Do not assume a developer's home directory or that `1act` is globally installed.

## Background operation is required

Never activate a target app, use global HID input, or retry with `foreground: true` to recover a failed background action. Foreground fallback is disabled. Report the exact unsupported/ambiguous target and preserve evidence instead of switching tools to force foreground input.

The user's explicit Focus action may reveal the target window. Do not call `tab.focus()` during ordinary automation or as a recovery shortcut.

## Connect and inspect

Run `node ./bin/1act.mjs docs` (or `~/.1act/bin/1act docs`) first: it prints the full `cua` API reference. The JS REPL prints it only once per daemon session, so a new agent may not see it otherwise. Observation and skill methods print a summary; for other return values use `nodeRepl.write(JSON.stringify(value))`.

```bash
node ./bin/1act.mjs doctor
node ./bin/1act.mjs js 'let app = await cua.getApp("TextEdit");'
node ./bin/1act.mjs js 'let tab = await cua.createBrowserTab("chrome", "https://example.com", { sessionName: "🔎 Task" });'
```

`chrome` controls the user's real browser through the project's MV3 extension. If disconnected, fail closed. Never silently switch to `iab`; use the isolated browser only when explicitly requested. `setup` opens the permission wizard. System permission preflight, successful capture, and extension handshake are separate checks. A copied installation prompt is not an installed extension.

## Operate from observations

Bindings persist across CLI calls. Derive indices from the latest AX snapshot. Batch deterministic actions with a resulting observation:

```bash
node ./bin/1act.mjs js - <<'JS'
await tab.click(17);
await tab.typeText(17, "query");
await tab.pressKey(null, "Return");
await tab.getAXState();
JS
```

Use `getAXState({ disableDiffing: true })` when validating full content; the default may return only a diff or “no changes.” Observation methods emit automatically. Use `{ emit: false }` for programmatic checks, `nodeRepl.write(...)` for extra text, and `nodeRepl.emitImage(...)` for explicit image output. Inspect emitted screenshot files before claiming visual success.

Native app input differs from browser input:

```javascript
await app.typeText("text");
await app.paste("path or text");
await app.pressKey("super+shift+g");
await app.setValue(fieldIndex, "value");
```

Plain-text native paste uses routed Unicode input without changing the clipboard. HTML paste uses and restores it. Unsupported native controls must fail without foreground fallback.

## Previews and completion

CLI/MCP automatically discovers the GUI caller through its process ancestors. The preview follows that host and hides when it is unavailable or inactive. It is not a desktop-global floating window. A cross-process following preview is not a truly embedded Codex view.

If discovery cannot identify a GUI host, explicitly register an observed app window:

```javascript
await cua.hud.attach({ appId: "actual.bundle.id", windowId: actualWindowId });
await cua.hud.show();
```

Do not guess IDs or bind whichever unrelated app happens to be foreground. An explicit host choice takes precedence over automatic discovery. Users can hide, drag, resize, enlarge, or focus the preview; dismissal must remain effective across tool calls.

```bash
node ./bin/1act.mjs turn-ended
```

Completed work retains its last preview, shows the app icon and green check, then expires after approximately 30 seconds. Cancelled work hides immediately. Use `--close-unmarked` only when explicitly cleaning temporary tabs; mark deliverables before cleanup. `reset` clears JS bindings while keeping tabs. `ext-reload` reloads an idle extension.

For API details, use first-call runtime documentation and README. For implementation evidence, failures, and unresolved limitations, read `docs/investigations/2026-11-29-computer-browser-use.md`. Do not claim complete Codex parity, exact window glow, or per-chat isolation without corresponding evidence.

## Several agents at once

Each agent process gets its own JS bindings, so your `tab` variables are not overwritten by another agent (set `ONEACT_SESSION=<name>` to pick a session explicitly). Calls from different agents are queued one at a time. When another agent holds 1Act, stderr shows `[1act] busy: … you are #N in the queue`; wait — the call runs automatically and the queue time does not count against `--timeout`. If it waits longer than 180 s it fails with "Your code did NOT run". `1act status` shows the holder and queue. Never close or drive tabs you did not create.

## Skill: X (Twitter) media download

For a post the user asks about, use the extension-backed skill instead of scraping the page:

```javascript
await cua.x.resolveMedia("https://x.com/NASA/status/2125641758432284978"); // inspect items first if unsure
await cua.x.downloadMedia("https://x.com/NASA/status/2125641758432284978"); // best mp4 / original photos -> Downloads/1Act/X
```

On x.com the extension also adds a "Download media (1Act)" button to posts with video, GIFs or photos. One post per user request; no bulk crawling. Protected, removed or restricted posts fail with a clear error; report it instead of trying other sources. To collect post links from a page, use `tab.evaluate(...)` (the AX tree does not include link URLs).


Resolution returns `{ id, user, text, items }`. Each item has `kind` (`photo`, `video`, or `animated_gif`), `url`, `filename`, `fromQuote`, `sourcePostId`, and optional `bitrate`. Photos use original-size URLs (`name=orig`) and matching file extensions; GIFs download as MP4. Multi-photo and mixed posts retain media order with numbered filenames. Quoted media is included, marked `fromQuote: true`, with `_quote_<sourcePostId>` in its filename; `sourcePostId` identifies the actual media source. Downloads preserve these fields in `files`.

The button is attached to the current action bar and is restored after re-render without duplicates. Resolution fails rather than silently returning incomplete media when an advertised item is unavailable or has no MP4 variant. Posts without media fail explicitly. The public embed service can return the same tombstone, empty body, or denial for removed, protected, and sensitive/age-restricted posts; 1Act reports that ambiguity and never uses cookies, authenticated API fallbacks, or automatic sensitive-content reveal. Publicly served sensitive media can resolve, but login-only media cannot. External cards, livestreams/HLS-only media, reply-parent media, and bulk downloads are outside this skill.

## TikTok: save one creator-enabled video

Use the user's real Chrome through the **1Act extension**, not built-in CUA.

```javascript
await cua.tiktok.resolveMedia("https://www.tiktok.com/@tiktok/video/7106594312292453675");
await cua.tiktok.downloadMedia("https://www.tiktok.com/@tiktok/video/7106594312292453675");
```

Downloads go to `Downloads/1Act/TikTok/`. One explicitly user-requested video per call;
never enumerate feeds to bulk-download. The extension creates a dedicated inactive tab
and closes it after resolution/download, without claiming existing tabs. A page/feed
button also saves one unambiguous video on click.

Respect creators: only explicit `downloadSetting: 0` is accepted (item and author flags,
when present, must both allow it). `3` is disabled; other/unknown values fail closed.
Private/removed/restricted videos fail. Only `video.downloadAddr` is used; retain the
provided watermark, never substitute `playAddr`, remove watermarks or bypass DRM.
Short links are unsupported: supply the full `https://www.tiktok.com/@user/video/id` URL.
Cookies and Referer come from the dedicated TikTok page's fetch; CORS, challenges,
missing permission or download rendition errors must be reported without bypasses.
`resolveMedia` reports permission and rendition metadata; `downloadMedia` rechecks it
on a fresh page and waits for Chrome's terminal completion. See the
[permission evidence and limitations](../../docs/investigations/2026-11-29-tiktok-media.md).
