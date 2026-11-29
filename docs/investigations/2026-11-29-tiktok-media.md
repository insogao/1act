# TikTok creator-enabled saves — 2026-11-29

Implementation base: `be91ea0` (see commit history for the feature commit). Runtime
used for live observations: installed `~/.1act/bin/1act` CLI, Chrome MV3 extension,
`tab.evaluate`; **no Codex built-in CUA**, native input, Chrome activation, shell
`open`, extension reload or reinstall. This worktree's extension was not installed.

## Permission and independent public references

TikTok web hydration exposes `itemStruct.author.downloadSetting`: `0` allows
Save video, `3` disables it. If an item-level `itemStruct.downloadSetting` exists,
this implementation also requires it to be `0`. Any nonzero/unknown type, absent
permission, private/secret/friends-only/taken-down item fails closed. A CDN or
playback URL is never considered permission. The public source of
[TikTok Profile Inspector](https://greasyfork.org/en/scripts/565552-tiktok-profile-inspector/code)
labels `u.downloadSetting === 0` On and other values Off; the two direct page
observations below independently corroborate 0/3 with downloadAddr presence.
This is evidence for the current web schema, not a guarantee about every future
TikTok schema or account/region. Unknown encodings remain unsupported.

Studied [yt-dlp tiktok.py](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/tiktok.py):
`__UNIVERSAL_DATA_FOR_REHYDRATION__.__DEFAULT_SCOPE__["webapp.video-detail"].itemInfo.itemStruct`,
legacy `SIGI_STATE.ItemModule[id]`, video `downloadAddr`, cookie/referrer requirements.
Its extractor identifies the download rendition as watermarked. Only that rendition
is used here; `playAddr` and bitrate playback variants are never fallbacks.

Studied [TikTok Download Buttons](https://github.com/sixem/tiktok-download-buttons),
MIT, commit `c4dd52b91c3f4de77192ba56ff0be719088a6cbf`, especially
`src/content/download/execute/execute-chromium.ts` and
`in-page-fetch-fallback.ts`: page-context fetch, validate response, Blob URL,
Chrome download manager. This implementation fetches with `credentials: include`
and the detail-page referrer in an ISOLATED content-script world, retaining its
dedicated background tab and blob until Chrome finishes. There is no extension-origin
network fallback. Third-party license retained in `THIRD_PARTY_NOTICES.md`.

## Live observations (each path once)

Commands: `~/.1act/bin/1act docs`, then `1act js` with
`cua.createBrowserTab("chrome", url, { sessionName: "TikTok research" })` and
`tab.evaluate(...)` reading hydration DOM scripts. No full hydration payload,
cookies, signed CDN URLs, account details or screenshots are committed.

| Case | Expected | Actual | Confidence |
| --- | --- | --- | --- |
| `https://www.tiktok.com/@scout2015/video/6718335390845095173` | Detect creator restriction | statusCode 0, author.downloadSetting 3, privateItem false, downloadAddr empty | High for observed JSON; Save menu not clicked |
| `https://www.tiktok.com/@tiktok/video/7106594312292453675` | Allow official download rendition; GET returns MP4 | statusCode 0, author.downloadSetting 0, privateItem false, downloadAddr present at v16-webapp-prime.us.tiktok.com; page fetch with credentials/referrer returned HTTP 200, content-type video/mp4, body canceled after header verification | High for page data and GET headers; full saved file not verified |
| Chrome Web Store TikTok download search | Inspect popular extension listings | Created background tab, then AX failed: “The extensions gallery cannot be scripted.” No repeat attempts or security bypass; GitHub public sources studied instead | Store listing popularity not verified |

The two TikTok probe tabs were closed individually. The store tab creation failed
after creating provider tab 482726550 and before returning a Tab handle; it needs
safe targeted close through the parent's extension bridge. Do not close all session
tabs: default session ownership is shared with other agents.

## Verification boundaries / open issues

Unit tests cover strict URLs, universal + legacy parsing, permission denies and
unknowns, private/removed/mismatched video, no playback fallback, inactive tab
creation, denied download prevention, completion race and cleanup on success/failure,
and public API RPC wiring. Run the repository's `npm test` once before commit.

Installed-extension RPC, content button selectors on current TikTok feeds/detail
layouts, ISOLATED-world fetch, blob transfer and actual Chrome save remain for the
parent's end-to-end run after integration. Legacy SIGI is synthetic-tested only.
No native input/targeting or preview changes; native/UI regressions are out of scope.
CDN CORS, sign-in, challenges, schema changes and unavailable download renditions
fail explicitly; short links, slideshows, bulk operations and alternate encodings
are unsupported. No observer was used, so no claim of independent window-order
coverage is made; only inactive browser creation and no focus actions were requested.

### Recorded local test result

`npm test` was run once: 10 tests passed and the existing
`presentation-lifecycle.test.mjs` failed to import because this fresh worktree had
no `playwright-core` installation. The TikTok tests and API test passed in that
run. After `npm ci --ignore-scripts` (lockfile unchanged), only the blocked
remainder was run: `node --test tests/presentation-lifecycle.test.mjs && node tests/verify.mjs`.
The existing test passed 1/1 and **all end-to-end checks passed**. The full
`npm test` command was not repeated. `git diff --check` and JavaScript syntax
checks also passed. The verifier uses its isolated runtime/mock extension and
explicit IAB; its hot-reload checks did not reload the production Chrome extension.
