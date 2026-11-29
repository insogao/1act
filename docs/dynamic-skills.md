# Dynamic skills (final design: full user permissions, zero prompts)

Skills are ordinary Node ES modules. They run with the user's full filesystem,
shell, network and environment access in a child process. There is no sandbox,
permission mode, grant, approval, workspace authorisation or human confirmation.
The calling AI's host tools own safety decisions. 1Act never waits for a human
click. Its native background input rules and built-in creator-download policies
continue to apply to the relevant convenience APIs.

## Autonomous authoring loop

```
1act skill new page-title --site example.com
1act skill list
1act skill run page-title --args '{"url":"https://example.com/"}'
# Edit ~/1act-dev/page-title/main.mjs (and any local imported modules).
1act skill test page-title --args '{"url":"https://example.com/"}'
1act skill logs page-title
```

Each run creates a fresh Node child, so edits and local module imports take effect
immediately. No extension rebuild, reload, daemon restart or confirmation is
needed per skill. `skill new NAME --dir PATH` creates and links an arbitrary source
directory. `skill link DIR` or `skill install DIR --dev` links existing source
without copying. The default dev root is ~/1act-dev; dev sources take precedence
over installed versions with the same name. `remove` unlinks a dev skill but keeps
its source. Removed dev sources stay on disk and are hidden from discovery until linked again.

Production storage is ~/.1act, with skills below skills/NAME/versions/VERSION/,
state.json alongside versions/, per-skill data under data/skills/NAME/, links in
dev-skills.json and logs in logs/skills/NAME.jsonl. ONEACT_RUNTIME_DIR moves all
these into the supplied directory, with dev sources under its dev/ subdirectory.

## Publish, install, versions and integrity reporting

```
1act skill publish page-title
1act skill install examples/skills/page-links
1act skill install ./third-party.zip
1act skill install https://github.com/OWNER/SKILL.git
1act skill versions page-links
1act skill rollback page-links 1.0.0
1act skill pause page-links
1act skill resume page-links
1act skill remove page-links             # keep data and dev sources
1act skill remove page-links --purge     # also delete saved skill data
```

Publish/install copies a version and refuses to overwrite the same version: bump
skill.json's version before publishing again. Source origin, install time, aggregate
SHA-256 and per-file hashes are recorded in state.json. URL/ZIP/Git sources are
marked thirdParty. There is no install confirmation. Git requires git; ZIP requires
python3. ZIP traversal and symlink packages are rejected as malformed packages.
Installation doesn't run package-manager scripts or install dependencies.

Every installed load recalculates integrity. Modified content is labelled
`modified since install` in list/describe and each run log; it still loads and runs.
These locks are integrity reports, not authentication or an access-control boundary.
Rollback activates an existing version and reports its current integrity; it does
not silently overwrite edits to that version. Built-in names contain dots; user
names cannot, so packages cannot shadow built-ins.

## Manifest and API

A folder contains skill.json and an entry ES module. Required keys: name (lowercase
letters/digits/hyphens), version, summary, description, entry (local .mjs filename),
params (object schema) and returns. Optional sites, permissions/capabilities and
hosts describe behavior; they are metadata, not enforced grants. Optional ui.buttons
is declarative page UI. Params validation supports type, enum, required, properties,
additionalProperties and array items; it is not full JSON Schema.

Export `async function run(ctx,args)`. Other named exports can be called with
`{"$operation":"inspect"}` in args. Local imports and standard Node modules work:

```js
import fs from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {transform} from './helpers.mjs';
export async function run(ctx,args) {
  const text = await fs.readFile(args.path,'utf8');
  await ctx.log(execFileSync('/bin/echo',['processing'],{encoding:'utf8'}));
  return transform(text);
}
```

`cua.skills.list/describe/run` and MCP skills_list/describe/run expose both built-in
and user skills. User metadata has source=user, kind=dev/installed,
status=ready/disabled/invalid and integrity=live/unchanged/modified since install.

The daemon brokers convenience APIs; this is an API transport, not a permission
boundary. Code may also directly use Node fs/child_process/fetch:

- ctx.log(...values): structured execution log.
- ctx.fetch(url,options): fetch via daemon; returns {status,text,headers};
  ctx.media.fetchJson(url,options) returns decoded JSON. Native global fetch is
  also available inside the child.
- ctx.browser.openTab(url): creates an inactive muted Chrome tab, never borrows a
  user's tab; closes run-owned tabs on completion/error/timeout/cancel. Returned
  tab has id, evaluate(functionOrExpression), getAXState(), click(cssSelector).
  Ownership checks prevent accidental use of another run's tab. Site metadata
  does not constrain network or navigation.
- ctx.browser.userScripts.register/unregister/execute/status: generic extension
  RPCs, with the skill name supplied automatically. See dynamic-page-scripts.md.
- ctx.computer.getApp(bundleID): existing 1Act App convenience API, supporting
  getAXState/getScreenshot/click/drag/scroll/pressKey/typeText/paste/setValue/selectText.
  No foreground fallback, activation or global HID path is added.
- ctx.media.pageJson(selector,path,text), selectBestVariant(item): existing media
  blocks; supply text to pageJson outside the browser.
- ctx.media.save({url,filename,kind,tabId?}) or ctx.downloads.save(...): existing
  Chrome saveMedia pipeline, uniquify and terminal completion, under
  Downloads/1Act/NAME. Optional owned tabId uses the existing MP4 Blob path.
- ctx.storage.get(key)/set(key,value): JSON in per-skill data directory. Node fs
  remains available for other storage.
- ctx.ui.notify(text): writes a message to the execution log (and the caller output
  when invoked through cua). It does not invoke a system notification prompt.
  ctx.ui.preview(card): uses the existing native preview API with its normal known
  host requirement; it does not create a global floating panel.
- ctx.schedule.wait(ms): a run-scoped timer. ctx.events.page(tabOrID): page URL and
  readyState snapshot, suitable for a polling loop with schedule.wait. Persistent
  cron, daemon jobs and page-event subscriptions are not implemented.

CLI run/test and cua.skills.run can cancel via a signal/deadline in the programmatic
runtime; CLI disconnect cancels its skill run. Default deadline 120 seconds. The
runtime kills the child's process group on return/error/timeout/cancel and closes
owned tabs. Detached/reparented subprocesses can escape group cleanup: there is no
security sandbox. V8 heap is limited to 256 MiB as an operational default, not a
hard OS memory cap. Node IPC results must be JSON serializable. Run logs include
version, integrity, caller session, args digest, API calls, logs, duration and
result/error status, not full args by default. stdout/stderr are also recorded.

## Declarative page buttons

```json
{"match":"https://example.com/*","container":"article","anchor":"a[href]",
 "label":"Extract with 1Act","operation":"run",
 "args":{"url":{"attribute":"href","closest":"a"}}}
```

Put this object in ui.buttons; match must also be listed in sites. Args extract
attributes from the fresh anchor (or its optional closest ancestor); href resolves
to an absolute URL. A generic content script renders data using textContent,
deduplicates and shows …/✓/!. The daemon watches source changes and updates specs
cached in chrome.storage. Background validates the extension sender/frame and
matching page, then dispatches the current skill operation. No executable module
is loaded into the extension. User scripts instead use Chrome's USER_SCRIPT world.

## Examples, public references and limits

examples/skills/page-links extracts example.com links and includes an offline
inspect operation. examples/skills/bluesky-image resolves one public AppView post
and saves one selected image; no login is required. Install either directory with
skill install. They execute through 1Act's daemon/extension, not Codex native CUA.

Independent registry design draws on [AnyUse](https://github.com/michaelAGI/anyuse)
(MIT) and [Browsentic](https://github.com/imshaikot/browsentic) (Apache-2.0).
[ScriptCat](https://github.com/scriptscat/scriptcat) (GPL-3.0) provided ideas only;
no code was copied. [Chrome MV3 guidance](https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code)
distinguishes declarative data from executable code; no Chrome Web Store compliance
certification is claimed. Arbitrary page script support is documented separately
in dynamic-page-scripts.md. Earlier worker/VM, hash approval and Seatbelt designs
were superseded and removed. Browser sessions still share the user's Chrome
profile; there is no per-chat browser isolation. Native/TCC permissions remain
user-controlled; this feature does not reset or approve system security prompts.

## Parent live acceptance (coordinated, one-time extension upgrade)

1. Integrate this branch, install npm dependencies and update the daemon code.
   Coordinate any production daemon restart and extension reload with other users;
   this implementation session did neither. No native app changes are required.
2. Load the merged extension once, connect to the intended daemon and confirm
   `1act doctor`. Keep an independent window-order observer running for native
   checks; use only 1Act, no native Codex CUA participation.
3. Give an independent AI only this guide and the 1Act skill guide. Have it run
   `skill new live-check --site example.com --dir /tmp/1act-live-check`, replace
   main.mjs with a Node fs/child_process example and a local helper import, then
   `skill run live-check --args '{}'`. Have it edit the helper and rerun; verify
   the new value, no prompts/reloads/restarts and `skill logs live-check`.
4. Have that AI add an owned example.com tab/evaluate/close-on-return operation,
   rerun and verify the page result and tab cleanup while Chrome stays background.
   Add a matching ui.buttons spec and verify the cached data updates and ✓/! state.
5. `skill install examples/skills/page-links`; run its inspect operation offline,
   then its browser operation. Publish two versions of a separate local skill,
   list/rollback/pause/resume; verify disabled runs fail and rollback selects the
   requested version. Edit an installed file, confirm “modified since install”
   appears in list/describe/logs and the edited code still runs.
6. For userScripts, follow dynamic-page-scripts.md. Test register/status/execute,
   USER_SCRIPT act.call dispatch to a named operation, and pause/remove unregister.
   Do not automate Chrome's Allow User Scripts toggle; if off, verify the documented
   CDP execution fallback and persistent-registration error.
7. Install the Bluesky example, request one public image and inspect the completed
   Chrome download and decoded file. Cleanup only these test skills/tabs/files.

Open live checks: generic page button placement on Bluesky's changing DOM, actual
Bluesky CDN downloads and file decoding, real USER_SCRIPT dispatch with this daemon,
and native App convenience calls. Unit/mocked checks do not establish those results.
