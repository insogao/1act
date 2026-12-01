# TikTok Media Implementation Plan

**Goal:** Add a single-video TikTok save action honoring creator download permission.
**Architecture:** Fresh background Chrome detail tab, read hydration JSON, fail closed on permission, fetch only downloadAddr with page credentials/referrer, pass a blob to Chrome Downloads, close owned tab.
**Tech Stack:** MV3 JavaScript, 1Act RPC, Node test runner.

1. Add failing tests for URL validation, both hydration formats, denied/unknown/private/mismatched items, download URL choice and orchestration cleanup.
2. Implement `extension/tiktok-media.js`; wire RPCs, `cua.tiktok`, and isolated content-script buttons in video detail/feed containers.
3. Document permissions, public references/licenses and limitations. Inspect public pages using only 1Act CLI, once per path; close owned tabs.
4. Run `npm test` once, inspect diff, commit with requested coauthor trailer. Parent performs installed-extension end-to-end test.
