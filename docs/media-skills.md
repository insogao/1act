# Media skills

`cua.skills.list()` returns compact metadata, `describe(name)` returns schemas,
return shape, policy and example, and `run(name, args)` executes a named skill.
The initial registry contains `media.resolve`, `media.download`, `media.sites`.
MCP exposes fixed `skills_list`, `skills_describe`, `skills_run` tools instead of
adding a tool for every site. Discovery works without connecting Chrome.
The media operations execute through 1Act's extension, not built-in Codex CUA.

```javascript
await cua.skills.describe('media.download');
await cua.skills.run('media.resolve', { url: 'https://x.com/NASA/status/2125641758432284978' });
await cua.skills.run('media.download', { url, kinds: ['video'], subdir: '1Act/X' });
await cua.skills.run('media.sites');
```

`cua.x.resolveMedia/downloadMedia` and `cua.tiktok.resolveMedia/downloadMedia`
are aliases. Existing extension RPC names remain valid too. Results include
`adapter: 'x' | 'tiktok' | null`, `site`, and media items or completed files.
An item has `kind`, `variants: [{url, bitrate?, width?, height?, mime?}]`,
`filename`, selected `url`, and optional provenance/`needsPageContext` fields.
X preserves original photo formats, mixed order, GIF→MP4 and quote provenance.

## Pipeline and files

1. `extension/media/registry.js` locates a bundled adapter by hostname, validates
   the item ID and resolves a single requested item/post. It never catches a site
   failure to try another resolver. Unsupported paths on a known site fail.
2. `sites/x.js` and `sites/tiktok.js` are small adapter declarations. Their
   `*-data.js` decoders retain the existing detailed availability and permission
   checks and public-source attribution. They do not own saving or button state.
3. Adapter `policy(result)` must succeed before selection or saving. TikTok
   accepts explicit numeric downloadSetting=0 only, for both flags when present.
   It resolves only the provided downloadAddr with its watermark. X uses public
   embed data, never authenticated fallbacks. Neither supports bulk crawling,
   private/restricted access, watermark removal or DRM bypass.
4. `blocks.js` provides `fetchJson(urlTemplate, values)`, `pageJson(selector,
   path, text?)`, `domMedia()`, `selectBestVariant(item)`, `saveMedia(...)`,
   page fetch→Blob and terminal download tracking. Page JSON paths may be arrays
   for keys containing dots. A policy-controlled adapter must never invoke
   generic DOM/network resolution. `networkMedia()` is an explicit phase 2 stub.
5. `page-runtime.js` owns temporary inactive/muted tabs and closes them on every
   success/error path. TikTok resolves and rechecks policy on a fresh page for
   every download. Page cookies/Referer are browser supplied; Blob URLs remain
   alive until terminal completion, then are revoked. Download completion uses
   an initial Chrome search to handle events racing listener registration.
6. `button-content.js` supplies throttled MutationObserver scans, rerender
   deduplication, fresh click targets and …/✓/! state. Site content scripts only
   identify targets and provide labels/styles. The manifest loads the shared
   classic script first (MV3 content scripts are not ES modules).

Downloads use `chrome.downloads` with `uniquify`, defaulting to
`Downloads/1Act/X`, `Downloads/1Act/TikTok`, or `Downloads/1Act/Generic`.
A timeout cancels and fails, interruption fails, and no completion is claimed
from an in-progress result. A custom `subdir` must be relative with no traversal.
The extension's legacy X function still accepts `wait:false`; Blob saves always
wait because they own a temporary page. File decoding is a separate check.

For an unknown site only, generic fallback extracts non-blob image/MP4 sources
from a dedicated inactive page and returns `adapter:null` with the warning
“no site adapter; may be incomplete”. It does not sniff networks or establish
creator permission. Downloads require exactly one matching generic item; ambiguous
pages fail rather than saving a gallery. Redirects onto known policy sites fail
before DOM extraction.

## Writing an adapter

`1act skill new --site example` creates `1act-skills/example/adapter.mjs` and
`inspect.mjs` in the current directory, refusing overwrite. The commented scratch
script shows how to inspect an agent-owned tab with `tab.evaluate` to identify
JSON IDs and paths. The adapter template defaults to a throwing policy. Add safe
recorded fixtures, explicit ID/privacy/permission checks and tests before bundling.

Phase 1 loads only bundled adapters imported by `extension/media/registry.js`.
Generated files are drafts and are not auto-registered. Phase 2 user adapters will
run daemon-side with a separate registration/execution boundary, without remote
code loading in MV3 and without replacing/bypassing built-in site policies.
Network sniffing, user adapter loading and per-chat browser isolation are deferred.

## Independent references

The fixed discovery/description/dispatch design was informed by
[AnyUse meta_tools.py](https://github.com/michaelAGI/anyuse/blob/main/mcpserver/meta_tools.py)
(MIT) and the executable/metadata separation by
[Browsentic tool-registry.ts](https://github.com/imshaikot/browsentic/blob/main/src/lib/bridge/tool-registry.ts)
(Apache-2.0). Reviewed public source on 2026-11-29; no implementation code copied.
ScriptCat is GPL-3.0; no ScriptCat code was copied or used as a dependency.
Existing react-tweet, yt-dlp and TikTok button references and applicable notices
remain in the decoders and THIRD_PARTY_NOTICES.md.

## Validation boundary

Deterministic Node fixtures cover selection, matching, no-fallback denial,
download completion races, JSON/DOM blocks, registry discovery, API aliases,
scaffolding and X rerender deduplication. TikTok fixtures are synthetic minimal
hydration examples for settings 0 and 3; recorded public X evidence is retained
and used to verify routing, including the failed/no-media examples. Existing X
parser tests cover mixed media, photos, quote provenance and availability errors.
The final `npm test` passed 33 unit tests and all integration checks, including
MCP discovery through its isolated server.
Live extension installation/reload, real page buttons, network/CDN behavior and
saved-file decoding require the integrating agent's coordinated end-to-end run.

The phase-1 adapter scaffold remains available programmatically for compatibility. The CLI now creates daemon-side user skills; see [dynamic skills](dynamic-skills.md).
