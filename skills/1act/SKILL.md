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

## Discover and run skills

Skills run in real Chrome through the **1Act extension**. Start with compact discovery,
then read the policy and parameters of the skill you need:

```javascript
await cua.skills.list();
await cua.skills.describe("media.download");
await cua.skills.run("media.sites");
await cua.skills.run("media.resolve", { url: "https://x.com/NASA/status/2125641758432284978" });
await cua.skills.run("media.download", { url: "https://x.com/NASA/status/2125641758432284978", kinds: ["video"] });
```

Built-ins are `media.resolve`, `media.download`, `media.sites`. MCP exposes fixed
`skills_list`, `skills_describe`, `skills_run` tools; descriptions carry full schemas,
return shapes, policies and examples. `cua.x.resolveMedia/downloadMedia` and
`cua.tiktok.resolveMedia/downloadMedia` remain compatibility aliases.

One explicitly requested public item/post per call; no bulk crawling, private access,
DRM bypass, watermark removal or restriction bypass. Adapter failures and denials
never fall back to DOM/sniffing. Generic DOM resolution runs only on sites without
an adapter and reports `adapter: null` with “no site adapter; may be incomplete”.
It extracts non-blob images/MP4s only, and cannot establish creator permissions.

X uses public embed data, highest-bitrate MP4 and original images, preserving mixed
order, quote provenance and GIF-as-MP4 behavior. Removed/protected/restricted or
incomplete data fails without authenticated fallback. TikTok requires explicit
`downloadSetting: 0`; if both item and author flags exist, both must allow downloads.
Only `downloadAddr` is used with its provided watermark. Unknown/disabled permission,
challenges, private data and missing rendition fail; never substitute `playAddr`.
TikTok uses a fresh dedicated inactive tab, page-context cookies/Referer fetch, and
Blob save; it closes that tab after completion. Downloads use Chrome's manager with
uniquify under `Downloads/1Act/<site>/`. Do not claim file decoding from completion alone.

Draft an adapter plus inspection scratch script with:

```bash
node ./bin/1act.mjs skill new --site example
```

This creates `1act-skills/example/adapter.mjs` and `inspect.mjs` without loading code
or changing the live extension. Inspect your own tab via `tab.evaluate`, then write
recorded fixture tests and mandatory policy checks. Bundled adapters live in
`extension/media/sites/`; see [media architecture](../../docs/media-skills.md).
User-authored daemon-side adapter loading and network sniffing are phase 2; MV3
never fetches remote adapter code. Do not reinstall/reload the shared extension to
try a draft without coordinating with its users.

## Write your own runtime skill

Run `1act skill new NAME --site HOST` (optional `--dir PATH`) or `skill link DIR`.
Edit skill.json and entry.mjs exporting run(ctx,args); local imports and Node fs,
child_process and fetch work with the user's full permissions. There is no sandbox,
approval or confirmation: make safety decisions in your own host tool.
Discover and run with cua.skills.list/describe/run or `1act skill run/test NAME
--args JSON`. Edit and rerun immediately: no extension rebuild, reload or restart.
`publish` records immutable version names; `versions/rollback/pause/resume/remove`
manage them. Third-party origins and SHA-256 are recorded; modified files are
reported and remain runnable. `skill logs NAME` shows execution evidence.
Use ctx.browser/userScripts/computer/media/storage/ui/schedule/events/downloads
conveniences; background native rules and built-in media policies still apply.
Read docs/dynamic-skills.md for signatures, operational limits and examples.
